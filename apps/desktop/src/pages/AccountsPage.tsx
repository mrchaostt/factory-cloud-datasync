import { useEffect, useState } from 'react';
import {
  DISPLAY_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  type Role,
  type UserAccount
} from '@factory-cloud-datasnyc/shared';
import { useApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { shortDateTime } from '../lib/format';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import type { PageDataProps } from './page-props';

export interface AccountsPageProps extends PageDataProps {}

interface CreateForm {
  username: string;
  displayName: string;
  password: string;
}

const ROLE_LABEL: Record<Role, string> = { admin: '老板', logger: '录入员' };

export function AccountsPage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin
}: AccountsPageProps) {
  const api = useApi();
  const toast = useToast();

  const [users, setUsers] = useState<UserAccount[] | null>(null);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState<{
    title: string;
    message: string;
    unauthorized: boolean;
  } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateForm>({
    username: '',
    displayName: '',
    password: ''
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [resetTarget, setResetTarget] = useState<UserAccount | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserAccount | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    onFetchState('loading');
    api
      .listUsers()
      .then((list) => {
        if (!active) return;
        setUsers(list);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        const err = asApiError(rawError);
        setLoadError({
          title:
            err.code === 'UNAUTHORIZED'
              ? '登录已过期'
              : err.code === 'NETWORK_ERROR'
                ? '加载失败：网络不可用'
                : '加载失败',
          message: err.message,
          unauthorized: err.code === 'UNAUTHORIZED'
        });
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce, reload, onLoaded, onFetchState]);

  const handleWriteError = (rawError: unknown) => {
    const err = asApiError(rawError);
    if (err.code === 'UNAUTHORIZED') {
      onRequireLogin();
      return;
    }
    toast.show(err.message, 'danger');
  };

  const openCreate = () => {
    setCreateError(null);
    setCreateForm({ username: '', displayName: '', password: '' });
    setCreateOpen(true);
  };

  const closeCreate = () => {
    if (creating) return;
    setCreateOpen(false);
    setCreateError(null);
  };

  const submitCreate = async () => {
    if (creating) return;
    const username = createForm.username.trim();
    const displayName = createForm.displayName.trim();
    setCreateError(null);
    if (!username) {
      setCreateError('请输入用户名。');
      return;
    }
    if (username.length > USERNAME_MAX_LENGTH) {
      setCreateError(`用户名不能超过 ${USERNAME_MAX_LENGTH} 个字符。`);
      return;
    }
    if (!displayName) {
      setCreateError('请输入显示名。');
      return;
    }
    if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      setCreateError(`显示名不能超过 ${DISPLAY_NAME_MAX_LENGTH} 个字符。`);
      return;
    }
    if (createForm.password.length < PASSWORD_MIN_LENGTH) {
      setCreateError(`初始密码至少 ${PASSWORD_MIN_LENGTH} 位。`);
      return;
    }
    setCreating(true);
    try {
      const created = await api.createUser({
        username,
        displayName,
        role: 'logger',
        password: createForm.password
      });
      toast.show(`已新增录入员账号「${created.username}」`, 'success');
      setCreating(false);
      setCreateOpen(false);
      setReload((value) => value + 1);
    } catch (rawError) {
      setCreating(false);
      const err = asApiError(rawError);
      if (err.code === 'UNAUTHORIZED') {
        setCreateOpen(false);
        onRequireLogin();
        return;
      }
      setCreateError(err.message);
    }
  };

  const toggleEnabled = async (user: UserAccount) => {
    if (busyId || user.role === 'admin') return;
    setBusyId(user.id);
    try {
      const updated = await api.updateUser(user.id, { enabled: !user.enabled });
      setUsers((current) =>
        current ? current.map((item) => (item.id === updated.id ? updated : item)) : current
      );
      toast.show(
        `已${updated.enabled ? '启用' : '停用'}账号「${updated.username}」`,
        'success'
      );
    } catch (rawError) {
      handleWriteError(rawError);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteUser(deleteTarget.id);
      toast.show(`已删除录入员账号「${deleteTarget.username}」`, 'success');
      setDeleteTarget(null);
      setReload((value) => value + 1);
    } catch (rawError) {
      handleWriteError(rawError);
    } finally {
      setDeleting(false);
    }
  };

  const openReset = (user: UserAccount) => {
    setResetTarget(user);
    setResetPassword('');
    setResetError(null);
  };

  const closeReset = () => {
    if (resetting) return;
    setResetTarget(null);
    setResetError(null);
  };

  const submitReset = async () => {
    if (!resetTarget || resetting) return;
    setResetError(null);
    if (resetPassword.length < PASSWORD_MIN_LENGTH) {
      setResetError(`新密码至少 ${PASSWORD_MIN_LENGTH} 位。`);
      return;
    }
    setResetting(true);
    try {
      await api.resetUserPassword(resetTarget.id, { newPassword: resetPassword });
      toast.show(`已重置「${resetTarget.username}」的密码`, 'success');
      setResetting(false);
      setResetTarget(null);
      setResetPassword('');
    } catch (rawError) {
      setResetting(false);
      const err = asApiError(rawError);
      if (err.code === 'UNAUTHORIZED') {
        setResetTarget(null);
        onRequireLogin();
        return;
      }
      setResetError(err.message);
    }
  };

  return (
    <>
      <div className="page-actions">
        <span className="page-actions__hint">
          {users ? `共 ${users.length} 个账号` : '正在读取账号…'}
        </span>
        <span className="page-actions__spacer" />
        <button type="button" className="btn btn--primary" onClick={openCreate}>
          <Icon name="plus" size={14} />
          新增账号
        </button>
      </div>

      <div className="card">
        {loadError ? (
          <div style={{ padding: 14 }}>
            <Banner
              tone="danger"
              title={loadError.title}
              message={loadError.message}
              actions={
                loadError.unauthorized
                  ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
                  : [{ label: '重试', onClick: () => setReload((value) => value + 1) }]
              }
            />
          </div>
        ) : !users ? (
          <Loading />
        ) : users.length === 0 ? (
          <EmptyState title="暂无账号" action={{ label: '新增账号', onClick: openCreate }} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>用户名</th>
                  <th>显示名</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th className="num">操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td className="col-name">{user.username}</td>
                    <td>{user.displayName}</td>
                    <td>
                      <span className={`tag tag--${user.role === 'admin' ? 'in' : 'muted'}`}>
                        {ROLE_LABEL[user.role]} {user.role}
                      </span>
                    </td>
                    <td>
                      <span className={`tag tag--${user.enabled ? 'in' : 'muted'}`}>
                        {user.enabled ? '启用' : '停用'}
                      </span>
                    </td>
                    <td className="col-muted">{shortDateTime(user.createdAt)}</td>
                    <td>
                      <div className="table__actions">
                        <button
                          type="button"
                          className="btn btn--sm"
                          aria-label={`重置密码 ${user.username}`}
                          onClick={() => openReset(user)}
                        >
                          重置密码
                        </button>
                        {user.role === 'logger' ? (
                          <>
                            <button
                              type="button"
                              className={`btn btn--sm ${user.enabled ? 'btn--ghost' : ''}`}
                              aria-label={`${user.enabled ? '停用' : '启用'} ${user.username}`}
                              disabled={busyId === user.id}
                              onClick={() => void toggleEnabled(user)}
                            >
                              {user.enabled ? '停用' : '启用'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm btn--ghost"
                              aria-label={`删除 ${user.username}`}
                              disabled={busyId === user.id || deleting}
                              onClick={() => setDeleteTarget(user)}
                            >
                              删除
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={createOpen}
        title="新增录入员账号"
        headIcon="user"
        width="460px"
        formMode
        dismissible={!creating}
        onClose={closeCreate}
        footer={
          <>
            <button type="button" className="btn" disabled={creating} onClick={closeCreate}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={creating}
              onClick={() => void submitCreate()}
            >
              {creating ? '新增中…' : '确认新增'}
            </button>
          </>
        }
      >
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submitCreate();
          }}
        >
          <p className="field__hint">新增录入员账号（老板账号唯一，不可新增）</p>
          {createError ? (
            <div className="form__error">
              <Banner tone="danger" title="保存失败" message={createError} />
            </div>
          ) : null}
          <div className="field">
            <label className="field__label" htmlFor="account-username">
              <span className="req">*</span>用户名
            </label>
            <input
              id="account-username"
              className="input"
              type="text"
              value={createForm.username}
              autoComplete="off"
              aria-label="用户名"
              disabled={creating}
              onChange={(event) =>
                setCreateForm((current) => ({ ...current, username: event.target.value }))
              }
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="account-display-name">
              <span className="req">*</span>显示名
            </label>
            <input
              id="account-display-name"
              className="input"
              type="text"
              value={createForm.displayName}
              autoComplete="off"
              aria-label="显示名"
              disabled={creating}
              onChange={(event) =>
                setCreateForm((current) => ({ ...current, displayName: event.target.value }))
              }
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="account-password">
              <span className="req">*</span>初始密码
            </label>
            <input
              id="account-password"
              className="input"
              type="password"
              value={createForm.password}
              autoComplete="new-password"
              placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
              aria-label="初始密码"
              disabled={creating}
              onChange={(event) =>
                setCreateForm((current) => ({ ...current, password: event.target.value }))
              }
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={resetTarget !== null}
        title={`重置「${resetTarget?.username ?? ''}」的密码`}
        headIcon="lock"
        width="440px"
        formMode
        dismissible={!resetting}
        onClose={closeReset}
        footer={
          <>
            <button type="button" className="btn" disabled={resetting} onClick={closeReset}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={resetting}
              onClick={() => void submitReset()}
            >
              {resetting ? '重置中…' : '确认重置'}
            </button>
          </>
        }
      >
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submitReset();
          }}
        >
          {resetError ? (
            <div className="form__error">
              <Banner tone="danger" title="重置失败" message={resetError} />
            </div>
          ) : null}
          <div className="field">
            <label className="field__label" htmlFor="account-reset-password">
              <span className="req">*</span>新密码
            </label>
            <input
              id="account-reset-password"
              className="input"
              type="password"
              value={resetPassword}
              autoComplete="new-password"
              placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
              aria-label="重置后的新密码"
              disabled={resetting}
              onChange={(event) => setResetPassword(event.target.value)}
            />
            <div className="field__hint">重置后请通过安全渠道告知本人，并要求其登录后自行改密。</div>
          </div>
        </form>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        tone="warn"
        title={`删除录入员「${deleteTarget?.username ?? ''}」？`}
        message="删除后该账号将无法再登录，历史流水记录仍保留其姓名。"
        dismissible={!deleting}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      />
    </>
  );
}
