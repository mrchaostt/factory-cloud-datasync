import { Fragment, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type BannerTone = 'info' | 'danger' | 'warn' | 'success';

export interface BannerAction {
  label: string;
  tone?: 'primary' | 'danger' | 'ghost';
  onClick?: () => void;
}

export interface BannerDetail {
  label: string;
  value: ReactNode;
}

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  message?: ReactNode;
  details?: BannerDetail[];
  actions?: BannerAction[];
  dismissible?: boolean;
  onClose?: () => void;
}

const ICON_BY_TONE: Record<BannerTone, IconName> = {
  info: 'info',
  danger: 'alert',
  warn: 'alert',
  success: 'check'
};

export function Banner({
  tone = 'info',
  title,
  message,
  details,
  actions,
  dismissible,
  onClose
}: BannerProps) {
  return (
    <div className={`banner banner--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="banner__icon">
        <Icon name={ICON_BY_TONE[tone]} />
      </span>
      <div className="banner__body">
        {title ? <div className="banner__title">{title}</div> : null}
        {message ? <div className="banner__msg">{message}</div> : null}
        {details && details.length ? (
          <dl className="banner__details">
            {details.map((item) => (
              <Fragment key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : null}
        {actions && actions.length ? (
          <div className="banner__actions">
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                className={`btn btn--sm ${
                  action.tone === 'primary' ? 'btn--primary' : action.tone === 'danger' ? 'btn--danger' : 'btn--ghost'
                }`}
                onClick={action.onClick}
              >
                {action.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {dismissible ? (
        <button type="button" className="banner__close" aria-label="关闭提示" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      ) : null}
    </div>
  );
}