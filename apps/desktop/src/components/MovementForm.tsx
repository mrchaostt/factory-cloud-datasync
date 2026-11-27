import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_PAGE_SIZE,
  isOccurredOn,
  isPositiveDecimal,
  type ApiError,
  type Direction,
  type Material,
  type Movement,
  type MovementInput
} from '@factory-cloud-datasnyc/shared';
import type { DesktopApi } from '../lib/api-context';
import {
  WRITE_ERROR_TITLES,
  asApiError,
  describeInsufficientStock,
  fieldOfError,
  type InsufficientStockInfo
} from '../lib/errors';
import { addDecimal, clampBalance, normalizeDecimal } from '../lib/decimal';
import { sortMaterialsByRelevance } from '../lib/materials';
import { dateISO, shortDateTime } from '../lib/format';
import { BalanceHint } from './BalanceHint';
import { Banner, type BannerAction, type BannerTone } from './Banner';
import { MaterialSelector } from './MaterialSelector';
import { Icon } from './Icon';

export interface MovementDraft {
  direction: Direction;
  occurredOn: string;
  materialName: string;
  quantity: string;
  weightKg: string;
}

export interface MovementFormProps {
  mode: 'create' | 'edit';
  direction: Direction;
  record?: Movement | null;
  draft?: MovementDraft | null;
  api: DesktopApi;
  actorLabel(id: string): string;
  ensureMaterial(name: string): Promise<Material | null>;
  onSaved(intent: 'save' | 'continue', payload: MovementInput): void;
  onCancel(): void;
  onRequireLogin(draft: MovementDraft): void;
  onTimeout(): void;
}

type FormError =
  | {
      kind: 'banner';
      tone: BannerTone;
      title: string;
      message?: string;
      actions?: BannerAction[];
    }
  | { kind: 'stock'; info: InsufficientStockInfo };

interface LocalProblem {
  field: 'occurredOn' | 'materialName' | 'quantity' | 'weightKg';
  message: string;
}

export function MovementForm({
  mode,
  direction: directionProp,
  record,
  draft,
  api,
  actorLabel,
  ensureMaterial,
  onSaved,
  onCancel,
  onRequireLogin,
  onTimeout
}: MovementFormProps) {
  const initialName = draft?.materialName ?? record?.materialName ?? '';
  const initialMaterial: Material | null =
    record && record.materialName === initialName
      ? { id: record.materialId, name: record.materialName }
      : null;

  const [direction, setDirection] = useState<Direction>(draft?.direction ?? record?.direction ?? directionProp);
  const [occurredOn, setOccurredOn] = useState(
    draft?.occurredOn ?? record?.occurredOn ?? dateISO(new Date())
  );
  const [materialText, setMaterialText] = useState(initialName);
  const [selected, setSelected] = useState<Material | null>(initialMaterial);
  const [quantity, setQuantity] = useState(draft?.quantity ?? record?.quantity ?? '');
  const [weightKg, setWeightKg] = useState(draft?.weightKg ?? record?.weightKg ?? '');
  const [quick, setQuick] = useState<Material[]>([]);
  const [balance, setBalance] = useState<{ quantity: string; weightKg: string; exists: boolean } | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceFailed, setBalanceFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);

  const materialInputRef = useRef<HTMLInputElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const quantityInputRef = useRef<HTMLInputElement | null>(null);
  const weightInputRef = useRef<HTMLInputElement | null>(null);

  // 打开表单即把焦点放到物料框，但不展开候选（避免顶走数量/重量与保存按钮）
  useEffect(() => {
    materialInputRef.current?.focus();
  }, []);

  const isIn = direction === 'in';
  const directionLabel = isIn ? '入库' : '出库';

  // 当前方向常用 Top10：chips 与下拉默认候选同源
  useEffect(() => {
    let active = true;
    api
      .quickMaterials(direction)
      .then((list) => {
        if (active) {
          setQuick(list);
        }
      })
      .catch(() => {
        if (active) {
          setQuick([]);
        }
      });
    return () => {
      active = false;
    };
  }, [api, direction]);

  // 出库：选中物料后读取当前结存；编辑本条出库时扣除本条（即可用结存）
  useEffect(() => {
    if (direction !== 'out' || !selected) {
      setBalance(null);
      setBalanceLoading(false);
      setBalanceFailed(false);
      return;
    }
    let active = true;
    setBalanceLoading(true);
    setBalanceFailed(false);
    api
      .listStock({ keyword: selected.name, pageSize: MAX_PAGE_SIZE })
      .then((page) => {
        if (!active) {
          return;
        }
        const row =
          page.items.find((item) => item.materialId === selected.id) ??
          page.items.find((item) => item.materialName === selected.name) ??
          null;
        let quantityBalance = row?.balanceQty ?? '0.000';
        let weightBalance = row?.balanceWeight ?? '0.000';
        const excludingSelf =
          mode === 'edit' &&
          record !== null &&
          record !== undefined &&
          record.materialId === selected.id &&
          record.direction === 'out';
        if (excludingSelf && record) {
          quantityBalance = addDecimal(quantityBalance, record.quantity) ?? quantityBalance;
          weightBalance = addDecimal(weightBalance, record.weightKg) ?? weightBalance;
        }
        setBalance({
          quantity: clampBalance(quantityBalance),
          weightKg: clampBalance(weightBalance),
          exists: row !== null
        });
        setBalanceLoading(false);
      })
      .catch(() => {
        if (active) {
          setBalance(null);
          setBalanceLoading(false);
          setBalanceFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, direction, selected, mode, record]);

  const searchMaterials = useCallback(
    async (keyword: string) => sortMaterialsByRelevance(await api.listMaterials(keyword), keyword),
    [api]
  );

  const collectDraft = (): MovementDraft => ({
    direction,
    occurredOn,
    materialName: materialText.trim(),
    quantity: quantity.trim(),
    weightKg: weightKg.trim()
  });

  const focusField = (field: LocalProblem['field']) => {
    if (field === 'materialName') {
      materialInputRef.current?.focus();
    } else if (field === 'occurredOn') {
      dateInputRef.current?.focus();
    } else if (field === 'quantity') {
      quantityInputRef.current?.focus();
    } else {
      weightInputRef.current?.focus();
    }
  };

  const validate = (payload: MovementDraft): LocalProblem | null => {
    if (!isOccurredOn(payload.occurredOn)) {
      return { field: 'occurredOn', message: '请选择入出库日期。' };
    }
    if (!payload.materialName) {
      return { field: 'materialName', message: '请选择或输入物料名称。' };
    }
    if (!isPositiveDecimal(payload.quantity)) {
      return { field: 'quantity', message: '数量必须大于 0，且最多 3 位小数。' };
    }
    if (!isPositiveDecimal(payload.weightKg)) {
      return { field: 'weightKg', message: '重量必须大于 0，且最多 3 位小数。' };
    }
    return null;
  };

  const applyMaterial = (material: Material, focusQuantity: boolean) => {
    setSelected(material);
    setMaterialText(material.name);
    setError(null);
    if (focusQuantity) {
      quantityInputRef.current?.focus();
    }
  };

  const pickFromChips = (material: Material) => {
    if (submitting) {
      return;
    }
    applyMaterial(material, true);
  };

  const createMaterial = async (keyword: string) => {
    try {
      const created = await ensureMaterial(keyword);
      if (created) {
        applyMaterial(created, true);
      }
    } catch (err) {
      renderApiError(asApiError(err), collectDraft());
    }
  };

  const resolveMaterial = async (name: string): Promise<Material | null> => {
    if (selected && selected.name.trim() === name) {
      return selected;
    }
    const list = await api.listMaterials(name);
    const lowered = name.toLowerCase();
    const found = list.find((item) => item.name.trim().toLowerCase() === lowered) ?? null;
    if (found) {
      setSelected(found);
      setMaterialText(found.name);
      return found;
    }
    const created = await ensureMaterial(name);
    if (created) {
      setSelected(created);
      setMaterialText(created.name);
    }
    return created;
  };

  function stockErrorPanel(info: InsufficientStockInfo) {
    const qtyBad = info.quantityBad;
    const weightBad = info.weightBad;
    const title = qtyBad && weightBad ? '数量与重量都不足' : qtyBad ? '数量不足' : '重量不足';
    const ownLabel = isIn ? '本次入库' : '本次出库';
    return (
      <Banner
        tone="danger"
        title={`「${info.materialName}」${title}，保存已取消`}
        message={
          <div>
            <div className="stock-error__balance">
              <span>
                可用结存 <b>{info.availableQuantity} 件</b> / <b>{info.availableWeightKg} 千克</b>
              </span>
              <span>
                {ownLabel} <b>{info.quantity} 件</b> / <b>{info.weightKg} 千克</b>
              </span>
            </div>
            <ul className="stock-error__list">
              <li className={qtyBad ? 'is-bad' : 'is-ok'}>
                <Icon name={qtyBad ? 'alert' : 'check'} size={13} />
                {qtyBad
                  ? `数量不足：可用 ${info.availableQuantity} 件，${ownLabel} ${info.quantity} 件，超出 ${info.gapQuantity} 件`
                  : `数量充足：可用 ${info.availableQuantity} 件，${ownLabel} ${info.quantity} 件`}
              </li>
              <li className={weightBad ? 'is-bad' : 'is-ok'}>
                <Icon name={weightBad ? 'alert' : 'check'} size={13} />
                {weightBad
                  ? `重量不足：可用 ${info.availableWeightKg} 千克，${ownLabel} ${info.weightKg} 千克，超出 ${info.gapWeightKg} 千克`
                  : `重量充足：可用 ${info.availableWeightKg} 千克，${ownLabel} ${info.weightKg} 千克`}
              </li>
            </ul>
            <div className="banner__msg" style={{ marginTop: 8 }}>
              已保留填写内容，调整后可直接重试。
            </div>
          </div>
        }
      />
    );
  }

  function renderApiError(err: ApiError, payload: MovementDraft) {
    setInvalidField(fieldOfError(err));
    if (err.code === 'INSUFFICIENT_STOCK') {
      if (direction === 'out') {
        setError({ kind: 'stock', info: describeInsufficientStock(err, { ...payload, direction }) });
      } else {
        setError({
          kind: 'banner',
          tone: 'danger',
          title: '结存不足，保存已取消',
          message: `${err.message} 已保留填写内容，请调整后重试。`
        });
      }
      return;
    }
    const actions: BannerAction[] = [];
    let title = WRITE_ERROR_TITLES[err.code] ?? '保存失败';
    let message = err.message;

    if (err.code === 'UNAUTHORIZED') {
      actions.push({
        label: '重新登录',
        tone: 'primary',
        onClick: () => onRequireLogin(collectDraft())
      });
    } else if (err.code === 'TIMEOUT') {
      title = '请求超时，结果未知';
      message = '结果未知，请先刷新流水核对。';
      actions.push({
        label: '核对流水',
        tone: 'primary',
        onClick: onTimeout
      });
    }
    setError({
      kind: 'banner',
      tone: err.code === 'VALIDATION_ERROR' || err.code === 'TIMEOUT' ? 'warn' : 'danger',
      title,
      message,
      actions
    });
  }

  const submit = async (intent: 'save' | 'continue') => {
    if (submitting) {
      return;
    }
    setError(null);
    setInvalidField(null);
    const payload = collectDraft();
    const problem = validate(payload);
    if (problem) {
      setError({ kind: 'banner', tone: 'warn', title: '请检查填写内容', message: problem.message });
      setInvalidField(problem.field);
      focusField(problem.field);
      return;
    }

    setSubmitting(true);
    try {
      const material = await resolveMaterial(payload.materialName);
      if (!material) {
        setSubmitting(false);
        return;
      }
      const normalizedQuantity = normalizeDecimal(payload.quantity);
      const normalizedWeight = normalizeDecimal(payload.weightKg);
      if (normalizedQuantity === null || normalizedWeight === null) {
        throw new Error('数量或重量格式不正确。');
      }
      const input: MovementInput = {
        direction,
        occurredOn: payload.occurredOn,
        materialId: material.id,
        quantity: normalizedQuantity,
        weightKg: normalizedWeight
      };
      if (mode === 'edit' && record) {
        await api.updateMovement(record.id, input);
      } else {
        await api.createMovement(input);
      }
      setSubmitting(false);
      onSaved(intent, input);
      if (intent === 'continue') {
        setSelected(null);
        setMaterialText('');
        setQuantity('');
        setWeightKg('');
        setError(null);
        setInvalidField(null);
        window.setTimeout(() => materialInputRef.current?.focus(), 0);
      }
    } catch (err) {
      setSubmitting(false);
      renderApiError(asApiError(err), payload);
    }
  };

  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit('save');
      }}
    >
      <div className="form__error" aria-live="assertive">
        {error?.kind === 'stock' ? stockErrorPanel(error.info) : null}
        {error?.kind === 'banner' ? (
          <Banner
            tone={error.tone}
            title={error.title}
            message={error.message}
            actions={error.actions}
            dismissible
            onClose={() => setError(null)}
          />
        ) : null}
      </div>

      <div className="form__grid">
        <div className="field">
          <label className="field__label">
            <span className="req">*</span>方向
          </label>
          <div className="seg">
            <button
              type="button"
              className={`seg__btn${isIn ? ' is-active' : ''}`}
              data-dir="in"
              aria-pressed={isIn}
              disabled={submitting}
              onClick={() => {
                if (!submitting && direction !== 'in') {
                  setDirection('in');
                }
              }}
            >
              <Icon name="arrowIn" size={13} />
              入库
            </button>
            <button
              type="button"
              className={`seg__btn${!isIn ? ' is-active' : ''}`}
              data-dir="out"
              aria-pressed={!isIn}
              disabled={submitting}
              onClick={() => {
                if (!submitting && direction !== 'out') {
                  setDirection('out');
                }
              }}
            >
              <Icon name="arrowOut" size={13} />
              出库
            </button>
          </div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="movement-date">
            <span className="req">*</span>入出库日期
          </label>
          <input
            id="movement-date"
            ref={dateInputRef}
            className={`input${invalidField === 'occurredOn' ? ' is-invalid' : ''}`}
            type="date"
            value={occurredOn}
            aria-label="入出库日期"
            disabled={submitting}
            onChange={(event) => setOccurredOn(event.target.value)}
          />
          <div className="field__hint">默认当天，可修改</div>
        </div>

        <div className="field form__row--full">
          <label className="field__label">
            <span className="req">*</span>物料
          </label>
          <MaterialSelector
            value={materialText}
            selected={selected}
            pinned={quick}
            disabled={submitting}
            invalid={invalidField === 'materialName'}
            inputRef={materialInputRef}
            search={searchMaterials}
            onChangeText={(text) => {
              setMaterialText(text);
              if (!selected || selected.name !== text.trim()) {
                setSelected(null);
              }
            }}
            onPick={(material) => applyMaterial(material, true)}
            onCreate={(keyword) => {
              void createMaterial(keyword);
            }}
          />
          <div className="quick-picks">
            {quick.length ? <span className="quick-picks__label">{directionLabel}常用</span> : null}
            {quick.map((material) => (
              <button
                key={material.id}
                type="button"
                className={`quick-pick${selected?.name === material.name ? ' is-active' : ''}`}
                aria-pressed={selected?.name === material.name}
                title={`选用 ${material.name}`}
                disabled={submitting}
                onClick={() => pickFromChips(material)}
              >
                {material.name}
              </button>
            ))}
          </div>
          <div className="field__hint">点常用物料直接选中；也可输入名称搜索，没有的名称可新建</div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="movement-quantity">
            {directionLabel}数量
          </label>
          <div className="unit-field">
            <input
              id="movement-quantity"
              ref={quantityInputRef}
              className={`input num${invalidField === 'quantity' ? ' is-invalid' : ''}`}
              type="text"
              inputMode="decimal"
              placeholder="0.000"
              value={quantity}
              aria-label={`${directionLabel}数量`}
              disabled={submitting}
              onChange={(event) => setQuantity(event.target.value)}
              onBlur={() => {
                const normalized = normalizeDecimal(quantity);
                if (normalized) {
                  setQuantity(normalized);
                }
              }}
            />
            <span className="unit-field__suffix">件</span>
          </div>
          <div className="field__hint">最多 3 位小数，必须大于 0</div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="movement-weight">
            {directionLabel}重量
          </label>
          <div className="unit-field">
            <input
              id="movement-weight"
              ref={weightInputRef}
              className={`input num${invalidField === 'weightKg' ? ' is-invalid' : ''}`}
              type="text"
              inputMode="decimal"
              placeholder="0.000"
              value={weightKg}
              aria-label={`${directionLabel}重量`}
              disabled={submitting}
              onChange={(event) => setWeightKg(event.target.value)}
              onBlur={() => {
                const normalized = normalizeDecimal(weightKg);
                if (normalized) {
                  setWeightKg(normalized);
                }
              }}
            />
            <span className="unit-field__suffix">千克</span>
          </div>
          <div className="field__hint">最多 3 位小数，必须大于 0</div>
        </div>

        {direction === 'out' ? (
          <div className="form__row--full">
            {balance ? (
              <BalanceHint
                name={selected?.name ?? materialText.trim()}
                quantity={balance.quantity}
                weightKg={balance.weightKg}
                exists={balance.exists}
                excludingSelf={
                  mode === 'edit' &&
                  record !== null &&
                  record !== undefined &&
                  record.materialId === selected?.id &&
                  record.direction === 'out'
                }
                compare={{ quantity, weightKg }}
              />
            ) : (
              <div className="field__hint">
                {balanceLoading
                  ? '正在读取当前结存…'
                  : balanceFailed
                    ? '结存读取失败，保存时以服务端校验为准。'
                    : '选择物料后，这里显示该物料当前结存。'}
              </div>
            )}
          </div>
        ) : null}

        {mode === 'edit' && record ? (
          <div className="form__row--full">
            <div className="form__meta">
              <span>
                创建人 <b>{record.createdByName.trim() || actorLabel(record.createdBy)}</b> ·{' '}
                {shortDateTime(record.createdAt)}
              </span>
              <span>
                最后修改人 <b>{record.updatedByName.trim() || actorLabel(record.updatedBy)}</b> ·{' '}
                {shortDateTime(record.updatedAt)}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      <div className="form__foot">
        <div className="form__foot-note">
          {mode === 'edit' ? '修改后立即影响结存' : '每次只录一条；保存成功后自动刷新流水与结存'}
        </div>
        <button type="button" className="btn btn--ghost" disabled={submitting} onClick={onCancel}>
          取消
        </button>
        {mode === 'create' ? (
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={() => void submit('continue')}
          >
            保存并继续
          </button>
        ) : null}
        <button type="submit" className="btn btn--primary" disabled={submitting}>
          {submitting
            ? '保存中…'
            : mode === 'edit'
              ? '保存修改'
              : `保存${directionLabel}`}
        </button>
      </div>
    </form>
  );
}