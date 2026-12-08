import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Direction, Material, QuickMaterialsConfigResult } from '@factory-cloud-datasnyc/shared';
import { useApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Pagination } from '../components/Pagination';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';

export interface SettingsPageProps {
  offline?: boolean;
  onConfigChanged?: () => void;
  onReportMeta?: (meta: { refreshing?: boolean; error?: boolean; updatedAt?: Date | null }) => void;
  onSessionExpired?: () => void;
}

const DIRS: Array<{ key: Direction; label: string }> = [
  { key: 'in', label: '入库常用' },
  { key: 'out', label: '出库常用' }
];

/** 「全部规格库」每页显示条数 */
const LIBRARY_PAGE_SIZE = 10;

export function SettingsPage({
  offline = false,
  onConfigChanged,
  onReportMeta,
  onSessionExpired
}: SettingsPageProps) {
  const api = useApi();
  const toast = useToast();

  // 父组件回调用 ref 保存，避免其每次渲染都触发配置重新拉取
  const metaRef = useRef(onReportMeta);
  const expiredRef = useRef(onSessionExpired);
  useEffect(() => {
    metaRef.current = onReportMeta;
    expiredRef.current = onSessionExpired;
  }, [onReportMeta, onSessionExpired]);

  const [config, setConfig] = useState<QuickMaterialsConfigResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unauthorized: boolean } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [direction, setDirection] = useState<Direction>('in');
  const [keyword, setKeyword] = useState('');
  const [name, setName] = useState('');
  const [nameInvalid, setNameInvalid] = useState(false);
  const [addToIn, setAddToIn] = useState(true);
  const [addToOut, setAddToOut] = useState(false);
  const [libraryPage, setLibraryPage] = useState(1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    metaRef.current?.({ refreshing: true });
    if (!api.getQuickMaterialsConfig) {
      setLoading(false);
      setLoadError({ message: '当前客户端未提供常用物料配置接口。', unauthorized: false });
      return;
    }
    api
      .getQuickMaterialsConfig()
      .then((result) => {
        if (!active) return;
        setConfig(result);
        setLoading(false);
        metaRef.current?.({ refreshing: false, error: false, updatedAt: new Date() });
      })
      .catch((rawError) => {
        if (!active) return;
        const err = asApiError(rawError);
        setLoading(false);
        setLoadError({ message: err.message, unauthorized: err.code === 'UNAUTHORIZED' });
        metaRef.current?.({ refreshing: false, error: true });
        if (err.code === 'UNAUTHORIZED') {
          expiredRef.current?.();
        }
      });
    return () => {
      active = false;
    };
  }, [api, reloadNonce]);

  const quick = config ? config[direction] : [];
  const allMaterials = config?.allMaterials ?? [];

  const filteredMaterials = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    if (!key) {
      return allMaterials;
    }
    return allMaterials.filter((material) => material.name.toLowerCase().includes(key));
  }, [allMaterials, keyword]);

  // 关键字变化回到第一页；结果变少导致总页数缩小时把页码裁剪到有效范围
  const libraryTotalPages = Math.max(
    1,
    Math.ceil(filteredMaterials.length / LIBRARY_PAGE_SIZE)
  );
  useEffect(() => {
    setLibraryPage(1);
  }, [keyword]);
  useEffect(() => {
    setLibraryPage((page) => Math.min(Math.max(1, page), libraryTotalPages));
  }, [libraryTotalPages]);

  const safeLibraryPage = Math.min(Math.max(1, libraryPage), libraryTotalPages);
  const pagedMaterials = useMemo(() => {
    const start = (safeLibraryPage - 1) * LIBRARY_PAGE_SIZE;
    return filteredMaterials.slice(start, start + LIBRARY_PAGE_SIZE);
  }, [filteredMaterials, safeLibraryPage]);

  const persist = useCallback(
    async (dir: Direction, next: Material[]) => {
      if (!config || saving) {
        return;
      }
      const previous = config;
      const optimistic =
        dir === 'in' ? { ...config, in: next } : { ...config, out: next };
      setConfig(optimistic);
      setSaving(true);
      metaRef.current?.({ refreshing: true });
      try {
        if (!api.saveQuickMaterialsConfig) {
          throw new Error('当前客户端未提供常用物料配置保存接口。');
        }
        const result = await api.saveQuickMaterialsConfig({
          direction: dir,
          materialIds: next.map((material) => material.id)
        });
        setConfig(result);
        toast.show(
          `已保存${dir === 'in' ? '入库' : '出库'}常用物料（${next.length} 条），录入页已同步生效`,
          'success'
        );
        onConfigChanged?.();
        metaRef.current?.({ refreshing: false, error: false, updatedAt: new Date() });
      } catch (rawError) {
        const err = asApiError(rawError);
        setConfig(previous);
        toast.show(`保存常用物料失败：${err.message}`, 'danger');
        metaRef.current?.({ refreshing: false, error: true });
        if (err.code === 'UNAUTHORIZED') {
          expiredRef.current?.();
        }
      } finally {
        setSaving(false);
      }
    },
    [api, config, saving, toast, onConfigChanged]
  );

  const move = (index: number, delta: number) => {
    const from = quick[index];
    const to = quick[index + delta];
    if (!from || !to) {
      return;
    }
    const next = quick.slice();
    next[index] = to;
    next[index + delta] = from;
    void persist(direction, next);
  };

  const hide = (material: Material) => {
    void persist(
      direction,
      quick.filter((item) => item.id !== material.id)
    );
  };

  const show = (material: Material) => {
    void persist(direction, [...quick, material]);
  };

  const create = async () => {
    if (offline || saving) {
      return;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      setNameInvalid(true);
      return;
    }
    setNameInvalid(false);
    setSaving(true);
    metaRef.current?.({ refreshing: true });
    try {
      const created = await api.createMaterial(trimmed, { addToIn, addToOut });
      setName('');
      toast.show(`已新增规格「${created.name}」`, 'success');
      onConfigChanged?.();
      try {
        if (api.getQuickMaterialsConfig) {
          const result = await api.getQuickMaterialsConfig();
          setConfig(result);
        }
      } catch {
        setReloadNonce((value) => value + 1);
      }
      metaRef.current?.({ refreshing: false, error: false, updatedAt: new Date() });
    } catch (rawError) {
      const err = asApiError(rawError);
      toast.show(`新增规格失败：${err.message}`, 'danger');
      metaRef.current?.({ refreshing: false, error: true });
      if (err.code === 'UNAUTHORIZED') {
        expiredRef.current?.();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-panel">
      <div className="settings-notice">
        <Icon name="info" size={16} />
        <div>
          <b>常用物料配置存放在云端（全厂同步），并自动缓存到本地供离线使用。</b>
          <br />
          登录账号均可调整；为保证历史流水与结存对账一致，仅支持新增规格与显示 / 隐藏 / 排序，
          <b>不支持修改已有规格名称</b>。
        </div>
      </div>

      <section className="settings-create">
        <div className="settings-create__head">
          <span className="settings-create__title">新增规格</span>
          <span className="settings-create__hint">只支持新增；已有规格名称不可修改，也不提供改名入口</span>
        </div>
        <div className="settings-create__row">
          <div className="field settings-create__field">
            <label className="field__label" htmlFor="settings-material-name">
              规格名称
            </label>
            <input
              id="settings-material-name"
              className={`input${nameInvalid ? ' is-invalid' : ''}`}
              type="text"
              maxLength={30}
              value={name}
              placeholder="如：钢丝2.35"
              disabled={offline || saving}
              onChange={(event) => {
                setName(event.target.value);
                if (nameInvalid) {
                  setNameInvalid(false);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  void create();
                }
              }}
            />
          </div>
          <div className="settings-create__checks">
            <label className="check-inline">
              <input
                type="checkbox"
                checked={addToIn}
                disabled={offline || saving}
                onChange={(event) => setAddToIn(event.target.checked)}
              />
              加入入库常用
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                checked={addToOut}
                disabled={offline || saving}
                onChange={(event) => setAddToOut(event.target.checked)}
              />
              加入出库常用
            </label>
          </div>
          <button
            type="button"
            className="btn btn--primary settings-create__submit"
            disabled={offline || saving}
            onClick={() => {
              void create();
            }}
          >
            新增规格
          </button>
        </div>
        {offline ? (
          <div className="settings-create__offline">
            <Icon name="wifiOff" size={14} />
            当前离线：恢复联网后才能新增规格。
          </div>
        ) : null}
      </section>

      {loadError ? (
        <Banner
          tone="danger"
          title={loadError.unauthorized ? '登录已过期' : '读取常用物料配置失败'}
          message={loadError.message}
          actions={
            loadError.unauthorized
              ? [{ label: '重新登录', tone: 'primary', onClick: onSessionExpired }]
              : [{ label: '重试', onClick: () => setReloadNonce((value) => value + 1) }]
          }
        />
      ) : null}

      {!config ? (
        loading ? (
          <Loading text="正在读取常用物料配置…" />
        ) : null
      ) : (
        <>
          <div className="settings-tabs">
            {DIRS.map((dir) => (
              <button
                key={dir.key}
                type="button"
                className={`settings-tab${direction === dir.key ? ' is-active' : ''}`}
                aria-pressed={direction === dir.key}
                onClick={() => setDirection(dir.key)}
              >
                {dir.label}（{config[dir.key].length}）
              </button>
            ))}
          </div>

          <div className="settings-grid">
            <section className="settings-col" aria-label="已显示在常用区">
              <div className="settings-col__head">
                已显示在常用区
                <span className="settings-col__count">
                  （{quick.length}）· {saving ? '保存中…' : '变更后即时保存'}
                </span>
              </div>
              <div className="quick-list">
                {quick.length === 0 ? (
                  <div className="settings-empty">
                    常用区暂无规格，从右侧「全部规格库」点击「加入常用」。
                  </div>
                ) : (
                  quick.map((material, index) => (
                    <div className="quick-row" key={material.id}>
                      <span className="quick-row__index">{index + 1}</span>
                      <span className="quick-row__name" title={material.name}>
                        {material.name}
                      </span>
                      <button
                        type="button"
                        className="icon-btn"
                        title="上移"
                        aria-label={`上移 ${material.name}`}
                        disabled={saving || index === 0}
                        onClick={() => move(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="下移"
                        aria-label={`下移 ${material.name}`}
                        disabled={saving || index === quick.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        disabled={saving}
                        onClick={() => hide(material)}
                      >
                        隐藏
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="settings-col" aria-label="全部规格库">
              <div className="settings-col__head">
                全部规格库
                <span className="settings-col__count">
                  {filteredMaterials.length} / {allMaterials.length}
                </span>
              </div>
              <div className="settings-search">
                <div className="search-input">
                  <Icon name="search" size={13} />
                  <input
                    className="input"
                    type="search"
                    placeholder="搜索规格"
                    aria-label="搜索全部规格"
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                  />
                </div>
              </div>
              <div className="quick-list">
                {filteredMaterials.length === 0 ? (
                  <EmptyState
                    title={keyword.trim() ? '没有匹配的规格' : '暂无规格'}
                    description={
                      keyword.trim()
                        ? '换个关键词试试，或清空搜索查看全部规格。'
                        : '可先在上方新增规格。'
                    }
                  />
                ) : (
                  pagedMaterials.map((material) => {
                    const shown = quick.some((item) => item.id === material.id);
                    return (
                      <div
                        className={`quick-row${shown ? '' : ' is-off'}`}
                        key={material.id}
                      >
                        <span className="quick-row__name" title={material.name}>
                          {material.name}
                        </span>
                        <span className={`tag ${shown ? 'tag--in' : 'tag--muted'}`}>
                          {shown ? '已显示' : '未显示'}
                        </span>
                        <button
                          type="button"
                          className={`btn btn--sm${shown ? ' btn--ghost' : ' btn--primary'}`}
                          disabled={saving}
                          onClick={() => (shown ? hide(material) : show(material))}
                        >
                          {shown ? '隐藏' : '加入常用'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              {filteredMaterials.length > 0 ? (
                <Pagination
                  page={safeLibraryPage}
                  pageSize={LIBRARY_PAGE_SIZE}
                  total={filteredMaterials.length}
                  onChange={setLibraryPage}
                />
              ) : null}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
