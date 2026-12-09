import { useEffect, useMemo, useState } from 'react';
import {
  ALL_PERMISSIONS,
  DEFAULT_LOGGER_PERMISSIONS,
  DISPLAY_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  canEditDisplayName,
  canManageAccount,
  canResetUserPassword,
  isBossRole,
  normalizePermissions,
  type AssignableRole,
  type Permission,
  type Role,
  type User,
  type UserAccount
} from '@factory-cloud-datasnyc/shared';
import { useApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { shortDateTime } from '../lib/format';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { Pagination } from '../components/Pagination';
import { SearchBar } from '../components/SearchBar';
import { useToast } from '../components/Toast';
import type { PageDataProps } from './page-props';

export interface AccountsPageProps extends PageDataProps {
  /** 当前登录账号：决定可执行的操作与权限判定 */
  currentUser: User;
  /** 当前登录账号被自己修改后回传，外层据此即时刷新侧边栏显示名 / 角色 / 权限 */
  onCurrentUserUpdated?: (updated: UserAccount) => void;
}

interface CreateForm {
  username: string;
  displayName: string;
  password: string;
  role: AssignableRole;
  permissions: Permission[];
}

interface EditForm {
  displayName: string;
  role: AssignableRole;
  permissions: Permission[];
}

const ROLE_LABEL: Record<Role, string> = {
  boss: '老板',
  admin: '管理员',
  logger: '录入员'
};

/** 账号列表每页条数：与原型三段式布局保持一致 */
const ACCOUNT_PAGE_SIZE = 6;

const PERMISSION_LABEL: Record<Permission, string> = {
  'movements:write': '流水写入',
  'workers:manage': '职工管理'
};

const PERMISSION_HINT: Record<Permission, string> = {
  'movements:write': '流水写入：新增 / 编辑 / 删除出入库流水',
  'workers:manage': '职工管理：查看职工产量与维护职工名单'
};

function permissionSummary(account: Pick<UserAccount, 'role' | 'permissions'>): string {
  if (account.role === 'boss') {
    return '全部权限 + 管理管理员';
  }
  if (account.role === 'admin') {
    return '全部业务权限';
  }
  const granted = normalizePermissions(account.permissions);
  return granted.length === 0 ? '仅查看' : granted.map((item) => PERMISSION_LABEL[item]).join(' · ');
}

function togglePermission(current: Permission[], permission: Permission): Permission[] {
  return current.includes(permission)
    ? current.filter((item) => item !== permission)
    : [...current, permission];
}

function initialCreateForm(): CreateForm {
  return {
    username: '',
    displayName: '',
    password: '',
    role: 'logger',
    permissions: [...DEFAULT_LOGGER_PERMISSIONS]
  };
}

export function AccountsPage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin,
  currentUser,
  onCurrentUserUpdated
}: AccountsPageProps) {
  const api = useApi();
  const toast = useToast();
  const isBoss = isBossRole(currentUser.role);

  const [users, setUsers] = useState<UserAccount[] | null>(null);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState<{
    title: string;
    message: string;
    unauthorized: boolean;
  } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateForm>(initialCreateForm);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [editTarget, setEditTarget] = useState<UserAccount | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({
    displayName: '',
    role: 'logger',
    permissions: []
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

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
    setCreateForm(initialCreateForm());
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
    // 管理员只能建录入员；老板可在录入员与管理员之间选择
    const role: AssignableRole = isBoss ? createForm.role : 'logger';
    setCreating(true);
    try {
      const created = await api.createUser({
        username,
        displayName,
        role,
        ...(role === 'logger' ? { permissions: normalizePermissions(createForm.permissions) } : {}),
        password: createForm.password
      });
      toast.show(`已新增${ROLE_LABEL[created.role]}账号「${created.username}」`, 'success');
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

  const openEdit = (account: UserAccount) => {
    setEditTarget(account);
    setEditForm({
      displayName: account.displayName,
      role: account.role === 'logger' ? 'logger' : 'admin',
      permissions: normalizePermissions(account.permissions)
    });
    setEditError(null);
  };

  const closeEdit = () => {
    if (editing) return;
    setEditTarget(null);
    setEditError(null);
  };

  const submitEdit = async () => {
    if (!editTarget || editing) return;
    const displayName = editForm.displayName.trim();
    setEditError(null);
    if (!displayName) {
      setEditError('请输入显示名。');
      return;
    }
    if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      setEditError(`显示名不能超过 ${DISPLAY_NAME_MAX_LENGTH} 个字符。`);
      return;
    }
    const target = editTarget;
    const manageable = canManageAccount(currentUser, target);
    // 管理员不能改角色，其能管理的账号必然是录入员
    const targetRole: AssignableRole =
      isBoss && manageable
        ? editForm.role
        : target.role === 'logger'
          ? 'logger'
          : 'admin';
    const patch = manageable
      ? {
          displayName,
          ...(isBoss ? { role: targetRole } : {}),
          ...(targetRole === 'logger'
            ? { permissions: normalizePermissions(editForm.permissions) }
            : {})
        }
      : { displayName };
    setEditing(true);
    try {
      const updated = await api.updateUser(target.id, patch);
      setEditing(false);
      setEditTarget(null);
      setUsers((current) =>
        current ? current.map((item) => (item.id === updated.id ? updated : item)) : current
      );
      if (updated.id === currentUser.id) {
        // 自己刚改了显示名 / 角色 / 权限：让侧边栏与页面即时一致
        onCurrentUserUpdated?.(updated);
      }
      toast.show(`已保存账号「${updated.username}」`, 'success');
    } catch (rawError) {
      setEditing(false);
      const err = asApiError(rawError);
      if (err.code === 'UNAUTHORIZED') {
        setEditTarget(null);
        onRequireLogin();
        return;
      }
      setEditError(err.message);
    }
  };

  const toggleEnabled = async (account: UserAccount) => {
    if (busyId) return;
    setBusyId(account.id);
    try {
      const updated = await api.updateUser(account.id, { enabled: !account.enabled });
      setUsers((current) =>
        current ? current.map((item) => (item.id === updated.id ? updated : item)) : current
      );
      if (updated.id === currentUser.id) {
        onCurrentUserUpdated?.(updated);
      }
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
    const target = deleteTarget;
    setDeleting(true);
    try {
      await api.deleteUser(target.id);
      toast.show(`已删除${ROLE_LABEL[target.role]}账号「${target.username}」`, 'success');
      setDeleteTarget(null);
      setReload((value) => value + 1);
    } catch (rawError) {
      handleWriteError(rawError);
    } finally {
      setDeleting(false);
    }
  };

  const openReset = (account: UserAccount) => {
    setResetTarget(account);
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
    const target = resetTarget;
    setResetting(true);
    try {
      await api.resetUserPassword(target.id, { newPassword: resetPassword });
      toast.show(`已重置「${target.username}」的密码`, 'success');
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

  const editManageable = editTarget ? canManageAccount(currentUser, editTarget) : false;
  const editRoleEditable = editManageable && isBoss;
  const editTargetRole: AssignableRole = editRoleEditable
    ? editForm.role
    : editTarget?.role === 'admin'
      ? 'admin'
      : 'logger';
  const editPermissionsVisible = editManageable && editTargetRole === 'logger';
  const createRole: AssignableRole = isBoss ? createForm.role : 'logger';

  const filteredUsers = useMemo(() => {
    if (!users) {
      return [];
    }
    const kw = keyword.trim().toLowerCase();
    if (!kw) {
      return users;
    }
    return users.filter(
      (account) =>
        account.username.toLowerCase().includes(kw) ||
        account.displayName.toLowerCase().includes(kw)
    );
  }, [users, keyword]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / ACCOUNT_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  useEffect(() => {
    if (page !== safePage) {
      setPage(safePage);
    }
  }, [page, safePage]);
  const pageUsers = filteredUsers.slice(
    (safePage - 1) * ACCOUNT_PAGE_SIZE,
    safePage * ACCOUNT_PAGE_SIZE
  );
  const keywordFiltered = keyword.trim() !== '';

  return (
    <>
      <div className="page-actions">
        <span className="page-actions__hint">
          {users
            ? `共 ${filteredUsers.length} 个账号 · 每页 ${ACCOUNT_PAGE_SIZE} 个`
            : '正在读取账号…'}
        </span>
        <span className="page-actions__spacer" />
        <button type="button" className="btn btn--primary" onClick={openCreate}>
          <Icon name="plus" size={14} />
          新增账号
        </button>
      </div>

      <div className="card card--split">
        <SearchBar
          fields={['keyword']}
          placeholder="搜索用户名或显示名"
          onSubmit={(values) => {
            setKeyword(values.keyword);
            setPage(1);
          }}
          onReset={() => {
            setKeyword('');
            setPage(1);
          }}
        />

        <div className="card--split__body">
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
          ) : filteredUsers.length === 0 ? (
            <EmptyState
              title={keywordFiltered ? '没有匹配的账号' : '暂无账号'}
              description={keywordFiltered ? '试试更换关键字或点击重置。' : undefined}
              action={
                keywordFiltered ? undefined : { label: '新增账号', onClick: openCreate }
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>显示名</th>
                    <th>角色</th>
                    <th>权限</th>
                    <th>状态</th>
                    <th>创建时间</th>
                    <th className="num">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pageUsers.map((account) => {
                  const isSelf = account.id === currentUser.id;
                  const canEdit = canEditDisplayName(currentUser, account);
                  const canReset = canResetUserPassword(currentUser, account);
                  const canManage = canManageAccount(currentUser, account);
                  const granted = normalizePermissions(account.permissions);
                  return (
                    <tr key={account.id}>
                      <td className="col-name">
                        {account.username}
                        {isSelf ? <span className="tag tag--muted account-self-tag">本人</span> : null}
                      </td>
                      <td>{account.displayName}</td>
                      <td>
                        <span
                          className={`tag tag--${
                            account.role === 'boss'
                              ? 'brand'
                              : account.role === 'admin'
                                ? 'in'
                                : 'muted'
                          }`}
                        >
                          {ROLE_LABEL[account.role]} {account.role}
                        </span>
                      </td>
                      <td>
                        {account.role === 'logger' ? (
                          granted.length === 0 ? (
                            <span className="tag tag--muted">仅查看</span>
                          ) : (
                            <div className="permission-tags">
                              {granted.map((permission) => (
                                <span key={permission} className="tag tag--brand">
                                  {PERMISSION_LABEL[permission]}
                                </span>
                              ))}
                            </div>
                          )
                        ) : (
                          <span className="col-muted">{permissionSummary(account)}</span>
                        )}
                      </td>
                      <td>
                        <span className={`tag tag--${account.enabled ? 'in' : 'muted'}`}>
                          {account.enabled ? '启用' : '停用'}
                        </span>
                      </td>
                      <td className="col-muted">{shortDateTime(account.createdAt)}</td>
                      <td>
                        <div className="table__actions">
                          {canEdit ? (
                            <button
                              type="button"
                              className="btn btn--sm"
                              aria-label={`编辑 ${account.username}`}
                              onClick={() => openEdit(account)}
                            >
                              编辑
                            </button>
                          ) : null}
                          {canReset ? (
                            <button
                              type="button"
                              className="btn btn--sm"
                              aria-label={`重置密码 ${account.username}`}
                              onClick={() => openReset(account)}
                            >
                              重置密码
                            </button>
                          ) : null}
                          {canManage ? (
                            <button
                              type="button"
                              className={`btn btn--sm ${account.enabled ? 'btn--ghost' : ''}`}
                              aria-label={`${account.enabled ? '停用' : '启用'} ${account.username}`}
                              disabled={busyId === account.id}
                              onClick={() => void toggleEnabled(account)}
                            >
                              {account.enabled ? '停用' : '启用'}
                            </button>
                          ) : null}
                          {canManage ? (
                            <button
                              type="button"
                              className="btn btn--sm btn--ghost"
                              aria-label={`删除 ${account.username}`}
                              disabled={busyId === account.id || deleting}
                              onClick={() => setDeleteTarget(account)}
                            >
                              删除
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </div>

        {users && filteredUsers.length > 0 && !loadError ? (
          <div className="card--split__pager">
            <Pagination
              page={safePage}
              pageSize={ACCOUNT_PAGE_SIZE}
              total={filteredUsers.length}
              onChange={setPage}
            />
          </div>
        ) : null}
      </div>

      <Modal
        open={createOpen}
        title={isBoss ? '新增账号' : '新增录入员账号'}
        headIcon="user"
        width="480px"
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
          <p className="field__hint">
            {isBoss
              ? '可新增录入员或管理员账号；老板账号唯一，不可新增。'
              : '当前为管理员账号，可新增录入员账号。'}
          </p>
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
          {isBoss ? (
            <div className="field">
              <label className="field__label" htmlFor="account-role">
                角色
              </label>
              <select
                id="account-role"
                className="select"
                value={createForm.role}
                aria-label="账号角色"
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    role: event.target.value === 'admin' ? 'admin' : 'logger'
                  }))
                }
              >
                <option value="logger">录入员 logger</option>
                <option value="admin">管理员 admin</option>
              </select>
            </div>
          ) : (
            <p className="field__hint">角色：录入员 logger（管理员仅可新增录入员账号）</p>
          )}
          {createRole === 'logger' ? (
            <div className="field">
              <span className="field__label">权限</span>
              {ALL_PERMISSIONS.map((permission) => (
                <label key={permission} className="check-inline">
                  <input
                    type="checkbox"
                    checked={createForm.permissions.includes(permission)}
                    aria-label={PERMISSION_LABEL[permission]}
                    disabled={creating}
                    onChange={() =>
                      setCreateForm((current) => ({
                        ...current,
                        permissions: togglePermission(current.permissions, permission)
                      }))
                    }
                  />
                  {PERMISSION_HINT[permission]}
                </label>
              ))}
              <div className="field__hint">
                录入员默认拥有「流水写入」，可按需追加「职工管理」。
              </div>
            </div>
          ) : (
            <p className="field__hint">管理员默认拥有全部业务权限及录入员管理权限。</p>
          )}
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
        open={editTarget !== null}
        title={`编辑账号「${editTarget?.username ?? ''}」`}
        headIcon="user"
        width="480px"
        formMode
        dismissible={!editing}
        onClose={closeEdit}
        footer={
          <>
            <button type="button" className="btn" disabled={editing} onClick={closeEdit}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={editing}
              onClick={() => void submitEdit()}
            >
              {editing ? '保存中…' : '保存修改'}
            </button>
          </>
        }
      >
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submitEdit();
          }}
        >
          {editError ? (
            <div className="form__error">
              <Banner tone="danger" title="保存失败" message={editError} />
            </div>
          ) : null}
          <div className="field">
            <label className="field__label" htmlFor="account-edit-display-name">
              <span className="req">*</span>显示名
            </label>
            <input
              id="account-edit-display-name"
              className="input"
              type="text"
              value={editForm.displayName}
              autoComplete="off"
              aria-label="编辑显示名"
              disabled={editing}
              onChange={(event) =>
                setEditForm((current) => ({ ...current, displayName: event.target.value }))
              }
            />
          </div>
          {editRoleEditable ? (
            <div className="field">
              <label className="field__label" htmlFor="account-edit-role">
                角色
              </label>
              <select
                id="account-edit-role"
                className="select"
                value={editForm.role}
                aria-label="编辑账号角色"
                disabled={editing}
                onChange={(event) => {
                  const nextRole: AssignableRole =
                    event.target.value === 'admin' ? 'admin' : 'logger';
                  setEditForm((current) => {
                    if (current.role === nextRole) {
                      return current;
                    }
                    if (nextRole === 'admin') {
                      // 提升为管理员：管理员恒有全部业务权限，清空细粒度权限即可
                      return { ...current, role: nextRole, permissions: [] };
                    }
                    // 降级为录入员：目标账号原本若就是录入员，保留其原有权限；
                    // 否则（原本是管理员）按迁移口径补默认「流水写入」，避免降级后变成只读账号
                    const wasLogger = editTarget?.role === 'logger';
                    return {
                      ...current,
                      role: nextRole,
                      permissions: wasLogger
                        ? normalizePermissions(editTarget?.permissions)
                        : [...DEFAULT_LOGGER_PERMISSIONS]
                    };
                  });
                }}
              >
                <option value="logger">录入员 logger</option>
                <option value="admin">管理员 admin</option>
              </select>
            </div>
          ) : null}
          {editPermissionsVisible ? (
            <div className="field">
              <span className="field__label">权限</span>
              {ALL_PERMISSIONS.map((permission) => (
                <label key={permission} className="check-inline">
                  <input
                    type="checkbox"
                    checked={editForm.permissions.includes(permission)}
                    aria-label={`编辑权限 ${PERMISSION_LABEL[permission]}`}
                    disabled={editing}
                    onChange={() =>
                      setEditForm((current) => ({
                        ...current,
                        permissions: togglePermission(current.permissions, permission)
                      }))
                    }
                  />
                  {PERMISSION_HINT[permission]}
                </label>
              ))}
            </div>
          ) : null}
          {editManageable && editTargetRole === 'admin' ? (
            <p className="field__hint">管理员默认拥有全部业务权限及录入员管理权限。</p>
          ) : null}
          {!editManageable ? (
            <p className="field__hint">仅可修改自己的显示名；角色与权限需由老板或管理员调整。</p>
          ) : null}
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
        title={`删除${deleteTarget ? ROLE_LABEL[deleteTarget.role] : ''}「${deleteTarget?.username ?? ''}」？`}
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
