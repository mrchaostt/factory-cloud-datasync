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
import { dateISO, formatQuantity, shortDateTime } from '../lib/format';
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
  /** 离线保存：已写入本地账本并等待联网同步 */
  offlineQueued?: boolean;
}

export interface MovementSubmitMeta {
  materialId: string;
  materialName: string;
  quantity: string;
  weightKg: string;
}

export type MovementSubmitPayload =
  | {
      batch: false;
      input: MovementInput;
      itemsMeta: MovementSubmitMeta[];
      workerName: string | null;
    }
  | {
      batch: true;
      input: MovementBatchInput;
      itemsMeta: MovementSubmitMeta[];
      workerName: string | null;
    };

/** 离线缓存主数据：离线时常用物料、搜索与在厂工人都从这里读取 */
export interface CachedMaster {
  materials: Material[];
  quickIn: Material[];
  quickOut: Material[];
  workers: Worker[];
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
  onCancel?(): void;
  onRequireLogin(draft: MovementDraft): void;
  onTimeout(): void;
  /** 离线模式：仅可选择已缓存的物料与在厂工人，保存写入本地账本 */
  offline?: boolean;
  /** 离线缓存主数据 */
  cachedMaster?: CachedMaster | null;
  /** 自定义提交入口（离线账本）；未传时保持 api.createMovement / createMovementsBatch */
  onSubmitMovement?: (
    payload: MovementSubmitPayload
  ) => Promise<{ offlineQueued: boolean }>;
}

const OFFLINE_BANNER_MESSAGE =
  '当前离线：仅可选择已缓存的物料与在厂职工，保存后写入本地账本，联网后自动同步';
const OFFLINE_MATERIAL_MESSAGE = '离线模式不支持新建物料，请选择本地缓存中的规格';
const OFFLINE_WORKER_MESSAGE = '离线模式不能新建职工，请选择本地缓存的在厂职工';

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

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d{0,14}$/;

function workerFromRecord(record: Movement | null | undefined): Worker | null {
  if (!record?.workerId || !record.workerName) {
    return null;
  }
  return {
    id: record.workerId,
    name: record.workerName,
    phone: null,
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
  onTimeout,
  offline = false,
  cachedMaster = null,
  onSubmitMovement
}: MovementFormProps) {
  const nextLineKey = useRef(0);

  const direction: Direction = draft?.direction ?? record?.direction ?? directionProp;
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
          quantity: formatQuantity(record.quantity),
          weightKg: record.weightKg
        })
      ];
    }
    return [makeLine(nextLineKey.current++), makeLine(nextLineKey.current++)];
  });
  const [focusedLineKey, setFocusedLineKey] = useState<number | null>(null);
  const [quick, setQuick] = useState<Material[]>([]);
  const [activeWorkers, setActiveWorkers] = useState<Worker[]>([]);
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
  const dateLabel = isIn ? '入库日期' : '出库日期';

  // 当前方向常用 Top10：chips 与下拉默认候选同源；离线读本地缓存
  useEffect(() => {
    if (offline) {
      setQuick(direction === 'in' ? (cachedMaster?.quickIn ?? []) : (cachedMaster?.quickOut ?? []));
      return;
    }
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
  }, [api, direction, offline, cachedMaster]);

  // 在厂工人快捷芯片：在线读活跃工人，离线读本地缓存
  useEffect(() => {
    if (!isIn) {
      return;
    }
    const cachedActive = (cachedMaster?.workers ?? []).filter((worker) => worker.active);
    if (offline) {
      setActiveWorkers(cachedActive);
      return;
    }
    let active = true;
    api
      .listWorkers({ includeInactive: false })
      .then((list) => {
        if (active) {
          setActiveWorkers(list.filter((worker) => worker.active));
        }
      })
      .catch(() => {
        if (active) {
          setActiveWorkers(cachedActive);
        }
      });
    return () => {
      active = false;
    };
  }, [api, isIn, offline, cachedMaster]);

  const searchMaterials = useCallback(
    async (keyword: string) => {
      if (offline) {
        const lowered = keyword.trim().toLowerCase();
        const cached = (cachedMaster?.materials ?? []).filter(
          (material) => !lowered || material.name.toLowerCase().includes(lowered)
        );
        return sortMaterialsByRelevance(cached, keyword);
      }
      return sortMaterialsByRelevance(await api.listMaterials(keyword), keyword);
    },
    [api, offline, cachedMaster]
  );

  const searchWorkers = useCallback(
    async (keyword: string) => {
      if (offline) {
        const lowered = keyword.trim().toLowerCase();
        return (cachedMaster?.workers ?? []).filter(
          (worker) =>
            worker.active !== false &&
            (!lowered ||
              worker.name.toLowerCase().includes(lowered) ||
              (worker.phone ?? '').toLowerCase().includes(lowered))
        );
      }
      return api.listWorkers({ keyword });
    },
    [api, offline, cachedMaster]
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
      return { target: { rowKey: null, field: 'occurredOn' }, message: `请选择${dateLabel}。` };
    }
    if (direction === 'in') {
      if (!selectedWorker && !workerText.trim()) {
        return { target: { rowKey: null, field: 'worker' }, message: '请选择职工。' };
      }
    } else {
      const trimmedDest = destination.trim();
      if (trimmedDest) {
        const destError = validateDestination(trimmedDest);
        if (destError) {
          return { target: { rowKey: null, field: 'destination' }, message: destError };
        }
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
      if (!POSITIVE_INTEGER_PATTERN.test(line.quantity.trim())) {
        return {
          target: { rowKey: line.key, field: 'quantity' },
          message: `${prefix}数量必须为正整数。`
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

  /** 常用物料芯片作用的目标行：严格跟随当前聚焦的物料框，未聚焦过时回退第 1 条 */
  const chipTargetLine = lines.find((line) => line.key === focusedLineKey) ?? lines[0];

  const pickFromChips = (material: Material) => {
    if (submitting) {
      return;
    }
    if (!chipTargetLine) {
      return;
    }
    // 不抢物料框焦点：点完芯片光标仍停在原物料框，可连续切换不同常用物料
    applyMaterial(chipTargetLine.key, material, false);
  };

  const showOfflineNotice = (message: string) => {
    setError({ kind: 'banner', tone: 'warn', title: '离线模式', message });
  };

  const createMaterialForLine = async (lineKey: number, keyword: string) => {
    if (offline) {
      showOfflineNotice(OFFLINE_MATERIAL_MESSAGE);
      setInvalidTarget({ rowKey: lineKey, field: 'materialName' });
      return;
    }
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
    if (offline) {
      showOfflineNotice(OFFLINE_WORKER_MESSAGE);
      return;
    }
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
          title: '没有新建职工的权限',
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
    const list = await searchWorkers(keyword);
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
    const list = offline
      ? (cachedMaster?.materials ?? []).filter(
          (item) => item.name.trim().toLowerCase() === name.toLowerCase()
        )
      : await api.listMaterials(name);
    const lowered = name.toLowerCase();
    const found = list.find((item) => item.name.trim().toLowerCase() === lowered) ?? null;
    if (found) {
      applyMaterial(line.key, found, false);
      return found;
    }
    if (offline) {
      showOfflineNotice(OFFLINE_MATERIAL_MESSAGE);
      setInvalidTarget({ rowKey: line.key, field: 'materialName' });
      return null;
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
                可用结存 <b>{formatQuantity(info.availableQuantity)} 件</b> / <b>{info.availableWeightKg} 吨</b>
              </span>
              <span>
                {ownLabel} <b>{formatQuantity(info.quantity)} 件</b> / <b>{info.weightKg} 吨</b>
              </span>
            </div>
            <ul className="stock-error__list">
              <li className={qtyBad ? 'is-bad' : 'is-ok'}>
                <Icon name={qtyBad ? 'alert' : 'check'} size={13} />
                {qtyBad
                  ? `数量不足：可用 ${formatQuantity(info.availableQuantity)} 件，${ownLabel} ${formatQuantity(info.quantity)} 件，超出 ${formatQuantity(info.gapQuantity)} 件`
                  : `数量充足：可用 ${formatQuantity(info.availableQuantity)} 件，${ownLabel} ${formatQuantity(info.quantity)} 件`}
              </li>
              <li className={weightBad ? 'is-bad' : 'is-ok'}>
                <Icon name={weightBad ? 'alert' : 'check'} size={13} />
                {weightBad
                  ? `重量不足：可用 ${info.availableWeightKg} 吨，${ownLabel} ${info.weightKg} 吨，超出 ${info.gapWeightKg} 吨`
                  : `重量充足：可用 ${info.availableWeightKg} 吨，${ownLabel} ${info.weightKg} 吨`}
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

  const submit = async () => {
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
      const destinationValue = trimmedDestination === '' ? null : trimmedDestination;
      if (direction === 'in') {
        const workerResult = await resolveWorker();
        if (!workerResult.ok) {
          setSubmitting(false);
          showProblem({
            target: { rowKey: null, field: 'worker' },
            message:
              workerResult.reason === 'ambiguous'
                ? '存在多名同名职工，请从下拉列表中按编号选择具体职工。'
                : offline
                  ? '请选择职工：只能从本地缓存的在厂职工中选择。'
                  : '请选择职工：请从在厂职工列表中选择（新增职工请由具备职工管理权限的账号操作）。'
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
        const quantity = line.quantity.trim();
        const weightKg = normalizeDecimal(line.weightKg.trim());
        if (!POSITIVE_INTEGER_PATTERN.test(quantity) || weightKg === null) {
          throw new Error('数量或重量格式不正确。');
        }
        return { materialId: material.id, quantity, weightKg };
      });

      const itemsMeta: MovementSubmitMeta[] = resolved.map(({ line, material }) => ({
        materialId: material.id,
        materialName: material.name,
        quantity: line.quantity.trim(),
        weightKg: normalizeDecimal(line.weightKg.trim()) ?? line.weightKg.trim()
      }));
      const workerName =
        direction === 'in'
          ? (worker?.name ?? selectedWorker?.name ?? workerText.trim()) || null
          : null;

      let offlineQueued = false;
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
                destination: destinationValue,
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
        const input: MovementInput =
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
                destination: destinationValue,
                materialId: only.materialId,
                quantity: only.quantity,
                weightKg: only.weightKg
              };
        if (onSubmitMovement) {
          const result = await onSubmitMovement({
            batch: false,
            input,
            itemsMeta,
            workerName
          });
          offlineQueued = result.offlineQueued;
        } else {
          await api.createMovement(input);
        }
      } else {
        const input: MovementBatchInput =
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
                destination: destinationValue,
                items
              };
        if (onSubmitMovement) {
          const result = await onSubmitMovement({
            batch: true,
            input,
            itemsMeta,
            workerName
          });
          offlineQueued = result.offlineQueued;
        } else {
          await api.createMovementsBatch(input);
        }
      }

      setSubmitting(false);
      if (mode === 'edit') {
        onSaved('save', { direction, count: items.length });
      } else {
        resetForNext();
        onSaved('continue', { direction, count: items.length, offlineQueued });
      }
    } catch (err) {
      setSubmitting(false);
      renderApiError(asApiError(err), collectDraft());
    }
  };

  const resetForNext = () => {
    setSelectedWorker(null);
    setWorkerText('');
    setDestination('');
    const line = makeLine(nextLineKey.current++);
    setLines([line]);
    setFocusedLineKey(line.key);
    setError(null);
    setInvalidTarget(null);
    window.setTimeout(() => {
      if (direction === 'in') {
        workerInputRef.current?.focus();
      } else {
        line.materialRef.current?.focus();
      }
    }, 0);
  };

  const addLine = () => {
    const line = makeLine(nextLineKey.current++);
    setLines((current) => [...current, line]);
    setFocusedLineKey(line.key);
    setError(null);
    window.setTimeout(() => line.materialRef.current?.focus(), 0);
  };

  const removeLine = (lineKey: number) => {
    setLines((current) => {
      const next = current.filter((line) => line.key !== lineKey);
      if (lineKey === focusedLineKey && next[0]) {
        setFocusedLineKey(next[0].key);
      }
      return next;
    });
    setError(null);
  };

  const multipleLines = lines.length > 1;
  const targetLines = mode === 'create' ? effectiveLines() : lines;
  const showLineNumber = multipleLines;
  const workerNameCounts = new Map<string, number>();
  for (const worker of activeWorkers) {
    const key = worker.name.trim();
    workerNameCounts.set(key, (workerNameCounts.get(key) ?? 0) + 1);
  }
  const pickWorker = (worker: Worker) => {
    if (submitting) {
      return;
    }
    setSelectedWorker(worker);
    setWorkerText(worker.name);
    setError(null);
    setInvalidTarget(null);
  };

  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {offline ? (
        <div className="form__offline" style={{ marginBottom: 14 }}>
          <Banner tone="warn" title="离线模式" message={OFFLINE_BANNER_MESSAGE} />
        </div>
      ) : null}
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
        <div className="field form__row--full">
          <label className="field__label" htmlFor="movement-date">
            <span className="req">*</span>{dateLabel}
          </label>
          <input
            id="movement-date"
            ref={dateInputRef}
            className={`input${invalidTarget?.field === 'occurredOn' ? ' is-invalid' : ''}`}
            type="date"
            value={occurredOn}
            aria-label={dateLabel}
            disabled={submitting}
            onChange={(event) => setOccurredOn(event.target.value)}
          />
          <div className="field__hint">默认当天，可修改</div>
        </div>

        {isIn ? (
          <div className="field form__row--full">
            <label className="field__label">
              <span className="req">*</span>职工
            </label>
            <WorkerSelector
              value={workerText}
              selected={selectedWorker}
              disabled={submitting}
              invalid={invalidTarget?.field === 'worker'}
              inputRef={workerInputRef}
              search={searchWorkers}
              allowCreate={false}
              offline={offline}
              cachedWorkers={cachedMaster?.workers}
              onChangeText={(text) => {
                setWorkerText(text);
                if (!selectedWorker || selectedWorker.name !== text.trim()) {
                  setSelectedWorker(null);
                }
              }}
              onPick={pickWorker}
              onCreate={(keyword) => {
                void createWorker(keyword);
              }}
            />
            {activeWorkers.length ? (
              <div className="quick-picks worker-picks" role="group" aria-label="在厂职工快捷选择">
                <span className="quick-picks__label worker-picks__label">在厂职工</span>
                {activeWorkers.map((worker) => {
                  const duplicate = (workerNameCounts.get(worker.name.trim()) ?? 0) > 1;
                  const active = selectedWorker?.id === worker.id;
                  return (
                    <button
                      key={worker.id}
                      type="button"
                      className={`quick-pick worker-pick${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      title={`选用 ${worker.name} #${worker.id}`}
                      disabled={submitting}
                      onClick={() => pickWorker(worker)}
                    >
                      {duplicate ? `${worker.name} #${worker.id.slice(0, 4)}` : worker.name}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="field form__row--full">
            <label className="field__label" htmlFor="movement-destination">
              出库去向
            </label>
            <input
              id="movement-destination"
              ref={destinationInputRef}
              className={`input${invalidTarget?.field === 'destination' ? ' is-invalid' : ''}`}
              type="text"
              maxLength={DESTINATION_MAX_LENGTH}
              placeholder="选填，如：XX公司 / 张总（可留空）"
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
              选填：可留空，或填写本次出库的客户、公司或领料人（最多 {DESTINATION_MAX_LENGTH} 字）。
            </div>
          </div>
        )}

        <div className="form__row--full lines">
          <div className="lines__head">
            <div className="lines__title">
              {isIn ? '产量明细' : '出库明细'}
              <span className="lines__count">
                {targetLines.length} 条规格 · {isIn ? '同一职工同一单据' : '同一去向同一单据'}
              </span>
            </div>
          </div>

          {quick.length ? (
            <div className="quick-picks">
              <span className="quick-picks__label">{directionLabel}常用</span>
              {quick.map((material) => (
                <button
                  key={material.id}
                  type="button"
                  className={`quick-pick${
                    chipTargetLine?.selected?.name === material.name ? ' is-active' : ''
                  }`}
                  aria-pressed={chipTargetLine?.selected?.name === material.name}
                  title={`选用 ${material.name}`}
                  disabled={submitting}
                  onMouseDown={(event) => event.preventDefault()}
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
                    <span className="line-card__index">规格 #{index + 1}</span>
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
                        hintText={offline ? '离线模式：仅可选择本地缓存物料' : undefined}
                        disabled={submitting}
                        invalid={lineInvalid && invalidTarget?.field === 'materialName'}
                        ariaLabel={showLineNumber ? `第 ${index + 1} 条规格物料名称` : '物料名称'}
                        inputRef={line.materialRef}
                        search={searchMaterials}
                        onFocus={() => setFocusedLineKey(line.key)}
                        onChangeText={(text) => {
                          setFocusedLineKey(line.key);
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
                          setFocusedLineKey(line.key);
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
                          inputMode="numeric"
                          placeholder="0"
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
                        />
                        <span className="unit-field__suffix">件</span>
                      </div>
                      <div className="field__hint">正整数</div>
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
                        <span className="unit-field__suffix">吨</span>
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

          {mode === 'create' ? (
            <button
              type="button"
              className="btn btn--ghost lines__add-bottom"
              disabled={submitting}
              onClick={addLine}
            >
              <Icon name="plus" size={13} />
              添加一条规格
            </button>
          ) : null}

          <div className="field__hint">
            {mode === 'edit'
              ? '编辑模式只保留当前这一条；修改后立即影响结存。'
              : direction === 'out'
                ? '可一次录入同一去向的多种规格；出库时服务端按整张单合计校验结存。'
                : '可一次补录同一职工的多种规格；保存后按物料分别汇总结存。'}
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
            : '保存后不关闭弹窗，可连续录入下一单；点「关闭」返回主界面'}
        </div>
        {mode === 'create' && onCancel ? (
          <button type="button" className="btn" disabled={submitting} onClick={onCancel}>
            关闭
          </button>
        ) : null}
        <button type="submit" className="btn btn--primary" disabled={submitting}>
          {submitting ? (offline ? '写入本地…' : '保存中…') : offline ? '保存到本地' : '保存'}
        </button>
      </div>
    </form>
  );
}
