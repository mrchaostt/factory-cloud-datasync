import {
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
}

type Entry = { type: 'worker'; worker: Worker } | { type: 'create'; keyword: string };

/** 工人姓名选择器：实时搜索在厂工人；允许重名，也允许快捷新建 */
export function WorkerSelector({
  value,
  selected,
  disabled,
  invalid,
  placeholder = '输入姓名或电话搜索在厂工人',
  inputRef,
  search,
  onChangeText,
  onPick,
  onCreate
}: WorkerSelectorProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [matches, setMatches] = useState<Worker[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const lastSelectedId = useRef<string | null>(selected?.id ?? null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  const keyword = value.trim();
  const lowered = keyword.toLowerCase();

  // 打字后才请求候选：防抖 250ms，丢弃过期响应
  useEffect(() => {
    if (!open) {
      return;
    }
    if (!keyword) {
      setMatches([]);
      setSearchFailed(false);
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void search(keyword)
        .then((list) => {
          if (!active) return;
          setMatches(list);
          setSearchFailed(false);
          setSearching(false);
        })
        .catch(() => {
          if (!active) return;
          setMatches([]);
          setSearchFailed(true);
          setSearching(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
      setSearching(false);
    };
  }, [open, keyword, search]);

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
    if (!keyword) {
      return [];
    }
    const list: Entry[] = matches.map((worker) => ({ type: 'worker', worker }));
    const alreadySelected = selected !== null && selected.name.trim().toLowerCase() === lowered;
    // 允许重名：搜索返回后再提供新建入口，避免防抖搜索未完成时回车误建同名工人
    if (!alreadySelected && !searchFailed && !searching) {
      list.push({ type: 'create', keyword });
    }
    return list;
  }, [keyword, matches, selected, searchFailed, searching, lowered]);

  // 同名工人时用创建日期 + 短编号帮助人工区分
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const worker of matches) {
      const name = worker.name.trim().toLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name));
  }, [matches]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [entries]);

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
    if (!disabled) {
      setOpen(true);
    }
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
        setOpen(true);
        return;
      }
      if (entries.length) {
        setActiveIndex((current) => Math.min(entries.length - 1, current + 1));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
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
    <div className="ms" ref={wrapperRef}>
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
        aria-label="工人姓名"
        disabled={disabled}
        onChange={(event) => {
          onChangeText(event.target.value);
          openMenu();
        }}
        onClick={openMenu}
        onKeyDown={onKeyDown}
      />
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
                <span>新建工人「{entry.keyword}」</span>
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
                  : '没有匹配的在厂工人，可直接新建'
                : '输入姓名或电话搜索在厂工人'}
            </div>
          ) : null}
          <div className="ms__hint">
            {keyword
              ? searching
                ? '搜索中…'
                : '↑↓ 选择 · 回车确认 · Esc 关闭'
              : '输入姓名或电话可搜索全部在厂工人'}
          </div>
        </div>
      ) : null}
    </div>
  );
}
