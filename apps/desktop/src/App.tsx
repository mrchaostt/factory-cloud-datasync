import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiClient,
  ApiError,
  hasPermission,
  isManagerRole,
  type Direction,
  type Movement,
  type Role,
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
  getOfflineDataDir,
  loadMasterCache,
  loadSyncJournal,
  openOfflineDataDir,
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
import brandMarkUrl from './assets/brand-mark.png';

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
  movements: { title: '流水', sub: '查询全厂出入库流水；具备流水写入权限的账号可直接编辑 / 删除' },
  stock: { title: '结存', sub: '按物料名称汇总累计入库 / 累计出库 / 当前结存' },
  workers: {
    title: '职工',
    sub: '职工名单维护（新增 / 改名 / 电话 / 标记离厂与恢复）与时间段产量核对'
  },
  sync: { title: '本地同步', sub: '本地预写账本与主数据缓存，联网后按「先入后出」自动同步' },
  settings: { title: '常用物料设置', sub: '维护全厂入库 / 出库常用物料显隐与排序，并支持新增规格（不支持改名）' },
  accounts: {
    title: '角色与账号',
    sub: '账号列表 / 角色与权限 / 新增账号 / 启停与删除 / 重置密码（老板与管理员可见）'
  }
};

/** 角色展示文案：boss 老板、admin 管理员、logger 录入员 */
const ROLE_LABEL: Record<Role, string> = {
  boss: '老板',
  admin: '管理员',
  logger: '录入员'
};

/** 路由可达性：账号页仅管理角色可用；职工页需 workers:manage */
function canOpenRoute(route: Route, user: Pick<User, 'role' | 'permissions'>): boolean {
  if (route === 'accounts') {
    return isManagerRole(user.role);
  }
  if (route === 'workers') {
    return hasPermission(user, 'workers:manage');
  }
  return true;
}

const NAV_ITEMS: Array<{
  key: Route;
  label: string;
  icon: 'home' | 'list' | 'box' | 'user' | 'refresh' | 'settings' | 'lock';
}> = [
  { key: 'home', label: '首页', icon: 'home' },
  { key: 'movements', label: '流水', icon: 'list' },
  { key: 'stock', label: '结存', icon: 'box' },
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
  /** 会话代次：登录 / 登出 / 会话失效时自增，用于丢弃过期的异步结果 */
  const sessionEpochRef = useRef(0);
  /** 资料代次：本机会话资料（显示名 / 角色 / 权限）每次变化时自增，用于丢弃过期的 me() 结果 */
  const profileSeqRef = useRef(0);
  /** me() 请求代次：每次发起 / 登录 / 登出都自增，只有最后一次发起的 me() 结果可以生效 */
  const meSeqRef = useRef(0);
  /** 当前会话令牌：异步回调落盘时使用；登出后立即置空，避免写出已失效的会话 */
  const tokenRef = useRef<string | null>(null);
  /** 供异步回调读取最新路由，避免把 route 塞进 useCallback 依赖 */
  const routeRef = useRef<Route>('home');
  /** 供异步回调读取最新的当前用户，避免把 user 塞进 useCallback 依赖 */
  const userRef = useRef<User | null>(null);
  /** 供在线事件等长期监听器读取最新的资料校正函数与 API 客户端 */
  const refreshCurrentUserRef = useRef<
    (client: DesktopApi, token: string, epoch: number) => Promise<void>
  >(async () => undefined);
  const apiRef = useRef<DesktopApi | null>(null);

  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [journal, setJournal] = useState<SyncJournalEntry[]>([]);
  const [masterCache, setMasterCache] = useState<MasterCacheSnapshot | null>(null);
  const [offlineDataDir, setOfflineDataDir] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const journalRef = useRef<SyncJournalEntry[]>([]);
  journalRef.current = journal;
  apiRef.current = api;
  routeRef.current = route;
  userRef.current = user;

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
      const [loadedJournal, loadedCache, loadedDataDir] = await Promise.all([
        loadSyncJournal(desktopBridge).catch(() => []),
        loadMasterCache(desktopBridge).catch(() => null),
        getOfflineDataDir(desktopBridge).catch(() => null)
      ]);
      if (active) {
        setJournal(loadedJournal);
        setMasterCache(loadedCache);
        setOfflineDataDir(loadedDataDir);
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
        tokenRef.current = loaded.session.token;
        const epoch = (sessionEpochRef.current += 1);
        profileSeqRef.current += 1;
        setPhase('app');
        if (!loaded.encryptionAvailable) {
          setSecureWarning(SECURE_STORAGE_NOTICE);
        }
        // 用服务端最新资料校正缓存会话（角色 / 权限可能已被调整）；
        // 离线或接口暂不可用时静默保留缓存，不阻塞离线使用。
        void refreshCurrentUserRef.current(client, loaded.session.token, epoch);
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
      sessionEpochRef.current += 1;
      profileSeqRef.current += 1;
      meSeqRef.current += 1;
      tokenRef.current = result.token;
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
          resumeRoute && canOpenRoute(resumeRoute, result.user) ? resumeRoute : 'home';
        setRoute(nextRoute);
        setResumeRoute(null);
      }
    },
    [api, desktopBridge, resumeEditor, resumeRoute, toast]
  );

  const handleLogout = useCallback(() => {
    sessionEpochRef.current += 1;
    profileSeqRef.current += 1;
    meSeqRef.current += 1;
    tokenRef.current = null;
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
      sessionEpochRef.current += 1;
      profileSeqRef.current += 1;
      meSeqRef.current += 1;
      tokenRef.current = null;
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

  /**
   * 写入会话并返回是否成功落盘。若写盘期间已经登出 / 换号，则在写盘落地后把磁盘状态
   * 重新校正为「最新」的会话（登出则清盘，换号则补写新会话），避免迟到的旧写盘覆盖新会话。
   */
  const writeSession = useCallback(
    async (token: string, nextUser: User, epoch: number): Promise<boolean | null> => {
      let persisted: boolean | null = null;
      try {
        const saved = await desktopBridge.saveSession({ token, user: nextUser });
        persisted = saved.persisted;
      } catch {
        persisted = null;
      }
      if (sessionEpochRef.current !== epoch) {
        const latestToken = tokenRef.current;
        const latestUser = userRef.current;
        if (latestToken === null) {
          await desktopBridge.clearSession().catch(() => undefined);
        } else if (latestUser) {
          // 换号 / 资料已更新：用当前会话重写一次，确保磁盘最终留下的是最新会话
          try {
            const saved = await desktopBridge.saveSession({
              token: latestToken,
              user: latestUser
            });
            return saved.persisted;
          } catch {
            return null;
          }
        }
      }
      return persisted;
    },
    [desktopBridge]
  );

  /** 把最新的账号资料写回安全存储；token 已失效（登出 / 换号）时放弃，不写过期会话 */
  const persistUpdatedUser = useCallback(
    (nextUser: User) => {
      const epoch = sessionEpochRef.current;
      const token = tokenRef.current;
      if (!token) {
        return;
      }
      void writeSession(token, nextUser, epoch).then((persisted) => {
        // 结果回来时已登出 / 换号：丢弃，避免覆盖新会话或误导提示
        if (sessionEpochRef.current !== epoch) return;
        setSecureWarning(persisted ? null : SECURE_STORAGE_NOTICE);
      });
    },
    [writeSession]
  );

  /**
   * 用服务端最新资料校正本地会话（角色 / 权限 / 显示名可能已被调整）。
   * 401 触发重新登录；网络错误保留缓存会话，保证离线录入不中断。
   */
  const refreshCurrentUser = useCallback(
    async (client: DesktopApi, token: string, epoch: number) => {
      if (typeof client.me !== 'function') {
        return;
      }
      // 记录发起时的资料代次：期间用户自己改了显示名 / 角色，本次 me() 结果中的显示名即为过期
      const reqSeq = profileSeqRef.current;
      // 记录本请求的序号：并发的 me() 只有最后一次发起的结果可以生效，
      // 否则更早发出、更晚返回的旧结果会把已降级的角色「恢复」成更早的更高权限。
      const myMeSeq = (meSeqRef.current += 1);
      try {
        const fresh = await client.me();
        // 期间已登出 / 切换账号 / 又发起了更新的 me()：本次结果整单作废
        if (sessionEpochRef.current !== epoch || meSeqRef.current !== myMeSeq) return;
        const cached = userRef.current;
        const username = fresh.username ?? cached?.username;
        let freshUser: User = {
          id: fresh.id,
          ...(username ? { username } : {}),
          displayName: fresh.displayName,
          role: fresh.role,
          permissions: fresh.permissions
        };
        if (profileSeqRef.current !== reqSeq) {
          // 同一会话里用户刚改了自己的显示名：保留更新的本地显示名，
          // 但角色与权限仍以服务端为准（可能已被降级 / 收回），不能整单丢弃。
          freshUser = {
            ...freshUser,
            displayName: cached?.displayName ?? fresh.displayName
          };
        }
        setUser(freshUser);
        if (!canOpenRoute(routeRef.current, freshUser)) {
          // 权限被收回后当前页不再可达：回到首页
          setRoute('home');
          setPageBanner(null);
        }
        const persisted = await writeSession(token, freshUser, epoch);
        // 写盘期间已登出 / 换号 / 被更新的 me() 取代：结果与提示都已无意义
        if (sessionEpochRef.current !== epoch || meSeqRef.current !== myMeSeq) return;
        if (persisted === false) {
          setSecureWarning(SECURE_STORAGE_NOTICE);
        }
      } catch (rawError) {
        // 已登出 / 换号 / 被更新的 me() 取代：本次失败与当前会话无关
        if (sessionEpochRef.current !== epoch || meSeqRef.current !== myMeSeq) return;
        if (asApiError(rawError).code === 'UNAUTHORIZED') {
          handleRequireLogin();
          return;
        }
        // 网络 / 离线错误：保留缓存会话，离线工作继续
      }
    },
    [handleRequireLogin, writeSession]
  );
  refreshCurrentUserRef.current = refreshCurrentUser;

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
    if (!user || !hasPermission(user, 'movements:write')) {
      toast.show('当前账号没有流水录入权限，请联系老板或管理员。', 'warn');
      return;
    }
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

  const handleOpenDataDir = useCallback(async () => {
    try {
      const result = await openOfflineDataDir(desktopBridge);
      if (!result.ok) {
        toast.show(result.message ?? '打开本地数据目录失败。', 'danger');
      }
    } catch (error) {
      toast.show(asApiError(error).message, 'danger');
    }
  }, [desktopBridge, toast]);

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
    if (phase === 'app' && user && !canOpenRoute(route, user)) {
      // 权限被收回（例如职工管理权限被取消）后，当前页应回到首页
      setRoute('home');
    }
  }, [phase, route, user]);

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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onReconnect = () => {
      const client = apiRef.current;
      const token = tokenRef.current;
      if (!client || !token) {
        return;
      }
      // 重连后用服务端最新资料校正角色 / 权限（可能已在其它设备被调整）
      void refreshCurrentUserRef.current(client, token, sessionEpochRef.current);
    };
    window.addEventListener('online', onReconnect);
    return () => {
      window.removeEventListener('online', onReconnect);
    };
  }, []);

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
  const roleLabel = ROLE_LABEL[user.role];
  const canManageAccounts = isManagerRole(user.role);
  const canManageWorkers = hasPermission(user, 'workers:manage');
  const canWriteMovements = hasPermission(user, 'movements:write');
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
              <div className="side-brand__mark">
                <img src={brandMarkUrl} alt="工厂物料" className="side-brand__logo" />
              </div>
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
              {canManageWorkers ? (
                <button
                  type="button"
                  className={`nav-item${route === 'workers' ? ' is-active' : ''}`}
                  onClick={() => {
                    setRoute('workers');
                    setPageBanner(null);
                  }}
                >
                  <Icon name="user" />
                  职工
                </button>
              ) : null}
              {canManageAccounts ? (
                <button
                  type="button"
                  className={`nav-item${route === 'accounts' ? ' is-active' : ''}`}
                  onClick={() => {
                    setRoute('accounts');
                    setPageBanner(null);
                  }}
                >
                  <Icon name="lock" />
                  角色与账号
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

            <div
              className={`app-content${
                route === 'movements' ||
                route === 'stock' ||
                route === 'workers' ||
                route === 'accounts' ||
                route === 'sync'
                  ? ' is-fixed-layout'
                  : ''
              }`}
            >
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
                    canWriteMovements={canWriteMovements}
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
                    canWrite={canWriteMovements}
                    onEdit={(record) => {
                      setPageBanner(null);
                      setEditor({
                        mode: 'edit',
                        direction: record.direction,
                        record,
                        draft: null,
                        nonce: (nonceRef.current += 1)
                      });
                    }}
                    onDelete={(record) => setDeleteTarget(record)}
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
                {route === 'workers' && canManageWorkers ? (
                  <WorkersPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                    actorLabel={actorLabel}
                    canExportWorkerProduction={isManagerRole(user.role)}
                    onWorkersChanged={() => {
                      void refreshMasterCache();
                    }}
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
                    onCreateIn={canWriteMovements ? () => openCreate('in') : undefined}
                    onCreateOut={canWriteMovements ? () => openCreate('out') : undefined}
                    dataDir={offlineDataDir}
                    onOpenDataDir={handleOpenDataDir}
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
                {route === 'accounts' && canManageAccounts ? (
                  <AccountsPage
                    version={version}
                    refreshNonce={refreshNonce}
                    onLoaded={handleLoaded}
                    onFetchState={handleFetchState}
                    onRequireLogin={() => handleRequireLogin()}
                    currentUser={user}
                    onCurrentUserUpdated={(updated) => {
                      if (updated.id !== user.id) {
                        return;
                      }
                      // 自己刚改了显示名 / 角色 / 权限：本机资料代次自增，
                      // 在途的 me() 结果随后返回时会被判定过期而丢弃。
                      profileSeqRef.current += 1;
                      // 让侧边栏与页面即时一致，并立即落盘
                      const nextUser: User = {
                        ...user,
                        username: updated.username,
                        displayName: updated.displayName,
                        role: updated.role,
                        permissions: updated.permissions
                      };
                      setUser(nextUser);
                      persistUpdatedUser(nextUser);
                    }}
                  />
                ) : null}
              </div>
            </div>
          </div>
        </div>

        <MovementEditor
          request={editor}
          api={api}
          canWrite={canWriteMovements}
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