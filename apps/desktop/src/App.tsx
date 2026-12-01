import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiClient,
  ApiError,
  type Direction,
  type Movement,
  type User
} from '@factory-cloud-datasnyc/shared';
import type {
  DesktopBridge,
  MasterCacheSnapshot,
  SyncJournalEntry
} from '../electron/bridge';
import { ApiProvider, type DesktopApi } from './lib/api-context';
import {
  SECURE_STORAGE_NOTICE,
  getDesktopBridge,
  loadMasterCache,
  loadSyncJournal,
  saveMasterCache,
  saveSyncJournal
} from './lib/bridge';
import { DEFAULT_API_BASE_URL } from './lib/constants';
import { asApiError } from './lib/errors';
import { actorLabel as formatActor } from './lib/format';
import { SyncEngine, computeSyncCounts } from './lib/sync-engine';
import { Banner, type BannerTone } from './components/Banner';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { DeleteDialog } from './components/DeleteDialog';
import { Icon } from './components/Icon';
import { Loading } from './components/EmptyState';
import { MovementEditor, type EditorRequest } from './components/MovementEditor';
import type {
  MovementDraft,
  MovementSavedSummary,
  MovementSubmitPayload
} from './components/MovementForm';
import { RefreshStamp } from './components/RefreshStamp';
import { ToastProvider, useToast } from './components/Toast';
import { AccountsPage } from './pages/AccountsPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { MovementsPage } from './pages/MovementsPage';
import { SettingsPage } from './pages/SettingsPage';
import { StockPage } from './pages/StockPage';
import { SyncPage } from './pages/SyncPage';
import { WorkersPage } from './pages/WorkersPage';

type Route = 'home' | 'movements' | 'stock' | 'workers' | 'sync' | 'settings' | 'accounts';
type Phase = 'booting' | 'login' | 'app';

export interface AppProps {
  /** 测试注入：默认真实 preload 桥（浏览器/测试下走内存降级） */
  bridge?: DesktopBridge;
  createApi?: (baseUrl: string, token: string | null) => DesktopApi;
}

function defaultCreateApi(baseUrl: string, token: string | null): DesktopApi {
  return new ApiClient({ baseUrl, token, clientType: 'desktop' });
}

function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host.length > 0;
  } catch {
    return false;
  }
}

const PAGE_META: Record<Route, { title: string; sub: string }> = {
  home: { title: '首页', sub: '今日入库 / 出库汇总 · 按北京时间统计' },
  movements: { title: '流水', sub: '查询全厂出入库流水（只读）' },
  stock: { title: '结存', sub: '按物料名称汇总累计入库 / 累计出库 / 当前结存' },
  workers: { title: '工人', sub: '工人主数据维护 · 按人查看成品规格产量，便于核算工资' },
  sync: { title: '本地同步', sub: '本地预写账本与主数据缓存，联网后按「先入后出」自动同步' },
  settings: { title: '常用物料设置', sub: '维护全厂入库 / 出库常用物料显隐与排序，并支持新增规格（不支持改名）' },
  accounts: { title: '账号', sub: '账号列表 / 新增录入员 / 启停与删除 / 重置密码（仅老板可见）' }
};

const NAV_ITEMS: Array<{
  key: Route;
  label: string;
  icon: 'home' | 'list' | 'box' | 'user' | 'refresh' | 'settings' | 'lock';
}> = [
  { key: 'home', label: '首页', icon: 'home' },
  { key: 'movements', label: '流水', icon: 'list' },
  { key: 'stock', label: '结存', icon: 'box' },
  { key: 'workers', label: '工人', icon: 'user' },
  { key: 'sync', label: '同步', icon: 'refresh' },
  { key: 'settings', label: '设置', icon: 'settings' }
];

export function App(props: AppProps) {
  return (
    <ToastProvider>
      <AppInner {...props} />
    </ToastProvider>
  );
}

function AppInner({ bridge, createApi }: AppProps) {
  const toast = useToast();
  const desktopBridge = bridge ?? getDesktopBridge();
  const factory = createApi ?? defaultCreateApi;

  const [phase, setPhase] = useState<Phase>('booting');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_BASE_URL);
  const [api, setApi] = useState<DesktopApi | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [route, setRoute] = useState<Route>('home');
  const [notice, setNotice] = useState<string | null>(null);
  const [secureWarning, setSecureWarning] = useState<string | null>(null);

  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [version, setVersion] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [pageBanner, setPageBanner] = useState<{
    tone: BannerTone;
    title: string;
    message?: string;
  } | null>(null);

  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Movement | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [resumeEditor, setResumeEditor] = useState<Omit<EditorRequest, 'nonce'> | null>(null);
  const [resumeRoute, setResumeRoute] = useState<Route | null>(null);
  const nonceRef = useRef(0);

  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [journal, setJournal] = useState<SyncJournalEntry[]>([]);
  const [masterCache, setMasterCache] = useState<MasterCacheSnapshot | null>(null);
  const [syncing, setSyncing] = useState(false);
  const journalRef = useRef<SyncJournalEntry[]>([]);
  journalRef.current = journal;

  const syncEngine = useMemo(() => {
    if (!api) return null;
    return new SyncEngine({
      api,
      initialEntries: journalRef.current,
      loadEntries: () => loadSyncJournal(desktopBridge),
      saveEntries: async (entries) => {
        setJournal(entries);
        await saveSyncJournal(entries, desktopBridge);
      }
    });
  }, [api, desktopBridge]);

  useEffect(() => {
    if (syncEngine) {
      syncEngine.load(journalRef.current);
    }
  }, [syncEngine]);

  const refreshMasterCache = useCallback(async () => {
    if (!api || phase !== 'app') return;
    try {
      const [materials, quickIn, quickOut, workers] = await Promise.all([
        api.listMaterials(),
        api.quickMaterials('in'),
        api.quickMaterials('out'),
        api.listWorkers({ includeInactive: true })
      ]);
      const snapshot: MasterCacheSnapshot = {
        materials,
        quickIn,
        quickOut,
        workers,
        updatedAt: new Date().toISOString()
      };
      setMasterCache(snapshot);
      await saveMasterCache(snapshot, desktopBridge);
    } catch {
      // 离线或接口暂不可用时保留已有本地缓存，不打断主流程
    }
  }, [api, desktopBridge, phase]);

  useEffect(() => {
    let active = true;
    void (async () => {
      let config = { apiBaseUrl: DEFAULT_API_BASE_URL };
      try {
        config = await desktopBridge.getConfig();
      } catch {
        // 读配置失败时用默认地址，登录页仍可修正
      }
      const [loadedJournal, loadedCache] = await Promise.all([
        loadSyncJournal(desktopBridge).catch(() => []),
        loadMasterCache(desktopBridge).catch(() => null)
      ]);
      if (active) {
        setJournal(loadedJournal);
        setMasterCache(loadedCache);
      }
      const safeBaseUrl = isValidBaseUrl(config.apiBaseUrl) ? config.apiBaseUrl : DEFAULT_API_BASE_URL;
      const loaded = await desktopBridge.loadSession();
      let client: DesktopApi;
      try {
        client = factory(safeBaseUrl, loaded.session?.token ?? null);
      } catch (error) {
        if (!active) return;
        setBaseUrl(safeBaseUrl);
        setNotice(asApiError(error).message);
        setPhase('login');
        return;
      }
      if (!active) return;
      setBaseUrl(safeBaseUrl);
      setApi(client);
      if (loaded.session) {
        client.setToken(loaded.session.token);
        setUser(loaded.session.user);
        setPhase('app');
        if (!loaded.encryptionAvailable) {
          setSecureWarning(SECURE_STORAGE_NOTICE);
        }
      } else {
        setPhase('login');
      }
    })().catch(() => {
      if (active) {
        setPhase('login');
        setNotice('读取本地配置失败，请重新登录。');
      }
    });
    return () => {
      active = false;
    };
  }, [desktopBridge, factory]);

  const handleLogin = useCallback(
    async (username: string, password: string) => {
      if (!api) {
        throw new ApiError('INTERNAL_ERROR', 'API 客户端未就绪，请先在连接设置中保存有效地址。');
      }
      const result = await api.login(username, password);
      api.setToken(result.token);
      setUser(result.user);
      let persisted = false;
      try {
        const saved = await desktopBridge.saveSession({ token: result.token, user: result.user });
        persisted = saved.persisted;
      } catch {
        persisted = false;
      }
      setSecureWarning(persisted ? null : SECURE_STORAGE_NOTICE);
      setNotice(null);
      setPhase('app');
      if (resumeEditor) {
        setRoute('movements');
        setEditor({ ...resumeEditor, nonce: (nonceRef.current += 1) });
        setResumeEditor(null);
        setResumeRoute(null);
        toast.show('已恢复上次填报内容，请核对后重新保存', 'info');
      } else {
        const nextRoute =
          resumeRoute === 'accounts' && result.user.role !== 'admin'
            ? 'home'
            : (resumeRoute ?? 'home');
        setRoute(nextRoute);
        setResumeRoute(null);
      }
    },
    [api, desktopBridge, resumeEditor, resumeRoute, toast]
  );

  const handleLogout = useCallback(() => {
    api?.setToken(null);
    void desktopBridge.clearSession();
    setUser(null);
    setNotice(null);
    setSecureWarning(null);
    setEditor(null);
    setDeleteTarget(null);
    setResumeEditor(null);
    setResumeRoute(null);
    setPageBanner(null);
    setPasswordOpen(false);
    setRoute('home');
    setPhase('login');
  }, [api, desktopBridge]);

  const handlePasswordChanged = useCallback(() => {
    toast.show('密码已修改，请重新登录', 'success');
    handleLogout();
    setNotice('密码已修改，请重新登录。');
  }, [handleLogout, toast]);

  const handleRequireLogin = useCallback(
    (draft?: MovementDraft) => {
      if (editor) {
        setResumeEditor({
          mode: editor.mode,
          direction: draft?.direction ?? editor.direction,
          record: editor.record ?? null,
          draft: draft ?? null
        });
      } else {
        setResumeEditor(null);
      }
      // 读请求 401：登录后回到原页面；表单 401：登录后回到表单
      setResumeRoute(draft ? null : route);
      api?.setToken(null);
      void desktopBridge.clearSession();
      setUser(null);
      setEditor(null);
      setDeleteTarget(null);
      setPhase('login');
      setNotice(
        draft
          ? '登录已过期，请重新登录。登录后会回到刚才的表单。'
          : '登录已过期，请重新登录。'
      );
    },
    [api, desktopBridge, editor, route]
  );

  const handleSaveBaseUrl = useCallback(
    async (url: string) => {
      if (!isValidBaseUrl(url)) {
        return { ok: false, message: 'API 地址必须以 http:// 或 https:// 开头。' };
      }
      const result = await desktopBridge.setConfig({ apiBaseUrl: url });
      if (!result.ok) {
        return { ok: false, message: result.message };
      }
      try {
        const client = factory(result.config.apiBaseUrl, null);
        setBaseUrl(result.config.apiBaseUrl);
        setApi(client);
        return { ok: true };
      } catch (error) {
        return { ok: false, message: asApiError(error).message };
      }
    },
    [desktopBridge, factory]
  );

  const handleLoaded = useCallback((at: Date) => {
    setLastUpdatedAt(at);
    setRefreshing(false);
    setRefreshError(false);
  }, []);

  const handleFetchState = useCallback((state: 'loading' | 'ok' | 'error') => {
    if (state === 'loading') {
      setRefreshing(true);
      setRefreshError(false);
      return;
    }
    setRefreshing(false);
    setRefreshError(state === 'error');
  }, []);

  const refresh = () => {
    setRefreshing(true);
    setRefreshError(false);
    setRefreshNonce((value) => value + 1);
  };

  const openCreate = (direction: Direction) => {
    setPageBanner(null);
    setEditor({ mode: 'create', direction, record: null, draft: null, nonce: (nonceRef.current += 1) });
  };

  const handleSyncNow = useCallback(
    async (isManual = true, forceOnline = false) => {
      if (!syncEngine || syncing) return;
      if (!online && !forceOnline) {
        if (isManual) toast.show('当前处于离线模式，联网后将自动同步', 'warn');
        return;
      }
      setSyncing(true);
      try {
        const result = await syncEngine.syncPending();
        setJournal([...result.entries]);
        if (result.abortedBy?.code === 'UNAUTHORIZED') {
          handleRequireLogin();
          return;
        }
        if (result.abortedBy?.code === 'NETWORK_ERROR') {
          setOnline(false);
          if (isManual) toast.show('网络中断，剩余记录保留在本地待同步', 'warn');
          return;
        }
        if (result.syncedCount > 0) {
          setVersion((value) => value + 1);
          void refreshMasterCache();
        }
        if (result.syncedCount > 0 && result.failedCount === 0) {
          toast.show(`已同步 ${result.syncedCount} 条本地记录到云端`, 'success');
        } else if (result.failedCount > 0) {
          toast.show(
            `同步完成：成功 ${result.syncedCount} 条，失败 ${result.failedCount} 条，请在同步页处理失败项`,
            'warn'
          );
        } else if (isManual) {
          toast.show('暂无待同步记录，本地与云端已一致', 'info');
        }
      } catch (error) {
        toast.show(asApiError(error).message, 'danger');
      } finally {
        setSyncing(false);
      }
    },
    [handleRequireLogin, online, refreshMasterCache, syncEngine, syncing, toast]
  );

  const handleRetrySyncItem = useCallback(
    async (clientRequestId: string) => {
      if (!syncEngine || syncing) return;
      if (!online) {
        toast.show('当前处于离线模式，请联网后再重试', 'warn');
        return;
      }
      setSyncing(true);
      try {
        const result = await syncEngine.retryFailedEntry(clientRequestId);
        setJournal([...result.entries]);
        if (result.abortedBy?.code === 'UNAUTHORIZED') {
          handleRequireLogin();
          return;
        }
        if (result.abortedBy?.code === 'NETWORK_ERROR') {
          setOnline(false);
          toast.show('网络中断，该记录已回到待同步队列，联网后将自动同步', 'warn');
          return;
        }
        if (result.syncedCount > 0) {
          setVersion((value) => value + 1);
        }
        const target = result.entries.find((item) => item.clientRequestId === clientRequestId);
        if (target?.status === 'synced') {
          toast.show('重试成功，记录已同步至云端', 'success');
        } else if (result.failedCount > 0 || target?.status === 'failed') {
          toast.show(`重试未成功，请核对失败原因`, 'warn');
        } else {
          toast.show('记录仍在待同步队列中，请稍后核对', 'info');
        }
      } catch (error) {
        toast.show(asApiError(error).message, 'danger');
      } finally {
        setSyncing(false);
      }
    },
    [handleRequireLogin, online, syncEngine, syncing, toast]
  );

  const handleDeleteSyncItem = useCallback(
    async (clientRequestId: string) => {
      if (!syncEngine || syncing) return;
      try {
        await syncEngine.deleteJournalEntry(clientRequestId);
        setJournal([...syncEngine.entries]);
        toast.show('已从本地账本移除该记录', 'info');
      } catch (error) {
        toast.show(asApiError(error).message, 'warn');
      }
    },
    [syncEngine, syncing, toast]
  );

  const handleSubmitMovement = useCallback(
    async (payload: MovementSubmitPayload): Promise<{ offlineQueued: boolean }> => {
      if (!syncEngine) {
        throw new ApiError('UNAUTHORIZED', '请先登录。');
      }
      const submission = payload.batch
        ? {
            direction: payload.input.direction,
            occurredOn: payload.input.occurredOn,
            workerId: payload.input.workerId ?? null,
            workerName: payload.workerName,
            destination: payload.input.destination ?? null,
            items: payload.itemsMeta
          }
        : {
            direction: payload.input.direction,
            occurredOn: payload.input.occurredOn,
            workerId: payload.input.workerId ?? null,
            workerName: payload.workerName,
            destination: payload.input.destination ?? null,
            items: payload.itemsMeta
          };
      const result = await syncEngine.submit(submission, { offline: !online });
      setJournal([...result.entries]);
      if (result.offlineQueued && online) {
        setOnline(false);
      }
      return { offlineQueued: result.offlineQueued };
    },
    [online, syncEngine]
  );

  useEffect(() => {
    if (phase === 'app' && online) {
      void refreshMasterCache();
      if (computeSyncCounts(journalRef.current).pending > 0) {
        void handleSyncNow(false, true);
      }
    }
  }, [phase, online, refreshMasterCache, handleSyncNow]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      setOnline(true);
      void refreshMasterCache();
      if (computeSyncCounts(journalRef.current).pending > 0) {
        void handleSyncNow(false, true);
      }
    };
    const onOffline = () => {
      setOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [handleSyncNow, refreshMasterCache]);

  const handleSaved = (intent: 'save' | 'continue', payload: MovementSavedSummary) => {
    const wasEdit = editor?.mode === 'edit';
    if (!payload.offlineQueued) {
      setVersion((value) => value + 1);
    }
    setPageBanner(null);
    if (intent === 'save') {
      setEditor(null);
      const label = payload.direction === 'in' ? '入库' : '出库';
      toast.show(
        wasEdit
          ? '修改已保存，结存已更新'
          : payload.count > 1
            ? `${label}已保存（${payload.count} 条规格）`
            : `${label}已保存`,
        'success'
      );
    } else {
      toast.show(
        payload.offlineQueued
          ? '已保存到本地账本，联网后自动同步（可继续录入）'
          : '已保存，可继续录入',
        payload.offlineQueued ? 'info' : 'success'
      );
    }
  };

  const handleTimeout = () => {
    setEditor(null);
    setDeleteTarget(null);
    setRoute('movements');
    setVersion((value) => value + 1);
    setPageBanner({
      tone: 'warn',
      title: '上次操作结果未知',
      message: '已刷新流水。请先核对该记录是否已存在，确认未保存后再重新操作。'
    });
  };

  const actorLabel = useCallback(
    (id: string) => (user ? formatActor(id, user.id, user.displayName) : id),
    [user]
  );

  if (phase === 'booting') {
    return (
      <div className="app-root">
        <Loading text="启动中…" />
      </div>
    );
  }

  if (phase === 'login') {
    return (
      <LoginPage
        baseUrl={baseUrl}
        notice={notice}
        onLogin={handleLogin}
        onSaveBaseUrl={handleSaveBaseUrl}
      />
    );
  }

  if (!api || !user) {
    return (
      <div className="app-root">
        <Loading text="正在准备界面…" />
      </div>
    );
  }

  const meta = PAGE_META[route];
  const roleLabel = user.role === 'logger' ? '录入员' : '老板';
  const syncCounts = computeSyncCounts(journal);
  const syncAttention = syncCounts.pending + syncCounts.failed;
  const syncPillModifier = syncing
    ? 'sync-pill--pending'
    : syncCounts.failed > 0
      ? 'sync-pill--failed'
      : !online
        ? 'sync-pill--offline'
        : syncCounts.pending > 0
          ? 'sync-pill--pending'
          : 'sync-pill--online';
  const syncPillText = syncing
    ? '同步中…'
    : syncCounts.failed > 0
      ? online
        ? '同步失败'
        : '离线 · 有失败项'
      : !online
        ? '离线模式'
        : syncCounts.pending > 0
          ? '待同步'
          : '已联网';
  const syncPillCount = syncing
    ? syncCounts.pending > 0
      ? String(syncCounts.pending)
      : null
    : syncCounts.failed > 0
      ? String(syncCounts.failed)
      : syncCounts.pending > 0
        ? online
          ? String(syncCounts.pending)
          : `${syncCounts.pending} 待同步`
        : null;

  return (
    <ApiProvider api={api}>
      <div className="app-root">
        <div className="app-shell">
          <aside className="app-side">
            <div className="side-brand">
              <div className="side-brand__mark">入出库</div>
              <div>
                <div className="side-brand__title">工厂物料</div>
                <div className="side-brand__sub">入出库管理</div>
              </div>
            </div>
            <nav className="side-nav">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`nav-item${route === item.key ? ' is-active' : ''}`}
                  onClick={() => {
                    setRoute(item.key);
                    setPageBanner(null);
                  }}
                >
                  <Icon name={item.icon} />
                  {item.label}
                  {item.key === 'sync' && syncAttention > 0 ? (
                    <span
                      className={`tag ${syncCounts.failed > 0 ? 'tag--danger' : 'tag--muted'}`}
                      style={{ marginLeft: 'auto' }}
                    >
                      {syncAttention}
                    </span>
                  ) : null}
                </button>
              ))}
              {user.role === 'admin' ? (
                <button
                  type="button"
                  className={`nav-item${route === 'accounts' ? ' is-active' : ''}`}
                  onClick={() => {
                    setRoute('accounts');
                    setPageBanner(null);
                  }}
                >
                  <Icon name="lock" />
                  账号
                </button>
              ) : null}
            </nav>
            <div className="side-foot">
              <div className="side-user">
                <span className="avatar">{user.displayName.slice(0, 1)}</span>
                <div>
                  <div className="side-user__name">{user.displayName}</div>
                  <div className="side-user__role">
                    {roleLabel} · {user.role}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="side-logout"
                onClick={() => setPasswordOpen(true)}
              >
                修改密码
              </button>
              <button type="button" className="side-logout" onClick={handleLogout}>
                退出登录
              </button>
            </div>
          </aside>

          <div className="app-main">
            <header className="app-topbar">
              <div>
                <h1 className="page-title">{meta.title}</h1>
                <p className="page-sub">{meta.sub}</p>
              </div>
              <div className="topbar-right">
                <button
                  type="button"
                  className={`sync-pill ${syncPillModifier}`}
                  title="查看本地同步账本与网络状态"
                  onClick={() => {
                    setRoute('sync');
                    setPageBanner(null);
                  }}
                >
                  <span className="sync-pill__dot" />
                  <span className="sync-pill__text">{syncPillText}</span>
                  {syncPillCount ? <span className="sync-pill__count">{syncPillCount}</span> : null}
                </button>
                <span className="topbar-divider" />
                <RefreshStamp
                  at={lastUpdatedAt}
                  refreshing={refreshing}
                  error={refreshError}
                  onRefresh={refresh}
                />
                <span className="topbar-divider" />
                <span className="chip">
                  <Icon name="user" size={13} />
                  {user.displayName}
                </span>
              </div>
            </header>

            <div className="app-content">
              {secureWarning ? (
                <Banner
                  tone="warn"
                  title="登录状态未落盘"
                  message={secureWarning}
                  dismissible
                  onClose={() => setSecureWarning(null)}
                />
              ) : null}

              {pageBanner ? (
                <Banner
                  tone={pageBanner.tone}
                  title={pageBanner.title}
                  message={pageBanner.message}
                  dismissible
                  onClose={() => setPageBanner(null)}
                />
              ) : null}

              <div className="app-content__view">
                {route === 'home' ? (
                  <HomePage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                    onCreate={openCreate}
                  />
                ) : null}
                {route === 'movements' ? (
                  <MovementsPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                    actorLabel={actorLabel}
                  />
                ) : null}
                {route === 'stock' ? (
                  <StockPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                  />
                ) : null}
                {route === 'workers' ? (
                  <WorkersPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                    actorLabel={actorLabel}
                  />
                ) : null}
                {route === 'sync' ? (
                  <SyncPage
                    online={online}
                    lastMasterCacheAt={masterCache?.updatedAt ?? null}
                    entries={journal}
                    syncing={syncing}
                    onSyncNow={() => handleSyncNow(true)}
                    onRetryItem={handleRetrySyncItem}
                    onDeleteItem={handleDeleteSyncItem}
                    onCreateIn={() => openCreate('in')}
                    onCreateOut={() => openCreate('out')}
                  />
                ) : null}
                {route === 'settings' ? (
                  <SettingsPage
                    offline={!online}
                    onConfigChanged={() => {
                      void refreshMasterCache();
                    }}
                    onReportMeta={(metaUpdate) => {
                      if (metaUpdate.refreshing !== undefined) setRefreshing(metaUpdate.refreshing);
                      if (metaUpdate.error !== undefined) setRefreshError(metaUpdate.error);
                      if (metaUpdate.updatedAt) setLastUpdatedAt(metaUpdate.updatedAt);
                    }}
                    onSessionExpired={() => handleRequireLogin()}
                  />
                ) : null}
                {route === 'accounts' && user.role === 'admin' ? (
                  <AccountsPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                  />
                ) : null}
              </div>
            </div>
          </div>
        </div>

        <MovementEditor
          request={editor}
          api={api}
          role={user.role}
          actorLabel={actorLabel}
          offline={!online}
          cachedMaster={masterCache}
          onSubmitMovement={handleSubmitMovement}
          onClose={() => setEditor(null)}
          onSaved={handleSaved}
          onRequireLogin={(draft) => handleRequireLogin(draft)}
          onTimeout={handleTimeout}
        />

        <DeleteDialog
          record={deleteTarget}
          api={api}
          actorLabel={actorLabel}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null);
            setVersion((value) => value + 1);
          }}
          onRequireLogin={() => handleRequireLogin()}
          onTimeout={handleTimeout}
        />

        <ChangePasswordModal
          open={passwordOpen}
          api={api}
          onClose={() => setPasswordOpen(false)}
          onChanged={handlePasswordChanged}
        />
      </div>
    </ApiProvider>
  );
}