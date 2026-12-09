import { useEffect, useState, type FormEvent } from 'react';
import { asApiError } from '../lib/errors';
import { Banner } from '../components/Banner';
import { Icon } from '../components/Icon';
import brandMarkUrl from '../assets/brand-mark.png';

export interface LoginPageProps {
  baseUrl: string;
  notice?: string | null;
  onLogin(username: string, password: string): Promise<void>;
  onSaveBaseUrl(url: string): Promise<{ ok: boolean; message?: string }>;
}

export function LoginPage({ baseUrl, notice, onLogin, onSaveBaseUrl }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState(baseUrl);
  const [settingsMessage, setSettingsMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null
  );

  useEffect(() => {
    setBaseUrlInput(baseUrl);
  }, [baseUrl]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    setError(null);
    if (!username.trim() || !password) {
      setError({ title: '请检查填写内容', message: '请输入用户名和密码。' });
      return;
    }
    setBusy(true);
    try {
      await onLogin(username.trim(), password);
    } catch (rawError) {
      const err = asApiError(rawError);
      setError({
        title: err.code === 'NETWORK_ERROR' ? '网络不可用，无法登录' : '登录失败',
        message: err.message
      });
    } finally {
      setBusy(false);
    }
  };

  const saveBaseUrl = async () => {
    setSettingsMessage(null);
    const result = await onSaveBaseUrl(baseUrlInput.trim());
    if (result.ok) {
      setSettingsMessage({ tone: 'success', text: '已保存，后续登录与请求都会使用该地址。' });
    } else {
      setSettingsMessage({ tone: 'danger', text: result.message ?? '保存失败，请检查地址格式。' });
    }
  };

  return (
    <div className="login-screen">
      <div className="login">
          <div className="login-brand">
            <div className="login-brand__top">
              <div className="login-brand__mark">
                <img src={brandMarkUrl} alt="工厂物料" className="login-brand__logo" />
              </div>
              <div className="login-brand__suite">FACTORY MATERIAL · DESKTOP</div>
            </div>
            <div className="login-brand__mid">
              <h1 className="login-brand__title">
                工厂物料
                <br />
                入出库管理
              </h1>
              <p className="login-brand__desc">
                老板与管理员登录后可查询流水与结存、维护职工与账号；录入员按授予的权限录入或查看流水。数据以云端为唯一来源，同一工厂共用。
              </p>
              <div className="login-points">
                <div className="login-point">
                  <Icon name="check" size={14} />
                  断网可继续录入入库/出库，联网后自动按「先入后出」同步
                </div>
                <div className="login-point">
                  <Icon name="check" size={14} />
                  出库前显示当前结存，超量由服务端拒绝
                </div>
                <div className="login-point">
                  <Icon name="check" size={14} />
                  每条流水保留创建人与最后修改人
                </div>
              </div>
            </div>
            <div className="login-brand__foot">
              <Icon name="info" size={13} />
              内部工具 · 数据以云端为准 · 不提供注册与找回密码
            </div>
          </div>

          <div className="login-form">
            <div className="login-box">
              <div className="login-box__title">登录</div>
              <p className="login-box__sub">使用预建账号登录，不提供注册与找回密码。</p>

              <form className="login-box__form" onSubmit={(event) => void submit(event)}>
                <div className="field">
                  <label className="field__label" htmlFor="login-username">
                    用户名
                  </label>
                  <input
                    id="login-username"
                    className="input"
                    type="text"
                    autoComplete="username"
                    value={username}
                    disabled={busy}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="login-password">
                    密码
                  </label>
                  <input
                    id="login-password"
                    className="input"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    disabled={busy}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  className="btn btn--primary btn--block login-box__submit"
                  disabled={busy}
                >
                  {busy ? '登录中…' : '登录'}
                </button>
                <div className="login-error">
                  {error ? <Banner tone="danger" title={error.title} message={error.message} /> : null}
                </div>
                {notice ? <Banner tone="warn" title="请重新登录" message={notice} /> : null}
              </form>

              <details className="login-settings">
                <summary>连接设置（API 地址）</summary>
                <div className="login-settings__body">
                  <div className="login-settings__row">
                    <input
                      className="input"
                      type="url"
                      aria-label="API 地址"
                      value={baseUrlInput}
                      disabled={busy}
                      onChange={(event) => setBaseUrlInput(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void saveBaseUrl()}
                    >
                      保存
                    </button>
                  </div>
                  <div>当前：{baseUrl}</div>
                  {settingsMessage ? (
                    <div style={{ color: settingsMessage.tone === 'danger' ? 'var(--danger)' : 'var(--in)' }}>
                      {settingsMessage.text}
                    </div>
                  ) : null}
                </div>
              </details>
            </div>
          </div>
        </div>
      </div>
  );
}