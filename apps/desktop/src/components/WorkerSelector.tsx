import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react';
import type { Worker } from '@factory-cloud-datasnyc/shared';
import { shortDateTime } from '../lib/format';
import { Icon } from './Icon';

export interface WorkerSelectorProps {
  value: string;
  selected: Worker | null;
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  search(keyword: string): Promise<Worker[]>;
  onChangeText(text: string): void;
  onPick(worker: Worker): void;
  onCreate(keyword: string): void;
  /** 是否允许快捷新建工人，默认 true；离线模式传 false */
  allowCreate?: boolean;
  /** 离线模式：优先从本地缓存展示在厂工人，且不请求网络 */
  offline?: boolean;
  /** 本地缓存的在厂工人：离线或网络不可用时兜底 */
  cachedWorkers?: Worker[];
}

type Entry = { type: 'worker'; worker: Worker } | { type: 'create'; keyword: string };

function matchesKeyword(worker: Worker, keyword: string): boolean {
  const lowered = keyword.toLowerCase();
  return (
    worker.name.trim().toLowerCase().includes(lowered) ||
    (worker.phone ?? '').toLowerCase().includes(lowered)
  );
}

/** 职工姓名选择器：点击即展开全部在厂职工；实时搜索；允许重名 */
export function WorkerSelector({
  value,
  selected,
  disabled,
  invalid,
  placeholder = '点击展开在厂职工，或输入姓名搜索',
  inputRef,
  search,
  onChangeText,
  onPick,
  onCreate,
  allowCreate = true,
  offline = false,
  cachedWorkers
}: WorkerSelectorProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [matches, setMatches] = useState<Worker[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [usingCache, setUsingCache] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const lastSelectedId = useRef<string | null>(selected?.id ?? null);
  const navigated = useRef(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  const keyword = value.trim();
  const searchKeyword = showAll ? '' : keyword;
  const lowered = keyword.toLowerCase();
  const hasCache = cachedWorkers !== undefined;

  const cachedMatches = useCallback(
    (key: string): Worker[] => {
      const list = (cachedWorkers ?? []).filter((worker) => worker.active !== false);
      if (!key) {
        return list;
      }
      return list.filter((worker) => matchesKeyword(worker, key));
    },
    [cachedWorkers]
  );

  // 打开即加载全部在厂工人；输入关键字后防抖搜索，丢弃过期响应。
  // 离线或网络不可用时优先使用本地缓存。
  useEffect(() => {
    if (!open) {
      return;
    }
    if (offline && hasCache) {
      setMatches(cachedMatches(searchKeyword));
      setSearchFailed(false);
      setSearching(false);
      setUsingCache(true);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = window.setTimeout(
      () => {
        void search(searchKeyword)
          .then((list) => {
            if (!active) return;
            setMatches(list);
            setSearchFailed(false);
            setUsingCache(false);
            setSearching(false);
          })
          .catch(() => {
            if (!active) return;
            if (hasCache) {
              setMatches(cachedMatches(searchKeyword));
              setSearchFailed(false);
              setUsingCache(true);
            } else {
              setMatches([]);
              setSearchFailed(true);
              setUsingCache(false);
            }
            setSearching(false);
          });
      },
      searchKeyword ? 250 : 0
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
      setSearching(false);
    };
  }, [open, searchKeyword, search, offline, hasCache, cachedMatches]);

  // 选中后收起候选；继续打字清空选中不收起
  useEffect(() => {
    const id = selected?.id ?? null;
    if (id !== lastSelectedId.current) {
      lastSelectedId.current = id;
      if (selected && selected.name === value.trim()) {
        setOpen(false);
      }
    }
  }, [selected, value]);

  const entries = useMemo<Entry[]>(() => {
    const list: Entry[] = matches.map((worker) => ({ type: 'worker', worker }));
    const alreadySelected = selected !== null && selected.name.trim().toLowerCase() === lowered;
    // 允许重名：搜索返回后再提供新建入口，避免防抖搜索未完成时回车误建同名工人
    if (keyword && allowCreate && !alreadySelected && !searchFailed && !searching) {
      list.push({ type: 'create', keyword });
    }
    return list;
  }, [keyword, allowCreate, matches, selected, searchFailed, searching, lowered]);

  // 同名工人时用创建日期 + 短编号帮助人工区分
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const worker of matches) {
      const name = worker.name.trim().toLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name));
  }, [matches]);

  // 展开时高亮当前选中项，方便不改选直接关闭；键盘导航后只做越界收敛
  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    if (navigated.current) {
      setActiveIndex((current) =>
        entries.length === 0 ? -1 : Math.min(Math.max(current, -1), entries.length - 1)
      );
      return;
    }
    if (!selected) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex(
      entries.findIndex((entry) => entry.type === 'worker' && entry.worker.id === selected.id)
    );
  }, [entries, open, selected]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDocumentDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && wrapperRef.current && !wrapperRef.current.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocumentDown);
    return () => document.removeEventListener('mousedown', onDocumentDown);
  }, [open]);

  const openMenu = () => {
    if (disabled) {
      return;
    }
    if (!open) {
      navigated.current = false;
    }
    setOpen(true);
  };

  const pick = (entry: Entry | undefined) => {
    if (!entry) {
      return;
    }
    setOpen(false);
    if (entry.type === 'create') {
      onCreate(entry.keyword);
      return;
    }
    onPick(entry.worker);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        navigated.current = false;
        setOpen(true);
        return;
      }
      navigated.current = true;
      if (entries.length) {
        setActiveIndex((current) => Math.min(entries.length - 1, current + 1));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        navigated.current = false;
        setOpen(true);
        return;
      }
      navigated.current = true;
      if (entries.length) {
        setActiveIndex((current) => Math.max(0, current - 1));
      }
      return;
    }
    if (event.key === 'Enter') {
      if (!open) {
        return;
      }
      event.preventDefault();
      pick(entries[activeIndex >= 0 ? activeIndex : 0]);
      return;
    }
    if (event.key === 'Escape') {
      if (open) {
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }
    if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  return (
    <div className={`ms ws${open ? ' is-open' : ''}`} ref={wrapperRef}>
      <input
        ref={inputRef}
        className={`input ms__input${invalid ? ' is-invalid' : ''}`}
        type="text"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-label="职工姓名"
        disabled={disabled}
        style={{ paddingRight: 30 }}
        onChange={(event) => {
          navigated.current = false;
          setShowAll(false);
          onChangeText(event.target.value);
          openMenu();
        }}
        onFocus={() => {
          if (selected && value.trim() === selected.name) {
            setShowAll(true);
          }
          openMenu();
        }}
        onClick={() => {
          if (selected && value.trim() === selected.name) {
            setShowAll(true);
          }
          openMenu();
        }}
        onKeyDown={onKeyDown}
      />
      <span
        className="ws__chevron"
        aria-hidden="true"
        style={{
          position: 'absolute',
          right: 10,
          top: '50%',
          transform: `translateY(-50%) rotate(${open ? 180 : 0}deg)`,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 16,
          height: 16,
          color: 'var(--ink-3, #7a7a7a)',
          fontSize: 11,
          lineHeight: 1,
          pointerEvents: 'none',
          transition: 'transform .15s ease'
        }}
      >
        ▾
      </span>
      {open ? (
        <div className="ms__menu" id={listId} role="listbox">
          {entries.map((entry, index) =>
            entry.type === 'create' ? (
              <button
                key="create"
                type="button"
                className="ms__item ms__create"
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
              >
                <Icon name="plus" size={13} />
                <span>新建职工「{entry.keyword}」</span>
              </button>
            ) : (
              <button
                key={entry.worker.id}
                type="button"
                className={`ms__item${index === activeIndex ? ' is-active' : ''}`}
                role="option"
                aria-selected={index === activeIndex}
                data-worker-id={entry.worker.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
              >
                <span className="ms__worker">
                  <span className="ms__name">{entry.worker.name}</span>
                  {entry.worker.phone || duplicateNames.has(entry.worker.name.trim().toLowerCase()) ? (
                    <span className="ms__sub">
                      {[
                        entry.worker.phone,
                        duplicateNames.has(entry.worker.name.trim().toLowerCase())
                          ? `创建于 ${shortDateTime(entry.worker.createdAt)} · #${entry.worker.id.slice(0, 4)}`
                          : null
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  ) : null}
                </span>
              </button>
            )
          )}
          {entries.length === 0 ? (
            <div className="ms__empty">
              {keyword
                ? searchFailed
                  ? '候选加载失败，请重试或稍后再选。'
                  : offline
                    ? '没有匹配的本地缓存职工'
                    : allowCreate
                      ? '没有匹配的在厂职工，可直接新建'
                      : '没有匹配的在厂职工，请由具备职工管理权限的账号先添加'
                : searchFailed
                  ? '候选加载失败，请重试或稍后再选。'
                  : offline
                    ? '离线模式：暂无本地缓存的在厂职工'
                    : allowCreate
                      ? '暂无在厂职工，输入姓名可直接新建'
                      : '暂无在厂职工，请由具备职工管理权限的账号先添加'}
            </div>
          ) : null}
          <div className="ms__hint">
            {keyword && searching
              ? '搜索中…'
              : offline
                ? '离线只能选择已缓存的在厂职工'
                : usingCache
                  ? '网络不可用，仅显示本地缓存的在厂职工'
                  : '↑↓ 选择 · 回车确认 · Esc 关闭'}
          </div>
        </div>
      ) : null}
    </div>
  );
}
