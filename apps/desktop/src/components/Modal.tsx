import { Fragment, useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export interface ModalDetail {
  label: string;
  value: ReactNode;
}

export interface ModalProps {
  open: boolean;
  title: ReactNode;
  tone?: 'neutral' | 'danger' | 'warn';
  message?: ReactNode;
  details?: ModalDetail[];
  note?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: string;
  formMode?: boolean;
  dismissible?: boolean;
  headIcon?: IconName;
  nested?: boolean;
  onClose?: () => void;
}

// 多层弹窗共享的栈：Esc 只关最上层
const stack: string[] = [];

export function Modal({
  open,
  title,
  tone = 'neutral',
  message,
  details,
  note,
  children,
  footer,
  width,
  formMode,
  dismissible = true,
  headIcon,
  nested,
  onClose
}: ModalProps) {
  const modalId = useId();
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return;
    }
    stack.push(modalId);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || stack[stack.length - 1] !== modalId || !dismissible) {
        return;
      }
      event.stopPropagation();
      onCloseRef.current?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = stack.indexOf(modalId);
      if (index >= 0) {
        stack.splice(index, 1);
      }
    };
  }, [open, dismissible, modalId]);

  if (!open) {
    return null;
  }

  const icon = headIcon ?? (tone === 'danger' || tone === 'warn' ? 'alert' : 'info');

  return createPortal(
    <div className={`overlay${nested ? ' overlay--nested' : ''}`}>
      <div className="overlay__scrim" onClick={() => dismissible && onClose?.()} role="presentation" />
      <div
        className={`modal${tone === 'danger' ? ' modal--danger' : tone === 'warn' ? ' modal--warn' : ''}${
          formMode ? ' modal--form' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={width ? ({ '--modal-width': width } as CSSProperties) : undefined}
      >
        <div className="modal__head">
          <span className="modal__head-icon">
            <Icon name={icon} size={18} />
          </span>
          <div className="modal__title" id={titleId}>
            {title}
          </div>
          {dismissible ? (
            <button type="button" className="modal__close" aria-label="关闭" onClick={onClose}>
              <Icon name="close" size={15} />
            </button>
          ) : null}
        </div>
        <div className="modal__body">
          {message ? <p className="modal__msg">{message}</p> : null}
          {details && details.length ? (
            <dl className="modal__details">
              {details.map((item) => (
                <Fragment key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </Fragment>
              ))}
            </dl>
          ) : null}
          {note ? <p className="modal__note">{note}</p> : null}
          {children}
        </div>
        {footer ? <div className="modal__foot">{footer}</div> : null}
      </div>
    </div>,
    document.body
  );
}