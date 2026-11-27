import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { LoginResult } from '@factory-cloud-datasnyc/shared';
import { setApiToken } from './src/api/client';
import { clearStoredSession, loadStoredSession } from './src/auth/tokenStore';
import { TabBar } from './src/components/TabBar';
import type { StoredSession } from './src/lib/session';
import { HomeScreen } from './src/screens/HomeScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { MovementsScreen } from './src/screens/MovementsScreen';
import { StockScreen } from './src/screens/StockScreen';
import type { PageKey } from './src/types';
import { colors } from './src/theme';

export default function App() {
  const [booted, setBooted] = useState(false);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [storagePersistent, setStoragePersistent] = useState(true);
  const [page, setPage] = useState<PageKey>('home');
  const [notice, setNotice] = useState<string | null>(null);
  const pendingPageRef = useRef<PageKey>('home');
  const pageRef = useRef<PageKey>('home');
  pageRef.current = page;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await loadStoredSession();
      if (cancelled) {
        return;
      }
      setStoragePersistent(result.persistent);
      if (result.session) {
        setApiToken(result.session.token);
        setSession(result.session);
      }
      setBooted(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLoggedIn = useCallback((result: LoginResult, persistent: boolean) => {
    setApiToken(result.token);
    setSession({ token: result.token, user: result.user });
    setStoragePersistent(persistent);
    setPage(pendingPageRef.current);
    pendingPageRef.current = 'home';
    setNotice(null);
  }, []);

  const handleSessionExpired = useCallback(() => {
    pendingPageRef.current = pageRef.current;
    setApiToken(null);
    void clearStoredSession();
    setSession(null);
    setNotice('登录已过期，请重新登录。');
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
    backgroundColor: colors.surface,
  },
  splashText: {
    fontSize: 12,
    color: colors.ink3,
  },
});