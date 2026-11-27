import { createContext, useContext, type ReactNode } from 'react';
import type {
  Direction,
  LoginResult,
  Material,
  Movement,
  MovementInput,
  MovementPatch,
  MovementQuery,
  Paginated,
  StockQuery,
  StockRow,
  StatsToday
} from '@factory-cloud-datasnyc/shared';

/** 页面依赖的取数面：结构上等价 shared ApiClient，测试可注入假实现 */
export interface DesktopApi {
  setToken(token: string | null): void;
  login(username: string, password: string): Promise<LoginResult>;
  statsToday(): Promise<StatsToday>;
  listMovements(query?: MovementQuery): Promise<Paginated<Movement>>;
  createMovement(input: MovementInput): Promise<Movement>;
  updateMovement(id: string, patch: MovementPatch): Promise<Movement>;
  deleteMovement(id: string): Promise<void>;
  listStock(query?: StockQuery): Promise<Paginated<StockRow>>;
  listMaterials(keyword?: string): Promise<Material[]>;
  quickMaterials(direction: Direction): Promise<Material[]>;
  createMaterial(name: string): Promise<Material>;
}

const ApiContext = createContext<DesktopApi | null>(null);

export function ApiProvider({ api, children }: { api: DesktopApi; children: ReactNode }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi(): DesktopApi {
  const api = useContext(ApiContext);
  if (!api) {
    throw new Error('useApi 必须在 ApiProvider 内使用');
  }
  return api;
}