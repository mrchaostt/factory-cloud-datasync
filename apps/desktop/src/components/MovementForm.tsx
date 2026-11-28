import {
  createRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject
} from 'react';
import {
  DESTINATION_MAX_LENGTH,
  MAX_PAGE_SIZE,
  isOccurredOn,
  isPositiveDecimal,
  validateDestination,
  type ApiError,
  type Direction,
  type Material,
  type Movement,
  type MovementBatchInput,
  type MovementInput,
  type Worker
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
import { WorkerSelector } from './WorkerSelector';
import { Icon } from './Icon';

export interface MovementLineDraft {
  material: Material | null;
  materialName: string;
  quantity: string;
  weightKg: string;
}

/** 401 草稿：恢复方向、日期、工人/出库去向及全部规格行（含已选主数据） */
export interface MovementDraft {
  direction: Direction;
  occurredOn: string;
  worker: Worker | null;
  workerName: string;
  destination: string;
  lines: MovementLineDraft[];
}

export interface MovementSavedSummary {
  direction: Direction;
  /** 本次保存的规格行数（批量录入 > 1） */
  count: number;
}

export interface MovementFormProps {
  mode: 'create' | 'edit';
  direction: Direction;
  record?: Movement | null;
  draft?: MovementDraft | null;
  api: DesktopApi;
  actorLabel(id: string): string;
  ensureMaterial(name: string): Promise<Material | null>;
  onSaved(intent: 'save' | 'continue', summary: MovementSavedSummary): void;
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

type LocalField = 'occurredOn' | 'worker' | 'destination' | 'materialName' | 'quantity' | 'weightKg';

interface InvalidTarget {
  rowKey: number | null;
  field: LocalField;
}

interface LocalProblem {
  target: InvalidTarget;
  message: string;
}

interface LineState {
  key: number;
  materialText: string;
  selected: Material | null;
  quantity: string;
  weightKg: string;
  materialRef: RefObject<HTMLInputElement | null>;
  quantityRef: RefObject<HTMLInputElement | null>;
  weightRef: RefObject<HTMLInputElement | null>;
}

function workerFromRecord(record: Movement | null | undefined): Worker | null {
  if (!record?.workerId || !record.workerName) {
    return null;
  }
  return {
    id: record.workerId,
    name: record.workerName,
    active: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    deactivatedAt: null
  };
}

function makeLine(
  key: number,
  init: {
    materialText?: string;
    selected?: Material | null;
    quantity?: string;
    weightKg?: string;
  } = {}
): LineState {
  return {
    key,
    materialText: init.materialText ?? '',
    selected: init.selected ?? null,
    quantity: init.quantity ?? '',
    weightKg: init.weightKg ?? '',
    materialRef: createRef<HTMLInputElement>(),
    quantityRef: createRef<HTMLInputElement>(),
    weightRef: createRef<HTMLInputElement>()
  };
}

/** 出库行内结存提示：每次选中物料后单独读取 */
function OutBalanceHint({
  api,
  selected,
  materialText,
  mode,
  record,
  compare
}: {
  api: DesktopApi;
  selected: Material | null;
  materialText: string;
  mode: 'create' | 'edit';
  record?: Movement | null;
  compare: { quantity: string; weightKg: string };
}) {
  const [balance, setBalance] = useState<{ quantity: string; weightKg: string; exists: boolean } | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!selected) {
      setBalance(null);
      setLoading(false);
      setFailed(false);
      return;
    }
    let active = true;
    setLoading(true);
    setFailed(false);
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
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          setBalance(null);
          setLoading(false);
          setFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, selected, mode, record]);

  if (balance) {
    return (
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
        compare={compare}
      />
    );
  }
  return (
    <div className="field__hint">
      {loading
        ? '正在读取当前结存…'
        : failed
          ? '结存读取失败，保存时以服务端校验为准。'
          : '选择物料后，这里显示该物料当前结存。'}
    </div>
  );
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
  const nextLineKey = useRef(0);

  const [direction, setDirection] = useState<Direction>(
    draft?.direction ?? record?.direction ?? directionProp
  );
  const [occurredOn, setOccurredOn] = useState(
    draft?.occurredOn ?? record?.occurredOn ?? dateISO(new Date())
  );
  const initialWorker = draft?.worker ?? workerFromRecord(record);
  const [workerText, setWorkerText] = useState(draft?.workerName ?? initialWorker?.name ?? '');
  const [selectedWorker, setSelectedWorker] = useState<Worker | null>(initialWorker);
  const [destination, setDestination] = useState(draft?.destination ?? record?.destination ?? '');
  const [lines, setLines] = useState<LineState[]>(() => {
    const draftLines = draft?.lines ?? [];
    if (draftLines.length > 0) {
      return draftLines.map((line) =>
        makeLine(nextLineKey.current++, {
          materialText: line.materialName,
          selected: line.material,
          quantity: line.quantity,
          weightKg: line.weightKg
        })
      );
    }
    if (record) {
      return [
        makeLine(nextLineKey.current++, {
          materialText: record.materialName,
          selected: { id: record.materialId, name: record.materialName },
          quantity: record.quantity,
          weightKg: record.weightKg
        })
      ];
    }
    return [makeLine(nextLineKey.current++)];
  });
  const [activeLineKey, setActiveLineKey] = useState(lines[0]?.key ?? 0);
  const [quick, setQuick] = useState<Material[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [invalidTarget, setInvalidTarget] = useState<InvalidTarget | null>(null);

  const workerInputRef = useRef<HTMLInputElement | null>(null);
  const destinationInputRef = useRef<HTMLInputElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);

  // 打开表单即把焦点放到工人框（入库）或出库去向框（出库）；已有值时直接落到物料
  useEffect(() => {
    if (direction === 'in') {
      if (!selectedWorker && !workerText.trim()) {
        workerInputRef.current?.focus();
      } else {
        lines[0]?.materialRef.current?.focus();
      }
    } else if (!destination.trim()) {
      destinationInputRef.current?.focus();
    } else {
      lines[0]?.materialRef.current?.focus();
    }
    // 仅首次挂载执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const searchMaterials = useCallback(
    async (keyword: string) => sortMaterialsByRelevance(await api.listMaterials(keyword), keyword),
    [api]
  );

  const searchWorkers = useCallback(
    async (keyword: string) => api.listWorkers({ keyword }),
    [api]
  );

  const collectDraft = (): MovementDraft => ({
    direction,
    occurredOn,
    worker: selectedWorker,
    workerName: selectedWorker?.name ?? workerText.trim(),
    destination: destination.trim(),
    lines: lines.map((line) => ({
      material: line.selected,
      materialName: line.materialText.trim(),
      quantity: line.quantity.trim(),
      weightKg: line.weightKg.trim()
    }))
  });

  const focusProblem = (target: InvalidTarget) => {
    if (target.field === 'occurredOn') {
      dateInputRef.current?.focus();
      return;
    }
    if (target.field === 'worker') {
      workerInputRef.current?.focus();
      return;
    }
    if (target.field === 'destination') {
      destinationInputRef.current?.focus();
      return;
    }
    const line = lines.find((item) => item.key === target.rowKey);
    if (!line) {
      return;
    }
    if (target.field === 'materialName') {
      line.materialRef.current?.focus();
    } else if (target.field === 'quantity') {
      line.quantityRef.current?.focus();
    } else {
      line.weightRef.current?.focus();
    }
  };

  const showProblem = (problem: LocalProblem) => {
    setError({ kind: 'banner', tone: 'warn', title: '请检查填写内容', message: problem.message });
    setInvalidTarget(problem.target);
    focusProblem(problem.target);
    window.setTimeout(() => focusProblem(problem.target), 0);
  };

  /** 新建模式允许额外的空白行；编辑模式始终只校验当前这一条 */
  const effectiveLines = (): LineState[] => {
    if (mode === 'edit') {
      return lines;
    }
    return lines.filter(
      (line) =>
        line.materialText.trim() !== '' || line.quantity.trim() !== '' || line.weightKg.trim() !== ''
    );
  };

  const validate = (): LocalProblem | null => {
    if (!isOccurredOn(occurredOn)) {
      return { target: { rowKey: null, field: 'occurredOn' }, message: '请选择入出库日期。' };
    }
    if (direction === 'in') {
      if (!selectedWorker && !workerText.trim()) {
        return { target: { rowKey: null, field: 'worker' }, message: '请选择工人。' };
      }
    } else {
      const trimmedDest = destination.trim();
      if (!trimmedDest) {
        return { target: { rowKey: null, field: 'destination' }, message: '请填写出库去向。' };
      }
      const destError = validateDestination(trimmedDest);
      if (destError) {
        return { target: { rowKey: null, field: 'destination' }, message: destError };
      }
    }
    const targetLines = effectiveLines();
    if (targetLines.length === 0) {
      return {
        target: { rowKey: lines[0]?.key ?? null, field: 'materialName' },
        message: lines.length > 1 ? '请至少填写一条规格产量。' : '请选择或输入物料名称。'
      };
    }
    const multiple = targetLines.length > 1;
    for (let index = 0; index < targetLines.length; index += 1) {
      const line = targetLines[index];
      if (!line) {
        continue;
      }
      const prefix = multiple ? `第 ${index + 1} 条规格：` : '';
      if (!line.materialText.trim()) {
        return {
          target: { rowKey: line.key, field: 'materialName' },
          message: `${prefix}请选择或输入物料名称。`
        };
      }
      if (!isPositiveDecimal(line.quantity.trim())) {
        return {
          target: { rowKey: line.key, field: 'quantity' },
          message: `${prefix}数量必须大于 0，且最多 3 位小数。`
        };
      }
      if (!isPositiveDecimal(line.weightKg.trim())) {
        return {
          target: { rowKey: line.key, field: 'weightKg' },
          message: `${prefix}重量必须大于 0，且最多 3 位小数。`
        };
      }
    }
    return null;
  };

  const applyMaterial = (lineKey: number, material: Material, focusQuantity: boolean) => {
    setLines((current) =>
      current.map((line) =>
        line.key === lineKey ? { ...line, selected: material, materialText: material.name } : line
      )
    );
    setError(null);
    if (focusQuantity) {
      const line = lines.find((item) => item.key === lineKey);
      window.setTimeout(() => line?.quantityRef.current?.focus(), 0);
    }
  };

  const pickFromChips = (material: Material) => {
    if (submitting) {
      return;
    }
    const target = lines.find((line) => line.key === activeLineKey) ?? lines[0];
    if (!target) {
      return;
    }
    applyMaterial(target.key, material, true);
  };

  const createMaterialForLine = async (lineKey: number, keyword: string) => {
    try {
      const created = await ensureMaterial(keyword);
      if (created) {
        applyMaterial(lineKey, created, true);
      }
    } catch (err) {
      renderApiError(asApiError(err), collectDraft());
    }
  };

  const createWorker = async (keyword: string) => {
    try {
      const created = await api.createWorker({ name: keyword });
      setSelectedWorker(created);
      setWorkerText(created.name);
      setError(null);
      setInvalidTarget(null);
    } catch (err) {
      const apiError = asApiError(err);
      if (apiError.code === 'FORBIDDEN') {
        setError({
          kind: 'banner',
          tone: 'danger',
          title: '没有新建工人的权限',
          message: apiError.message
        });
        return;
      }
      renderApiError(apiError, collectDraft());
    }
  };

  const resolveWorker = async (): Promise<
    { ok: true; worker: Worker } | { ok: false; reason: 'empty' | 'ambiguous' }
  > => {
    if (selectedWorker) {
      return { ok: true, worker: selectedWorker };
    }
    const keyword = workerText.trim();
    if (!keyword) {
      return { ok: false, reason: 'empty' };
    }
    const list = await api.listWorkers({ keyword });
    const exactMatches = list.filter(
      (item) => item.name.trim().toLowerCase() === keyword.toLowerCase()
    );
    if (exactMatches.length === 1 && exactMatches[0]) {
      setSelectedWorker(exactMatches[0]);
      setWorkerText(exactMatches[0].name);
      return { ok: true, worker: exactMatches[0] };
    }
    if (exactMatches.length > 1) {
      return { ok: false, reason: 'ambiguous' };
    }
    return { ok: false, reason: 'empty' };
  };

  const resolveMaterial = async (line: LineState): Promise<Material | null> => {
    const name = line.materialText.trim();
    if (line.selected && line.selected.name.trim() === name) {
      return line.selected;
    }
    const list = await api.listMaterials(name);
    const lowered = name.toLowerCase();
    const found = list.find((item) => item.name.trim().toLowerCase() === lowered) ?? null;
    if (found) {
      applyMaterial(line.key, found, false);
      return found;
    }
    const created = await ensureMaterial(name);
    if (created) {
      applyMaterial(line.key, created, false);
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
    setInvalidTarget({ rowKey: null, field: fieldOfError(err) as LocalField });
    if (err.code === 'INSUFFICIENT_STOCK') {
      const details = err.details;
      const fallbackLine =
        lines.find((line) => {
          const materialId = typeof details.materialId === 'string' ? details.materialId : undefined;
          const materialName =
            typeof details.materialName === 'string' ? details.materialName : undefined;
          return (
            (materialId !== undefined && line.selected?.id === materialId) ||
            (materialName !== undefined && line.materialText.trim() === materialName)
          );
        }) ?? lines[0];
      if (direction === 'out' && fallbackLine) {
        setError({
          kind: 'stock',
          info: describeInsufficientStock(err, {
            materialName: fallbackLine.materialText.trim(),
            quantity: fallbackLine.quantity.trim(),
            weightKg: fallbackLine.weightKg.trim(),
            direction
          })
        });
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
        onClick: () => onRequireLogin(payload)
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

  const resetForContinue = () => {
    const fresh = makeLine(nextLineKey.current++);
    setLines([fresh]);
    setActiveLineKey(fresh.key);
    setError(null);
    setInvalidTarget(null);
    window.setTimeout(() => fresh.materialRef.current?.focus(), 0);
  };

  const submit = async (intent: 'save' | 'continue') => {
    if (submitting) {
      return;
    }
    setError(null);
    setInvalidTarget(null);
    const problem = validate();
    if (problem) {
      showProblem(problem);
      return;
    }

    setSubmitting(true);
    try {
      let worker: Worker | null = null;
      const trimmedDestination = destination.trim();
      if (direction === 'in') {
        const workerResult = await resolveWorker();
        if (!workerResult.ok) {
          setSubmitting(false);
          showProblem({
            target: { rowKey: null, field: 'worker' },
            message:
              workerResult.reason === 'ambiguous'
                ? '存在多名同名工人，请从下拉列表中按编号选择具体工人。'
                : '请选择工人：可从下拉中选择，或点「新建工人」快捷创建。'
          });
          return;
        }
        worker = workerResult.worker;
      }

      const targetLines = effectiveLines();
      const resolved: Array<{ line: LineState; material: Material }> = [];
      for (const line of targetLines) {
        const material = await resolveMaterial(line);
        if (!material) {
          setSubmitting(false);
          return;
        }
        resolved.push({ line, material });
      }

      const items = resolved.map(({ line, material }) => {
        const quantity = normalizeDecimal(line.quantity.trim());
        const weightKg = normalizeDecimal(line.weightKg.trim());
        if (quantity === null || weightKg === null) {
          throw new Error('数量或重量格式不正确。');
        }
        return { materialId: material.id, quantity, weightKg };
      });

      if (mode === 'edit' && record) {
        const only = items[0];
        if (!only) {
          setSubmitting(false);
          return;
        }
        const patch: MovementInput =
          direction === 'in'
            ? {
                direction: 'in',
                occurredOn,
                workerId: worker!.id,
                destination: null,
                materialId: only.materialId,
                quantity: only.quantity,
                weightKg: only.weightKg
              }
            : {
                direction: 'out',
                occurredOn,
                destination: trimmedDestination,
                materialId: only.materialId,
                quantity: only.quantity,
                weightKg: only.weightKg
              };
        await api.updateMovement(record.id, patch);
      } else if (items.length === 1) {
        const only = items[0];
        if (!only) {
          setSubmitting(false);
          return;
        }
        const payload: MovementInput =
          direction === 'in'
            ? {
                direction: 'in',
                occurredOn,
                workerId: worker!.id,
                materialId: only.materialId,
                quantity: only.quantity,
                weightKg: only.weightKg
              }
            : {
                direction: 'out',
                occurredOn,
                destination: trimmedDestination,
                materialId: only.materialId,
                quantity: only.quantity,
                weightKg: only.weightKg
              };
        await api.createMovement(payload);
      } else {
        const batch: MovementBatchInput =
          direction === 'in'
            ? {
                direction: 'in',
                occurredOn,
                workerId: worker!.id,
                items
              }
            : {
                direction: 'out',
                occurredOn,
                destination: trimmedDestination,
                items
              };
        await api.createMovementsBatch(batch);
      }

      setSubmitting(false);
      onSaved(intent, { direction, count: items.length });
      if (intent === 'continue') {
        resetForContinue();
      }
    } catch (err) {
      setSubmitting(false);
      renderApiError(asApiError(err), collectDraft());
    }
  };

  const addLine = () => {
    const line = makeLine(nextLineKey.current++);
    setLines((current) => [...current, line]);
    setActiveLineKey(line.key);
    setError(null);
    window.setTimeout(() => line.materialRef.current?.focus(), 0);
  };

  const removeLine = (lineKey: number) => {
    setLines((current) => {
      const next = current.filter((line) => line.key !== lineKey);
      if (lineKey === activeLineKey && next[0]) {
        setActiveLineKey(next[0].key);
      }
      return next;
    });
    setError(null);
  };

  const multipleLines = lines.length > 1;
  const targetLines = mode === 'create' ? effectiveLines() : lines;
  const showLineNumber = multipleLines;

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
            className={`input${invalidTarget?.field === 'occurredOn' ? ' is-invalid' : ''}`}
            type="date"
            value={occurredOn}
            aria-label="入出库日期"
            disabled={submitting}
            onChange={(event) => setOccurredOn(event.target.value)}
          />
          <div className="field__hint">默认当天，可修改</div>
        </div>

        {isIn ? (
          <div className="field form__row--full">
            <label className="field__label">
              <span className="req">*</span>工人
            </label>
            <WorkerSelector
              value={workerText}
              selected={selectedWorker}
              disabled={submitting}
              invalid={invalidTarget?.field === 'worker'}
              inputRef={workerInputRef}
              search={searchWorkers}
              onChangeText={(text) => {
                setWorkerText(text);
                if (!selectedWorker || selectedWorker.name !== text.trim()) {
                  setSelectedWorker(null);
                }
              }}
              onPick={(worker) => {
                setSelectedWorker(worker);
                setWorkerText(worker.name);
                setError(null);
              }}
              onCreate={(keyword) => {
                void createWorker(keyword);
              }}
            />
            <div className="field__hint">
              {selectedWorker
                ? `已选工人：${selectedWorker.name} · #${selectedWorker.id.slice(0, 4)} · 创建于 ${shortDateTime(
                    selectedWorker.createdAt
                  )}`
                : '输入姓名实时搜索在厂工人；没有该工人时可在下拉底部快捷新建（允许重名）。'}
            </div>
          </div>
        ) : (
          <div className="field form__row--full">
            <label className="field__label" htmlFor="movement-destination">
              <span className="req">*</span>出库去向
            </label>
            <input
              id="movement-destination"
              ref={destinationInputRef}
              className={`input${invalidTarget?.field === 'destination' ? ' is-invalid' : ''}`}
              type="text"
              maxLength={DESTINATION_MAX_LENGTH}
              placeholder="例如：XX公司 / 张三"
              value={destination}
              aria-label="出库去向"
              disabled={submitting}
              onChange={(event) => {
                setDestination(event.target.value);
                if (invalidTarget?.field === 'destination') {
                  setInvalidTarget(null);
                }
              }}
            />
            <div className="field__hint">
              填写本次出库的客户、公司或领料人（最多 {DESTINATION_MAX_LENGTH} 字）。
            </div>
          </div>
        )}

        <div className="form__row--full lines">
          <div className="lines__head">
            <div className="lines__title">
              {isIn ? '产量明细' : '出库明细'}
              <span className="lines__count">
                {targetLines.length} 条规格 · {isIn ? '同一工人同一单据' : '同一去向同一单据'}
              </span>
            </div>
            {mode === 'create' ? (
              <button type="button" className="btn btn--sm" disabled={submitting} onClick={addLine}>
                <Icon name="plus" size={13} />
                添加一条规格
              </button>
            ) : null}
          </div>

          {quick.length ? (
            <div className="quick-picks">
              <span className="quick-picks__label">{directionLabel}常用</span>
              {quick.map((material) => (
                <button
                  key={material.id}
                  type="button"
                  className={`quick-pick${
                    (lines.find((line) => line.key === activeLineKey) ?? lines[0])?.selected?.name ===
                    material.name
                      ? ' is-active'
                      : ''
                  }`}
                  aria-pressed={
                    (lines.find((line) => line.key === activeLineKey) ?? lines[0])?.selected?.name ===
                    material.name
                  }
                  title={`选用 ${material.name}`}
                  disabled={submitting}
                  onClick={() => pickFromChips(material)}
                >
                  {material.name}
                </button>
              ))}
            </div>
          ) : null}

          <div className="lines__list">
            {lines.map((line, index) => {
              const lineInvalid = invalidTarget?.rowKey === line.key;
              const quantityLabel = showLineNumber
                ? `第 ${index + 1} 条${directionLabel}数量`
                : `${directionLabel}数量`;
              const weightLabel = showLineNumber
                ? `第 ${index + 1} 条${directionLabel}重量`
                : `${directionLabel}重量`;
              return (
                <div
                  key={line.key}
                  className={`line-card${lineInvalid ? ' is-invalid' : ''}`}
                  data-line-key={line.key}
                >
                  <div className="line-card__head">
                    <span className="line-card__index">规格 {index + 1}</span>
                    {mode === 'create' && multipleLines ? (
                      <button
                        type="button"
                        className="icon-btn icon-btn--danger"
                        title={`删除第 ${index + 1} 条规格`}
                        aria-label={`删除第 ${index + 1} 条规格`}
                        disabled={submitting}
                        onClick={() => removeLine(line.key)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    ) : null}
                  </div>
                  <div className="line-card__grid">
                    <div className="field line-card__material">
                      <label className="field__label">
                        <span className="req">*</span>物料
                      </label>
                      <MaterialSelector
                        value={line.materialText}
                        selected={line.selected}
                        pinned={quick}
                        disabled={submitting}
                        invalid={lineInvalid && invalidTarget?.field === 'materialName'}
                        ariaLabel={showLineNumber ? `第 ${index + 1} 条规格物料名称` : '物料名称'}
                        inputRef={line.materialRef}
                        search={searchMaterials}
                        onChangeText={(text) => {
                          setActiveLineKey(line.key);
                          setLines((current) =>
                            current.map((item) =>
                              item.key === line.key
                                ? {
                                    ...item,
                                    materialText: text,
                                    selected:
                                      item.selected && item.selected.name === text.trim()
                                        ? item.selected
                                        : null
                                  }
                                : item
                            )
                          );
                        }}
                        onPick={(material) => {
                          setActiveLineKey(line.key);
                          applyMaterial(line.key, material, true);
                        }}
                        onCreate={(keyword) => {
                          void createMaterialForLine(line.key, keyword);
                        }}
                      />
                    </div>
                    <div className="field">
                      <label className="field__label">{directionLabel}数量</label>
                      <div className="unit-field">
                        <input
                          ref={line.quantityRef}
                          className={`input num${
                            lineInvalid && invalidTarget?.field === 'quantity' ? ' is-invalid' : ''
                          }`}
                          type="text"
                          inputMode="decimal"
                          placeholder="0.000"
                          value={line.quantity}
                          aria-label={quantityLabel}
                          disabled={submitting}
                          onChange={(event) =>
                            setLines((current) =>
                              current.map((item) =>
                                item.key === line.key
                                  ? { ...item, quantity: event.target.value }
                                  : item
                              )
                            )
                          }
                          onBlur={() => {
                            const normalized = normalizeDecimal(line.quantity);
                            if (normalized) {
                              setLines((current) =>
                                current.map((item) =>
                                  item.key === line.key
                                    ? { ...item, quantity: normalized }
                                    : item
                                )
                              );
                            }
                          }}
                        />
                        <span className="unit-field__suffix">件</span>
                      </div>
                    </div>
                    <div className="field">
                      <label className="field__label">{directionLabel}重量</label>
                      <div className="unit-field">
                        <input
                          ref={line.weightRef}
                          className={`input num${
                            lineInvalid && invalidTarget?.field === 'weightKg' ? ' is-invalid' : ''
                          }`}
                          type="text"
                          inputMode="decimal"
                          placeholder="0.000"
                          value={line.weightKg}
                          aria-label={weightLabel}
                          disabled={submitting}
                          onChange={(event) =>
                            setLines((current) =>
                              current.map((item) =>
                                item.key === line.key
                                  ? { ...item, weightKg: event.target.value }
                                  : item
                              )
                            )
                          }
                          onBlur={() => {
                            const normalized = normalizeDecimal(line.weightKg);
                            if (normalized) {
                              setLines((current) =>
                                current.map((item) =>
                                  item.key === line.key
                                    ? { ...item, weightKg: normalized }
                                    : item
                                )
                              );
                            }
                          }}
                        />
                        <span className="unit-field__suffix">千克</span>
                      </div>
                    </div>
                  </div>
                  {direction === 'out' ? (
                    <OutBalanceHint
                      api={api}
                      selected={line.selected}
                      materialText={line.materialText}
                      mode={mode}
                      record={record}
                      compare={{ quantity: line.quantity, weightKg: line.weightKg }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="field__hint">
            {mode === 'edit'
              ? '编辑模式只保留当前这一条；修改后立即影响结存。'
              : direction === 'out'
                ? '可一次录入同一去向的多种规格；出库时服务端按整张单合计校验结存。'
                : '可一次补录同一工人的多种规格；保存后按物料分别汇总结存。'}
          </div>
        </div>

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
          {mode === 'edit'
            ? '修改后立即影响结存'
            : direction === 'out'
              ? '同一去向可录多条规格；保存成功后自动刷新流水与结存'
              : '同一工人可录多条规格；保存成功后自动刷新流水与结存'}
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
