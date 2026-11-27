import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: IconName;
  action?: { label: string; onClick(): void };
}

export function EmptyState({ title, description, icon = 'box', action }: EmptyStateProps) {
  return (
    <div className="empty">
      <div className="empty__icon">
        <Icon name={icon} size={20} />
      </div>
      <div className="empty__title">{title}</div>
      {description ? <div className="empty__desc">{description}</div> : null}
      {action ? (
        <div className="empty__actions">
          <button type="button" className="btn btn--sm" onClick={action.onClick}>
            {action.label}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Loading({ text = '加载中…' }: { text?: string }): ReactNode {
  return (
    <div className="loading">
      <span className="spinner" />
      {text}
    </div>
  );
}