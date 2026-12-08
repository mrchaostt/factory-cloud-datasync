import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { LoginResult, User, UserAccount } from '@factory-cloud-datasnyc/shared';
import { isApiError } from '@factory-cloud-datasnyc/shared';
import { apiClient, setApiToken } from './src/api/client';
import {
  clearStoredSession,
  loadStoredSession,
  saveStoredSession,
} from './src/auth/tokenStore';
import { TabBar } from './src/components/TabBar';
import { useAppActiveRefresh } from './src/hooks/useAppActiveRefresh';
import { isAdminRole, MOBILE_ROLE_DENIED_MESSAGE } from './src/lib/roleAccess';
import type { StoredSession } from './src/lib/session';
import { HomeScreen } from './src/screens/HomeScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { ManageScreen } from './src/screens/ManageScreen';
import { MovementsScreen } from './src/screens/MovementsScreen';
import { StockScreen } from './src/screens/StockScreen';
import { WorkersScreen } from './src/screens/WorkersScreen';
import type { PageKey } from './src/types';
import { colors } from './src/theme';

const SESSION_EXPIRED_MESSAGE = '登录已过期，请重新登录。';

export default function App() {
  const [booted, setBooted] = useState(false);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [storagePersistent, setStoragePersistent] = useState(true);
  const [page, setPage] = useState<PageKey>('home');
  const [notice, setNotice] = useState<string | null>(null);
  const pendingPageRef = useRef<PageKey>('home');
  const pageRef = useRef<PageKey>('home');
  pageRef.current = page;
  /** 会话代次：登录/登出/清空会话时自增，让在途的 /auth/me 结果整单作废 */
  const sessionEpochRef = useRef(0);
  /**
   * 资料代次：登录/恢复/登出以及本人资料更新时自增。
   * 用于拦截「同一会话内」在途 /auth/me 用旧资料覆盖刚改好的显示名；
   * 与 sessionEpochRef 互补——会话代次负责换号/登出，资料代次负责同会话内资料竞争。
   */
  const profileSeqRef = useRef(0);
  const sessionRef = useRef<StoredSession | null>(null);
  sessionRef.current = session;

  /** 清空本地会话并回到登录页；notice 为登录页顶部提示 */
  const endSessionWithNotice = useCallback((message: string) => {
    sessionEpochRef.current += 1;
    profileSeqRef.current += 1;
    pendingPageRef.current = pageRef.current;
    setApiToken(null);
    setSession(null);
    setNotice(message);
    void clearStoredSession();
  }, []);

  /**
   * 持久化会话；若写入期间会话代次已变化（登出/换号），以「当前真身」为准重写磁盘：
   * 已登出则清空，已换号则写回新账号，保证迟到写入既不会复活旧会话，也不会误删新会话。
   */
  const persistSession = useCallback(async (nextSession: StoredSession, epoch: number) => {
    await saveStoredSession(nextSession);
    if (sessionEpochRef.current === epoch) {
      return;
    }
    const current = sessionRef.current;
    if (!current) {
      await clearStoredSession();
    } else if (current.token !== nextSession.token) {
      await saveStoredSession(current);
    }
  }, []);

  /**
   * 用服务端 /auth/me 刷新当前身份（角色/显示名/权限）。
   *
   * - 在途请求返回时若会话代次已变化（登出/换号），丢弃结果；
   * - 角色被收回（admin → logger）或 token 失效时清空会话回到登录页；
   * - 网络错误/超时保留缓存会话，保证临时离线时 App 仍可用。
   */
  const refreshCurrentUser = useCallback(
    async (token: string, epoch: number) => {
      // 请求发出前的资料代次：期间若本人资料被更新，则本次结果视为过期
      const reqSeq = profileSeqRef.current;
      let freshUser: User;
      try {
        freshUser = await apiClient.me();
      } catch (caught) {
        if (sessionEpochRef.current !== epoch) {
          return;
        }
        if (isApiError(caught) && caught.code === 'UNAUTHORIZED') {
          endSessionWithNotice(SESSION_EXPIRED_MESSAGE);
        } else if (isApiError(caught) && caught.code === 'FORBIDDEN') {
          endSessionWithNotice(caught.message.length > 0 ? caught.message : MOBILE_ROLE_DENIED_MESSAGE);
        }
        // 其余错误（网络不可用/超时/服务端异常）保留缓存会话
        return;
      }
      if (sessionEpochRef.current !== epoch) {
        return;
      }
      // 角色被收回/token 失效优先于本地资料编辑，仍按原逻辑清空会话
      if (!isAdminRole(freshUser.role)) {
        endSessionWithNotice(MOBILE_ROLE_DENIED_MESSAGE);
        return;
      }
      // 同一会话内本人资料已更新：丢弃这次过期资料，避免旧显示名覆盖新值
      if (profileSeqRef.current !== reqSeq) {
        return;
      }
      const nextSession: StoredSession = { token, user: freshUser };
      setSession(nextSession);
      await persistSession(nextSession, epoch);
    },
    [endSessionWithNotice, persistSession],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await loadStoredSession();
      if (cancelled) {
        return;
      }
      setStoragePersistent(result.persistent);
      if (result.session && !isAdminRole(result.session.user.role)) {
        // 旧版本或人为篡改的缓存可能残留 logger 会话，启动时必须清掉
        await clearStoredSession();
        if (cancelled) {
          return;
        }
        setNotice(MOBILE_ROLE_DENIED_MESSAGE);
      } else if (result.session) {
        // 恢复会话视为一次新的资料代次，让本次校验的 /auth/me 有明确基准
        profileSeqRef.current += 1;
        setApiToken(result.session.token);
        setSession(result.session);
        // 先让界面用缓存身份可用，再向服务端核对最新角色/显示名
        void refreshCurrentUser(result.session.token, sessionEpochRef.current);
      }
      setBooted(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshCurrentUser]);

  const handleForeground = useCallback(() => {
    const current = sessionRef.current;
    if (!current) {
      return;
    }
    void refreshCurrentUser(current.token, sessionEpochRef.current);
  }, [refreshCurrentUser]);

  useAppActiveRefresh(handleForeground);

  const handleLoggedIn = useCallback((result: LoginResult, persistent: boolean) => {
    sessionEpochRef.current += 1;
    profileSeqRef.current += 1;
    setApiToken(result.token);
    setSession({ token: result.token, user: result.user });
    setStoragePersistent(persistent);
    setPage(pendingPageRef.current);
    pendingPageRef.current = 'home';
    setNotice(null);
  }, []);

  const handleSessionExpired = useCallback(() => {
    endSessionWithNotice(SESSION_EXPIRED_MESSAGE);
  }, [endSessionWithNotice]);

  /** 管理页改了自己账号后同步内存会话，并持久化，避免重启后显示名回退 */
  const handleCurrentUserUpdated = useCallback(
    (updated: UserAccount) => {
      const epoch = sessionEpochRef.current;
      const current = sessionRef.current;
      if (!current || current.user.id !== updated.id) {
        return;
      }
      // 本人资料已更新：让所有在途 /auth/me 结果作废，旧资料不得回写
      profileSeqRef.current += 1;
      const nextSession: StoredSession = {
        token: current.token,
        user: {
          ...current.user,
          displayName: updated.displayName,
          role: updated.role,
          permissions: updated.permissions,
        },
      };
      setSession(nextSession);
      void persistSession(nextSession, epoch);
    },
    [persistSession],
  );

  const handleSignedOut = useCallback((message: string | null) => {
    sessionEpochRef.current += 1;
    profileSeqRef.current += 1;
    pendingPageRef.current = 'home';
    setApiToken(null);
    setSession(null);
    setNotice(message);
    void clearStoredSession();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      {!booted ? (
        <View style={styles.splash}>
          <ActivityIndicator color={colors.brand} />
          <Text style={styles.splashText}>正在读取登录状态…</Text>
        </View>
      ) : session ? (
        <SafeAreaView edges={['top']} style={styles.safe}>
          <View style={styles.app}>
            {page === 'home' ? (
              <HomeScreen
                onSessionExpired={handleSessionExpired}
                sessionInMemory={!storagePersistent}
              />
            ) : null}
            {page === 'movements' ? (
              <MovementsScreen onSessionExpired={handleSessionExpired} />
            ) : null}
            {page === 'stock' ? <StockScreen onSessionExpired={handleSessionExpired} /> : null}
            {page === 'workers' ? <WorkersScreen onSessionExpired={handleSessionExpired} /> : null}
            {page === 'manage' ? (
              <ManageScreen
                currentUser={session.user}
                onSessionExpired={handleSessionExpired}
                onSignedOut={handleSignedOut}
                onCurrentUserUpdated={handleCurrentUserUpdated}
              />
            ) : null}
            <TabBar active={page} onChange={setPage} />
          </View>
        </SafeAreaView>
      ) : (
        <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
          <LoginScreen
            onLoggedIn={handleLoggedIn}
            notice={notice}
            storageAvailable={storagePersistent}
          />
        </SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  app: {
    flex: 1,
    backgroundColor: colors.surface2,
  },
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: colors.canvas,
  },
  splashText: {
    fontSize: 12,
    color: colors.ink3,
  },
});
