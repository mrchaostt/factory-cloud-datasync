import { createContext, useContext, type ReactNode } from 'react';
import type {
  ChangePasswordInput,
  CreateMaterialOptions,
  CreateUserInput,
  Direction,
  LoginResult,
  Material,
  Movement,
  MovementBatchInput,
  MovementExcelExport,
  MovementInput,
  MovementPatch,
  MovementQuery,
  Paginated,
  QuickMaterialsConfigResult,
  ResetPasswordInput,
  SaveQuickMaterialsConfigInput,
  StockQuery,
  StockRow,
  StatsToday,
  UpdateUserInput,
  UserAccount,
  Worker,
  WorkerInput,
  WorkerPatch,
  WorkerProductionResult
} from '@factory-cloud-datasnyc/shared';

/** 页面依赖的取数面：结构上等价 shared ApiClient，测试可注入假实现 */
export interface DesktopApi {
  setToken(token: string | null): void;
  login(username: string, password: string): Promise<LoginResult>;
  statsToday(): Promise<StatsToday>;
  listMovements(query?: MovementQuery): Promise<Paginated<Movement>>;
  exportMovementsExcel(occurredOn: string): Promise<MovementExcelExport>;
  createMovement(input: MovementInput): Promise<Movement>;
  createMovementsBatch(input: MovementBatchInput): Promise<Movement[]>;
  updateMovement(id: string, patch: MovementPatch): Promise<Movement>;
  deleteMovement(id: string): Promise<void>;
  listStock(query?: StockQuery): Promise<Paginated<StockRow>>;
  listMaterials(keyword?: string): Promise<Material[]>;
  quickMaterials(direction: Direction): Promise<Material[]>;
  createMaterial(name: string, options?: CreateMaterialOptions): Promise<Material>;
  getQuickMaterialsConfig?(): Promise<QuickMaterialsConfigResult>;
  saveQuickMaterialsConfig?(input: SaveQuickMaterialsConfigInput): Promise<QuickMaterialsConfigResult>;
  listWorkers(query?: { keyword?: string; includeInactive?: boolean }): Promise<Worker[]>;
  createWorker(input: WorkerInput): Promise<Worker>;
  updateWorker(id: string, patch: WorkerPatch): Promise<Worker>;
  deleteWorker(id: string): Promise<void>;
  getWorkerProduction(
    id: string,
    query?: { from?: string; to?: string; direction?: Direction }
  ): Promise<WorkerProductionResult>;
  changePassword(input: ChangePasswordInput): Promise<void>;
  listUsers(): Promise<UserAccount[]>;
  createUser(input: CreateUserInput): Promise<UserAccount>;
  updateUser(id: string, input: UpdateUserInput): Promise<UserAccount>;
  deleteUser(id: string): Promise<void>;
  resetUserPassword(id: string, input: ResetPasswordInput): Promise<void>;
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
