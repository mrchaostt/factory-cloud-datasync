import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ApiError, Role, User, UserAccount } from '@factory-cloud-datasnyc/shared';
import {
  DISPLAY_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  validatePassword,
} from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { LoadingBlock } from '../components/LoadingBlock';
import { ModalSheet } from '../components/ModalSheet';
import { ScreenHeader } from '../components/ScreenHeader';
import { describeError, toApiError } from '../lib/apiError';
import { colors, radius } from '../theme';

const ROLE_LABELS: Record<Role, string> = {
  logger: '录入员 logger',
  admin: '老板 admin',
};

export interface ManageScreenProps {
  currentUser: User;
  onSessionExpired: () => void;
  /** 清空本地会话并回到登录页；notice 为登录页顶部提示 */
  onSignedOut: (notice: string | null) => void;
}

export function ManageScreen({ currentUser, onSessionExpired, onSignedOut }: ManageScreenProps) {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersRefreshing, setUsersRefreshing] = useState(false);
  const [usersError, setUsersError] = useState<ApiError | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const usersTicketRef = useRef(0);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [resetTarget, setResetTarget] = useState<UserAccount | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<UserAccount | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadUsers = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    const ticket = ++usersTicketRef.current;
    if (mode === 'refresh') {
      setUsersRefreshing(true);
    } else {
      setUsersLoading(true);
    }
    try {
      const items = await apiClient.listUsers();
      if (ticket !== usersTicketRef.current) {
        return;
      }
      setUsers(items);
      setUsersError(null);
      setLastUpdatedAt(new Date());
    } catch (caught) {
      if (ticket !== usersTicketRef.current) {
        return;
      }
      setUsersError(toApiError(caught));
    } finally {
      if (ticket === usersTicketRef.current) {
        setUsersLoading(false);
        setUsersRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadUsers('initial');
    return () => {
      usersTicketRef.current += 1;
    };
  }, [loadUsers]);

  const usersNotice = usersError ? describeError(usersError) : null;
  const usersActions: BannerAction[] = [];
  if (usersNotice?.action === 'relogin') {
    usersActions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (usersNotice?.action === 'retry') {
    usersActions.push({ label: '重试', primary: true, onPress: () => void loadUsers('initial') });
  }

  const submitChangePassword = async () => {
    if (changingPassword) {
      return;
    }
    setPasswordError(null);
    setActionError(null);
    setSuccessNotice(null);
    if (currentPassword.length === 0) {
      setPasswordError('请输入原密码。');
      return;
    }
    const issue = validatePassword(newPassword);
    if (issue) {
      setPasswordError(issue);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致。');
      return;
    }
    setChangingPassword(true);
    try {
      await apiClient.changePassword({ currentPassword, newPassword });
      onSignedOut('密码已修改，请重新登录。');
    } catch (caught) {
      setPasswordError(toApiError(caught).message);
    } finally {
      setChangingPassword(false);
    }
  };

  const openCreate = () => {
    setCreateUsername('');
    setCreateDisplayName('');
    setCreatePassword('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    if (creating) {
      return;
    }
    const username = createUsername.trim();
    const displayName = createDisplayName.trim();
    setCreateError(null);
    if (username.length === 0) {
      setCreateError('请输入用户名。');
      return;
    }
    if (username.length > USERNAME_MAX_LENGTH) {
      setCreateError(`用户名不能超过 ${USERNAME_MAX_LENGTH} 个字符。`);
      return;
    }
    if (displayName.length === 0) {
      setCreateError('请输入显示名。');
      return;
    }
    if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      setCreateError(`显示名不能超过 ${DISPLAY_NAME_MAX_LENGTH} 个字符。`);
      return;
    }
    const issue = validatePassword(createPassword);
    if (issue) {
      setCreateError(issue);
      return;
    }
    setCreating(true);
    setActionError(null);
    setSuccessNotice(null);
    try {
      await apiClient.createUser({
        username,
        displayName,
        role: 'logger',
        password: createPassword,
      });
      setCreateOpen(false);
      setSuccessNotice(`账号 ${username} 已创建。`);
      await loadUsers('refresh');
    } catch (caught) {
      setCreateError(toApiError(caught).message);
    } finally {
      setCreating(false);
    }
  };

  const updateAccount = async (account: UserAccount, patch: { enabled: boolean }) => {
    setActionError(null);
    setSuccessNotice(null);
    try {
      await apiClient.updateUser(account.id, patch);
      await loadUsers('refresh');
    } catch (caught) {
      setActionError(toApiError(caught).message);
    }
  };

  const confirmDelete = async () => {
    if (deleting || !deleteTarget) {
      return;
    }
    const target = deleteTarget;
    setDeleting(true);
    setActionError(null);
    setSuccessNotice(null);
    try {
      await apiClient.deleteUser(target.id);
      setDeleteTarget(null);
      setSuccessNotice(`账号 ${target.username} 已删除。`);
      await loadUsers('refresh');
    } catch (caught) {
      setDeleteTarget(null);
      setActionError(toApiError(caught).message);
    } finally {
      setDeleting(false);
    }
  };

  const openReset = (account: UserAccount) => {
    setResetTarget(account);
    setResetPassword('');
    setResetError(null);
  };

  const submitReset = async () => {
    if (resetting || !resetTarget) {
      return;
    }
    const issue = validatePassword(resetPassword);
    if (issue) {
      setResetError(issue);
      return;
    }
    const target = resetTarget;
    const isSelf = target.id === currentUser.id;
    setResetting(true);
    setResetError(null);
    setActionError(null);
    setSuccessNotice(null);
    try {
      await apiClient.resetUserPassword(target.id, { newPassword: resetPassword });
      setResetTarget(null);
      if (isSelf) {
        onSignedOut('密码已重置，请重新登录。');
        return;
      }
      setSuccessNotice('密码已重置，对方需重新登录。');
      await loadUsers('refresh');
    } catch (caught) {
      setResetError(toApiError(caught).message);
    } finally {
      setResetting(false);
    }
  };

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="管理"
        subtitle="当前账号 · 密码 · 用户角色"
        badge="老板"
        lastUpdatedAt={lastUpdatedAt}
        refreshing={usersLoading || usersRefreshing}
        error={usersError !== null}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={usersRefreshing}
            onRefresh={() => void loadUsers('refresh')}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
      >
        {usersNotice ? (
          <Banner
            tone="danger"
            title={usersNotice.title}
            message={usersNotice.message}
            actions={usersActions}
          />
        ) : null}
        {actionError ? <Banner tone="danger" title="操作失败" message={actionError} /> : null}
        {successNotice ? <Banner tone="success" title="操作成功" message={successNotice} /> : null}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>当前账号</Text>
          <View style={styles.currentRow}>
            <View style={styles.currentIdentity}>
              <Feather name="user" size={15} color={colors.brand} />
              <View>
                <Text style={styles.currentName}>{currentUser.displayName}</Text>
                <Text style={styles.currentRole}>{ROLE_LABELS[currentUser.role]}</Text>
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              testID="manage-logout"
              onPress={() => onSignedOut(null)}
              style={styles.logoutButton}
            >
              <Feather name="log-out" size={13} color={colors.ink2} />
              <Text style={styles.logoutText}>退出登录</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>修改我的密码</Text>
          <Text style={styles.sectionHint}>修改成功后需要重新登录，手机端不保留旧密码。</Text>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>原密码</Text>
            <TextInput
              value={currentPassword}
              onChangeText={setCurrentPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="原密码"
              placeholder="请输入原密码"
              placeholderTextColor={colors.ink4}
              style={styles.input}
              editable={!changingPassword}
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>新密码（至少 {PASSWORD_MIN_LENGTH} 位）</Text>
            <TextInput
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="新密码"
              placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
              placeholderTextColor={colors.ink4}
              style={styles.input}
              editable={!changingPassword}
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>确认新密码</Text>
            <TextInput
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="确认新密码"
              placeholder="再次输入新密码"
              placeholderTextColor={colors.ink4}
              style={styles.input}
              editable={!changingPassword}
            />
          </View>
          {passwordError ? <Text style={styles.formError}>{passwordError}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={changingPassword}
            testID="manage-change-password"
            onPress={() => void submitChangePassword()}
            style={[styles.primaryButton, changingPassword ? styles.disabled : null]}
          >
            <Text style={styles.primaryButtonText}>
              {changingPassword ? '保存中…' : '保存新密码'}
            </Text>
          </Pressable>
        </View>

        <View style={styles.listHead}>
          <Text style={styles.listTitle}>账号与角色</Text>
          <Pressable
            accessibilityRole="button"
            testID="manage-add-user"
            onPress={openCreate}
            style={styles.addButton}
          >
            <Feather name="plus" size={14} color={colors.surface} />
            <Text style={styles.addText}>新增账号</Text>
          </Pressable>
        </View>

        {usersLoading ? (
          <LoadingBlock />
        ) : users.length === 0 ? (
          <EmptyState
            title={usersError ? '账号列表加载失败' : '暂无账号'}
            description={usersError ? '请点击上方「重试」或下拉刷新。' : '点击「新增账号」创建第一位用户。'}
          />
        ) : (
          users.map((item) => {
            const isSelf = item.id === currentUser.id;
            return (
              <View key={item.id} style={styles.userCard} testID={`user-account-${item.username}`}>
                <View style={styles.userTop}>
                  <View style={styles.userIdentity}>
                    <Text style={styles.userName} numberOfLines={1}>
                      {item.displayName || item.username}
                    </Text>
                    <Text style={styles.userUsername} numberOfLines={1}>
                      {item.username}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.roleTag,
                      { backgroundColor: item.role === 'admin' ? colors.brandTint : colors.surface2 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.roleText,
                        { color: item.role === 'admin' ? colors.brand : colors.ink3 },
                      ]}
                    >
                      {ROLE_LABELS[item.role]}
                    </Text>
                  </View>
                </View>
                <View style={styles.userMeta}>
                  <View
                    style={[
                      styles.enabledTag,
                      { backgroundColor: item.enabled ? colors.inTint : colors.dangerTint },
                    ]}
                  >
                    <Text style={[styles.enabledText, { color: item.enabled ? colors.in : colors.danger }]}>
                      {item.enabled ? '启用' : '已停用'}
                    </Text>
                  </View>
                  {isSelf ? <Text style={styles.selfTag}>当前登录账号</Text> : null}
                </View>
                <View style={styles.userActions}>
                  <Pressable
                    accessibilityRole="button"
                    testID={`reset-password-${item.username}`}
                    onPress={() => openReset(item)}
                    style={styles.actionButton}
                  >
                    <Text style={styles.actionText}>重置密码</Text>
                  </Pressable>
                  {item.role === 'logger' ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        testID={`toggle-enabled-${item.username}`}
                        onPress={() => void updateAccount(item, { enabled: !item.enabled })}
                        style={styles.actionButton}
                      >
                        <Text style={styles.actionText}>{item.enabled ? '停用' : '启用'}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        testID={`delete-user-${item.username}`}
                        onPress={() => {
                          setActionError(null);
                          setDeleteTarget(item);
                        }}
                        style={[styles.actionButton, styles.actionDanger]}
                      >
                        <Text style={[styles.actionText, styles.actionDangerText]}>删除账号</Text>
                      </Pressable>
                    </>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      <ModalSheet
        visible={createOpen}
        title="新增录入员账号"
        testID="manage-create-modal"
        onClose={() => {
          if (!creating) {
            setCreateOpen(false);
          }
        }}
      >
        <Text style={styles.sectionHint}>仅可新增录入员账号，老板账号唯一。</Text>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>用户名</Text>
          <TextInput
            value={createUsername}
            onChangeText={setCreateUsername}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="用户名"
            placeholder="登录用户名"
            placeholderTextColor={colors.ink4}
            style={styles.input}
            editable={!creating}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>显示名</Text>
          <TextInput
            value={createDisplayName}
            onChangeText={setCreateDisplayName}
            accessibilityLabel="显示名"
            placeholder="界面展示的姓名"
            placeholderTextColor={colors.ink4}
            style={styles.input}
            editable={!creating}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>初始密码（至少 {PASSWORD_MIN_LENGTH} 位）</Text>
          <TextInput
            value={createPassword}
            onChangeText={setCreatePassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="初始密码"
            placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
            placeholderTextColor={colors.ink4}
            style={styles.input}
            editable={!creating}
          />
        </View>
        {createError ? <Text style={styles.formError}>{createError}</Text> : null}
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={creating}
            onPress={() => setCreateOpen(false)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={creating}
            onPress={() => void submitCreate()}
            style={[styles.modalButton, styles.modalButtonPrimary, creating ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{creating ? '创建中…' : '创建账号'}</Text>
          </Pressable>
        </View>
      </ModalSheet>

      <ModalSheet
        visible={resetTarget !== null}
        title="重置密码"
        testID="manage-reset-modal"
        onClose={() => {
          if (!resetting) {
            setResetTarget(null);
          }
        }}
      >
        <Text style={styles.sectionHint}>
          为 {resetTarget ? `${resetTarget.displayName}（${resetTarget.username}）` : ''} 设置新密码；
          重置后对方需重新登录。
        </Text>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>重置后的新密码（至少 {PASSWORD_MIN_LENGTH} 位）</Text>
          <TextInput
            value={resetPassword}
            onChangeText={setResetPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="重置后的新密码"
            placeholder={`至少 ${PASSWORD_MIN_LENGTH} 位`}
            placeholderTextColor={colors.ink4}
            style={styles.input}
            editable={!resetting}
          />
        </View>
        {resetError ? <Text style={styles.formError}>{resetError}</Text> : null}
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={resetting}
            onPress={() => setResetTarget(null)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={resetting}
            onPress={() => void submitReset()}
            style={[styles.modalButton, styles.modalButtonPrimary, resetting ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{resetting ? '重置中…' : '确认重置'}</Text>
          </Pressable>
        </View>
      </ModalSheet>

      <ModalSheet
        visible={deleteTarget !== null}
        title="删除账号"
        testID="manage-delete-modal"
        onClose={() => {
          if (!deleting) {
            setDeleteTarget(null);
          }
        }}
      >
        <Text style={styles.sectionHint}>
          确认删除录入员账号{' '}
          {deleteTarget ? `${deleteTarget.displayName}（${deleteTarget.username}）` : ''} 吗？删除后该账号无法再登录，历史流水记录仍保留。
        </Text>
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={deleting}
            onPress={() => setDeleteTarget(null)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            testID="manage-confirm-delete"
            disabled={deleting}
            onPress={() => void confirmDelete()}
            style={[styles.modalButton, styles.modalButtonDanger, deleting ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{deleting ? '删除中…' : '确认删除'}</Text>
          </Pressable>
        </View>
      </ModalSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scroll: {
    flex: 1,
  },
  content: {
    gap: 11,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 26,
  },
  card: {
    gap: 9,
    paddingVertical: 12,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  sectionTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  sectionHint: {
    fontSize: 11.5,
    lineHeight: 18,
    color: colors.ink3,
  },
  currentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  currentIdentity: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  currentName: {
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.ink,
  },
  currentRole: {
    marginTop: 1,
    fontSize: 11.5,
    color: colors.ink3,
  },
  logoutButton: {
    height: 32,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
  },
  logoutText: {
    fontSize: 12,
    color: colors.ink2,
  },
  field: {
    gap: 5,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  input: {
    height: 40,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13.5,
    textAlignVertical: 'center',
  },
  formError: {
    fontSize: 12,
    color: colors.danger,
  },
  primaryButton: {
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.surface,
  },
  disabled: {
    opacity: 0.55,
  },
  listHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 3,
  },
  listTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  addButton: {
    marginLeft: 'auto',
    height: 32,
    paddingHorizontal: 11,
    borderRadius: radius.sm,
    backgroundColor: colors.brand,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.surface,
  },
  userCard: {
    gap: 7,
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  userTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  userIdentity: {
    flex: 1,
    gap: 1,
  },
  userName: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.ink,
  },
  userUsername: {
    fontSize: 11.5,
    color: colors.ink3,
  },
  roleTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  roleText: {
    fontSize: 11,
    fontWeight: '600',
  },
  userMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  enabledTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  enabledText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  selfTag: {
    fontSize: 10.5,
    color: colors.ink4,
  },
  userActions: {
    flexDirection: 'row',
    gap: 7,
    marginTop: 1,
  },
  actionButton: {
    flex: 1,
    height: 31,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink,
  },
  actionDanger: {
    borderColor: colors.dangerTint,
    backgroundColor: colors.dangerTint,
  },
  actionDangerText: {
    color: colors.danger,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 2,
  },
  modalButton: {
    height: 34,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalButtonPrimary: {
    borderColor: colors.brand,
    backgroundColor: colors.brand,
  },
  modalButtonDanger: {
    borderColor: colors.danger,
    backgroundColor: colors.danger,
  },
  modalButtonText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.ink,
  },
  modalButtonPrimaryText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.surface,
  },
});
