import { formatClock } from './format';

/** 头部常驻刷新条：刷新中优先，其次失败，最后才是最近成功时间 */
export function refreshStampText(at: Date | null, refreshing: boolean, error: boolean): string {
  if (refreshing) {
    return '刷新中…';
  }
  if (error) {
    return '刷新失败';
  }
  return at ? `最后刷新 ${formatClock(at)}` : '最后刷新 —';
}