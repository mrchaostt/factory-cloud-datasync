import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react';
import type { Material } from '@factory-cloud-datasnyc/shared';
import { Icon } from './Icon';

export interface MaterialSelectorProps {
  value: string;
  selected: Material | null;
  /** 当前方向的常用 Top10（与 chips 同源同序） */
  pinned: Material[];
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  hintText?: string;
  ariaLabel?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  search(keyword: string): Promise<Material[]>;
  onChangeText(text: string): void;
  onPick(material: Material): void;
  onCreate(keyword: string): void;
  /** 输入框获得焦点或被点击时回调（用于跟踪当前操作的规格行） */
  onFocus?(): void;
}

type Entry = { type: 'name'; material: Material } | { type: 'create'; keyword: string };

export function MaterialSelector({
  value,
  selected,
  pinned,
  disabled,
  invalid,
  placeholder = '输入名称搜索，或从常用物料中选',
  hintText,
  ariaLabel = '物料名称',
  inputRef,
  search,
  onChangeText,
  onPick,
  onCreate,
  onFocus
}: MaterialSelectorProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [matches, setMatches] = useState<Material[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const lastSelectedId = useRef<string | null>(selected?.id ?? null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  const keyword = value.trim();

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

  // 外部选中（chip / 审核恢复草稿）后收起候选；打字清空选中不收起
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
      return pinned.map((material) => ({ type: 'name', material }));
    }
    const lowered = keyword.toLowerCase();
    const exact =
      (selected !== null && selected.name.trim().toLowerCase() === lowered) ||
      pinned.some((material) => material.name.trim().toLowerCase() === lowered) ||
      matches.some((material) => material.name.trim().toLowerCase() === lowered);
    const list: Entry[] = matches.map((material) => ({ type: 'name', material }));
    // 搜索失败时不提供「新建」入口，避免把已有物料误当新名称提交
    if (!exact && !searchFailed) {
      list.push({ type: 'create', keyword });
    }
    return list;
  }, [keyword, pinned, matches, selected, searchFailed]);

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
    onPick(entry.material);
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
        aria-label={ariaLabel}
        disabled={disabled}
        onChange={(event) => {
          onChangeText(event.target.value);
          openMenu();
        }}
        onFocus={onFocus}
        onClick={() => {
          onFocus?.();
          openMenu();
        }}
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
                <span>新建物料「{entry.keyword}」</span>
              </button>
            ) : (
              <button
                key={entry.material.id}
                type="button"
                className={`ms__item${index === activeIndex ? ' is-active' : ''}`}
                role="option"
                aria-selected={index === activeIndex}
                data-name={entry.material.name}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
              >
                <span className="ms__name">{entry.material.name}</span>
              </button>
            )
          )}
          {entries.length === 0 ? (
            <div className="ms__empty">
              {keyword
                ? searchFailed
                  ? '候选加载失败，请重试或稍后再选。'
                  : '没有匹配的物料，可直接新建'
                : '暂无常用物料，可直接输入名称'}
            </div>
          ) : null}
          <div className="ms__hint">
            {keyword
              ? searching
                ? '搜索中…'
                : '↑↓ 选择 · 回车确认 · Esc 关闭'
              : (hintText ?? '常用物料 · 输入名称可搜索全部')}
          </div>
        </div>
      ) : null}
    </div>
  );
}