import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type {
  LoginResult,
  Material,
  Movement,
  Paginated,
  StatsToday,
  StockRow,
  User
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

export const EDITOR_USER: User = { id: 'u-editor', displayName: '王建国', role: 'editor' };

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

export function mkLoginResult(user: User = EDITOR_USER): LoginResult {
  return { token: 'token-1', user };
}

export function createFakeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  const base: DesktopApi = {
    setToken: vi.fn(),
    login: vi.fn(async () => mkLoginResult()),
    statsToday: vi.fn(async () => mkStats()),
    listMovements: vi.fn(async () => mkPage<Movement>([])),
    createMovement: vi.fn(async () => mkMovement()),
    updateMovement: vi.fn(async () => mkMovement()),
    deleteMovement: vi.fn(async () => undefined),
    listStock: vi.fn(async () => mkPage<StockRow>([])),
    listMaterials: vi.fn(async () => []),
    quickMaterials: vi.fn(async () => []),
    createMaterial: vi.fn(async (name: string) => mkMaterial('m-new', name))
  };
  return Object.assign(base, overrides);
}

export function renderWithApi(ui: ReactElement, api: DesktopApi) {
  return render(<ApiProvider api={api}>{ui}</ApiProvider>);
}