export type {
  Direction,
  HealthStatus,
  LoginResult,
  Material,
  MaterialListResult,
  Movement,
  MovementInput,
  MovementPatch,
  MovementQuery,
  Paginated,
  QuickMaterialsResult,
  Role,
  StatsBucket,
  StatsToday,
  StockQuery,
  StockRow,
  User,
} from './dto.js';
export type {
  ApiErrorCode,
  ApiErrorOptions,
  ClientErrorCode,
  ServerErrorCode,
} from './errors.js';
export { ApiError, CLIENT_ERROR_CODES, ERROR_CODES, isApiError } from './errors.js';
export type { PageParams, ValidationIssue } from './validation.js';
export {
  DECIMAL_PATTERN,
  DEFAULT_PAGE_SIZE,
  MATERIAL_NAME_MAX_LENGTH,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  OCCURRED_ON_PATTERN,
  UUID_PATTERN,
  isDecimal,
  isDirection,
  isOccurredOn,
  isPositiveDecimal,
  isUuid,
  normalizeMaterialName,
  normalizePageParams,
  validateMaterialName,
  validateMovementInput,
  validateMovementPatch,
} from './validation.js';
export type { ApiClientOptions, ApiRequestInitLike, ApiResponseLike, FetchLike } from './api-client.js';
export { ApiClient, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS } from './api-client.js';