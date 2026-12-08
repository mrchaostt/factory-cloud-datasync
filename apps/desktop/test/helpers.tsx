import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type {
  LoginResult,
  Material,
  Movement,
  MovementExcelExport,
  Paginated,
  StatsToday,
  StockRow,
  User,
  UserAccount,
  Worker,
  WorkerProductionResult
} from '@factory-cloud-datasnyc/shared';
import { ApiProvider, type DesktopApi } from '../src/lib/api-context';
import type { PageDataProps } from '../src/pages/page-props';

export const noop = () => {};

export const pageProps: PageDataProps = {
  version: 0,
  refreshNonce: 0,
  onLoaded: noop,
  onFetchState: noop,
  onRequireLogin: noop
};

export const LOGGER_USER: User = {
  id: 'u-logger',
  displayName: '王建国',
  role: 'logger',
  permissions: ['movements:write']
};

/** 只读录入员：没有任何业务写权限 */
export const READONLY_LOGGER_USER: User = {
  id: 'u-logger-readonly',
  displayName: '只读员',
  role: 'logger',
  permissions: []
};

export const ADMIN_USER: User = {
  id: 'u-admin',
  displayName: '管理员',
  role: 'admin',
  permissions: []
};

export const BOSS_USER: User = {
  id: 'u-boss',
  displayName: '陈老板',
  role: 'boss',
  permissions: []
};

export function mkMaterial(id: string, name: string): Material {
  return { id, name };
}

export function mkMovement(overrides: Partial<Movement> = {}): Movement {
  return {
    id: 'mv-1',
    direction: 'in',
    occurredOn: '2026-11-27',
    materialId: 'm-1',
    materialName: '钢丝2.0',
    workerId: null,
    workerName: null,
    quantity: '5.000',
    weightKg: '0.750',
    createdBy: 'u-editor',
    createdByName: '王建国',
    updatedBy: 'u-editor',
    updatedByName: '王建国',
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T03:00:00.000Z',
    ...overrides
  };
}

export function mkWorker(id = 'w-1', name = '张三', overrides: Partial<Worker> = {}): Worker {
  return {
    id,
    name,
    phone: null,
    active: true,
    createdAt: '2026-11-20T02:00:00.000Z',
    updatedAt: '2026-11-20T02:00:00.000Z',
    deactivatedAt: null,
    ...overrides
  };
}

export function mkUserAccount(
  id = 'u-logger',
  username = 'logger01',
  overrides: Partial<UserAccount> = {}
): UserAccount {
  return {
    id,
    username,
    displayName: '王建国',
    role: 'logger',
    enabled: true,
    createdAt: '2026-11-20T02:00:00.000Z',
    permissions: ['movements:write'],
    ...overrides
  };
}

export function mkWorkerProduction(
  overrides: Partial<WorkerProductionResult> = {}
): WorkerProductionResult {
  return {
    worker: mkWorker(),
    from: null,
    to: null,
    direction: null,
    items: [],
    movements: [],
    ...overrides
  };
}

export function mkStockRow(overrides: Partial<StockRow> = {}): StockRow {
  return {
    materialId: 'm-1',
    materialName: '钢丝2.0',
    inQty: '20.000',
    inWeight: '3.000',
    outQty: '15.000',
    outWeight: '2.250',
    balanceQty: '5.000',
    balanceWeight: '0.750',
    ...overrides
  };
}

export function mkPage<T>(items: T[], page = 1, pageSize = 20, total = items.length): Paginated<T> {
  return { items, total, page, pageSize };
}

export function mkStats(overrides: Partial<StatsToday> = {}): StatsToday {
  return {
    date: '2026-11-27',
    in: { recordCount: 3, quantity: '513.000', weightKg: '1572.500' },
    out: { recordCount: 2, quantity: '126.000', weightKg: '243.600' },
    ...overrides
  };
}

export function mkLoginResult(user: User = LOGGER_USER): LoginResult {
  return { token: 'token-1', user };
}

/** 最小 ZIP 头（PK\x03\x04），用于验证保存前接受真实 .xlsx 字节 */
export function mkMovementExport(overrides: Partial<MovementExcelExport> = {}): MovementExcelExport {
  return {
    fileName: '出入库流水_2026-11-30.xlsx',
    base64: 'UEsDBAoAAAAAAAAAIQAAAAAAAAAAAAAAAA==',
    rowCount: 3,
    ...overrides
  };
}

export function createFakeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  // 默认返回录入员资料；需要其它角色时由用例通过 overrides.me 指定
  const base: DesktopApi = {
    setToken: vi.fn(),
    login: vi.fn(async () => mkLoginResult()),
    me: vi.fn(async () => mkLoginResult().user),
    statsToday: vi.fn(async () => mkStats()),
    listMovements: vi.fn(async () => mkPage<Movement>([])),
    exportMovementsExcel: vi.fn(async () => mkMovementExport()),
    exportMovementDetailsExcel: vi.fn(async () =>
      mkMovementExport({ fileName: '简易出入库表_2026-11-30.xlsx', rowCount: 2 })
    ),
    exportWorkerProductionExcel: vi.fn(async () =>
      mkMovementExport({ fileName: '职工产量统计_2026-11-30.xlsx', rowCount: 3, workerCount: 1 })
    ),
    createMovement: vi.fn(async () => mkMovement()),
    createMovementsBatch: vi.fn(async () => [mkMovement()]),
    updateMovement: vi.fn(async () => mkMovement()),
    deleteMovement: vi.fn(async () => undefined),
    listStock: vi.fn(async () => mkPage<StockRow>([])),
    listMaterials: vi.fn(async () => []),
    quickMaterials: vi.fn(async () => []),
    createMaterial: vi.fn(async (name: string) => mkMaterial('m-new', name)),
    listWorkers: vi.fn(async () => []),
    createWorker: vi.fn(async (input) =>
      mkWorker('w-new', input.name, { phone: input.phone ?? null })
    ),
    updateWorker: vi.fn(async (id, patch) => {
      const worker = mkWorker(id, patch.name ?? '张三', {
        phone: patch.phone !== undefined ? patch.phone : null
      });
      if (patch.active !== undefined) {
        worker.active = patch.active;
        worker.deactivatedAt = patch.active ? null : worker.deactivatedAt;
      }
      return worker;
    }),
    deleteWorker: vi.fn(async () => undefined),
    getWorkerProduction: vi.fn(async () => mkWorkerProduction()),
    changePassword: vi.fn(async () => undefined),
    listUsers: vi.fn(async () => []),
    createUser: vi.fn(async (input) =>
      mkUserAccount('u-new', input.username, {
        displayName: input.displayName,
        role: input.role ?? 'logger',
        permissions: input.permissions ?? ['movements:write']
      })
    ),
    updateUser: vi.fn(async (id, input) =>
      mkUserAccount(id, 'account', {
        role: input.role ?? 'logger',
        enabled: input.enabled ?? true,
        displayName: input.displayName ?? '账号',
        permissions: input.permissions ?? ['movements:write']
      })
    ),
    deleteUser: vi.fn(async () => undefined),
    resetUserPassword: vi.fn(async () => undefined)
  };
  return Object.assign(base, overrides);
}

export function renderWithApi(ui: ReactElement, api: DesktopApi) {
  return render(<ApiProvider api={api}>{ui}</ApiProvider>);
}
