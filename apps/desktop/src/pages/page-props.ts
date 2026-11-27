export interface PageFetchState {
  loading: boolean;
  error: boolean;
}

export interface PageDataProps {
  /** App 在写入/删除成功后递增，触发当前页重新取数 */
  version: number;
  /** 顶层「刷新」按钮递增 */
  refreshNonce: number;
  onLoaded(at: Date): void;
  onFetchState(state: 'loading' | 'ok' | 'error'): void;
  onRequireLogin(): void;
}