import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiClient,
  ApiError,
  type Direction,
  type Movement,
  type User
} from '@factory-cloud-datasnyc/shared';
import type { DesktopBridge } from '../electron/bridge';
import { ApiProvider, type DesktopApi } from './lib/api-context';
import { SECURE_STORAGE_NOTICE, getDesktopBridge } from './lib/bridge';
import { DEFAULT_API_BASE_URL } from './lib/constants';
import { asApiError } from './lib/errors';
import { actorLabel as formatActor } from './lib/format';
import { Banner, type BannerTone } from './components/Banner';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { DeleteDialog } from './components/DeleteDialog';
import { Icon } from './components/Icon';
import { Loading } from './components/EmptyState';
import { MovementEditor, type EditorRequest } from './components/MovementEditor';
import type { MovementDraft, MovementSavedSummary } from './components/MovementForm';
import { RefreshStamp } from './components/RefreshStamp';
import { ToastProvider, useToast } from './components/Toast';
import { AccountsPage } from './pages/AccountsPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { MovementsPage } from './pages/MovementsPage';
import { StockPage } from './pages/StockPage';
import { WorkersPage } from './pages/WorkersPage';

type Route = 'home' | 'movements' | 'stock' | 'workers' | 'accounts';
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
  home: { title: '首页', sub: '今日入库 / 出库汇总 · 按 Asia/Shanghai 日期统计' },
  movements: { title: '流水', sub: '新增 / 查询 / 修改 / 删除全厂出入库流水' },
  stock: { title: '结存', sub: '按物料名称汇总累计入库 / 累计出库 / 当前结存' },
  workers: { title: '工人', sub: '工人主数据维护 · 按人查看成品规格产量，便于核算工资' },
  accounts: { title: '账号', sub: '账号列表 / 新增 / 角色与启停 / 重置密码（仅老板可见）' }
};

const NAV_ITEMS: Array<{ key: Route; label: string; icon: 'home' | 'list' | 'box' | 'user' | 'lock' }> = [
  { key: 'home', label: '首页', icon: 'home' },
  { key: 'movements', label: '流水', icon: 'list' },
  { key: 'stock', label: '结存', icon: 'box' },
  { key: 'workers', label: '工人', icon: 'user' }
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

  useEffect(() => {
    let active = true;
    void (async () => {
      let config = { apiBaseUrl: DEFAULT_API_BASE_URL };
      try {
        config = await desktopBridge.getConfig();
      } catch {
        // 读配置失败时用默认地址，登录页仍可修正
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
          resumeRoute === 'accounts' && result.user.role !== 'viewer'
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

  const openEdit = (record: Movement) => {
    setPageBanner(null);
    setEditor({
      mode: 'edit',
      direction: record.direction,
      record,
      draft: null,
      nonce: (nonceRef.current += 1)
    });
  };

  const handleSaved = (intent: 'save' | 'continue', payload: MovementSavedSummary) => {
    const wasEdit = editor?.mode === 'edit';
    setVersion((value) => value + 1);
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
      toast.show('已保存，可继续录入', 'success');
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
  const roleLabel = user.role === 'editor' ? '录入员' : '查看员';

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
                </button>
              ))}
              {user.role === 'viewer' ? (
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
              <div className="side-note">数据以云端为唯一来源</div>
            </div>
          </aside>

          <div className="app-main">
            <header className="app-topbar">
              <div>
                <h1 className="page-title">{meta.title}</h1>
                <p className="page-sub">{meta.sub}</p>
              </div>
              <div className="topbar-right">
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
                    onCreate={openCreate}
                    onEdit={openEdit}
                    onDelete={setDeleteTarget}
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
                {route === 'accounts' && user.role === 'viewer' ? (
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