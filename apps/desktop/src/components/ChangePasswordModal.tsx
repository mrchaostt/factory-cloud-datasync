import { useEffect, useRef, useState } from 'react';
import {
  PASSWORD_MIN_LENGTH,
  type ApiError
} from '@factory-cloud-datasnyc/shared';
import type { DesktopApi } from '../lib/api-context';
import { WRITE_ERROR_TITLES, asApiError } from '../lib/errors';
import { Banner } from './Banner';
import { Modal } from './Modal';
import { useToast } from './Toast';

export interface ChangePasswordModalProps {
  open: boolean;
  api: DesktopApi;
  onClose(): void;
  /** 改密成功：调用方负责清除本地会话并回到登录页 */
  onChanged(): void;
}

export function ChangePasswordModal({ open, api, onClose, onChanged }: ChangePasswordModalProps) {
  const toast = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const currentRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSubmitting(false);
      setError(null);
      return;
    }
    window.setTimeout(() => currentRef.current?.focus(), 0);
  }, [open]);

  const submit = async () => {
    if (submitting) {
      return;
    }
    setError(null);
    if (!currentPassword) {
      setError({ title: '请检查填写内容', message: '请输入原密码。' });
      currentRef.current?.focus();
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError({ title: '请检查填写内容', message: `新密码至少 ${PASSWORD_MIN_LENGTH} 位。` });
      return;
    }
    if (newPassword !== confirmPassword) {
      setError({ title: '请检查填写内容', message: '两次输入的新密码不一致。' });
      return;
    }
    setSubmitting(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setSubmitting(false);
      toast.show('密码已修改，请重新登录', 'success');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onChanged();
    } catch (rawError) {
      const err = asApiError(rawError);
      setSubmitting(false);
      setError({
        title: WRITE_ERROR_TITLES[err.code] ?? '修改密码失败',
        message: errorMessage(err)
      });
    }
  };

  return (
    <Modal
      open={open}
      title="修改密码"
      headIcon="lock"
      width="460px"
      formMode
      dismissible={!submitting}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={submitting}
            onClick={() => void submit()}
          >
            {submitting ? '修改中…' : '确认修改'}
          </button>
        </>
      }
    >
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="form__error">
          {error ? (
            <Banner
              tone="danger"
              title={error.title}
              message={error.message}
              dismissible
              onClose={() => setError(null)}
            />
          ) : null}
        </div>
        <div className="field">
          <label className="field__label" htmlFor="password-current">
            <span className="req">*</span>原密码
          </label>
          <input
            id="password-current"
            ref={currentRef}
            className="input"
            type="password"
            value={currentPassword}
            autoComplete="current-password"
            aria-label="原密码"
            disabled={submitting}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="password-new">
            <span className="req">*</span>新密码
          </label>
          <input
            id="password-new"
            className="input"
            type="password"
            value={newPassword}
            autoComplete="new-password"
            aria-label="新密码"
            placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
            disabled={submitting}
            onChange={(event) => setNewPassword(event.target.value)}
          />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="password-confirm">
            <span className="req">*</span>确认新密码
          </label>
          <input
            id="password-confirm"
            className="input"
            type="password"
            value={confirmPassword}
            autoComplete="new-password"
            aria-label="确认新密码"
            disabled={submitting}
            onChange={(event) => setConfirmPassword(event.target.value)}
          />
        </div>
        <p className="field__hint">修改成功后本地登录状态会被清除，需要用新密码重新登录。</p>
      </form>
    </Modal>
  );
}

function errorMessage(err: ApiError): string {
  if (err.code === 'UNAUTHORIZED') {
    return '原密码不正确，或登录状态已失效；请确认后重试。';
  }
  return err.message;
}
