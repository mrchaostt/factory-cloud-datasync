import { Icon } from './Icon';
import { clock } from '../lib/format';

export interface RefreshStampProps {
  at: Date | null;
  refreshing?: boolean;
  error?: boolean;
  onRefresh?(): void;
}

export function RefreshStamp({ at, refreshing, error, onRefresh }: RefreshStampProps) {
  const text = refreshing ? '刷新中…' : error ? '刷新失败' : at ? `最后刷新 ${clock(at)}` : '最后刷新 —';
  return (
    <span
      className={`stamp${refreshing ? ' stamp--busy' : error ? ' stamp--error' : ''}`}
      aria-live="polite"
    >
      <span className="stamp__dot" />
      <span className="stamp__text">{text}</span>
      {onRefresh ? (
        <button type="button" className="stamp__btn" disabled={refreshing} onClick={onRefresh}>
          <Icon name="refresh" size={12} />
          刷新
        </button>
      ) : null}
    </span>
  );
}