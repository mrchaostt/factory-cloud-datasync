import { useState } from 'react';
import type { Direction, Worker } from '@factory-cloud-datasnyc/shared';
import { Icon } from './Icon';

export interface SearchValues {
  keyword: string;
  direction: '' | Direction;
  from: string;
  to: string;
  workerId: string;
}

export type SearchField = 'keyword' | 'direction' | 'from' | 'to' | 'worker';

export interface SearchBarProps {
  fields?: SearchField[];
  placeholder?: string;
  disabled?: boolean;
  /** 「工人」筛选下拉项；为空时仍渲染“全部工人” */
  workerOptions?: Worker[];
  onSubmit(values: SearchValues): void;
  onReset?(): void;
}

const DEFAULT_VALUES: SearchValues = {
  keyword: '',
  direction: '',
  from: '',
  to: '',
  workerId: ''
};

export function SearchBar({
  fields = ['keyword', 'direction', 'from', 'to'],
  placeholder = '搜索物料名称',
  disabled,
  workerOptions = [],
  onSubmit,
  onReset
}: SearchBarProps) {
  // 筛选条只在页面壳里挂载一次；翻页不重建，输入内容不丢
  const [values, setValues] = useState<SearchValues>(DEFAULT_VALUES);

  const emit = () => onSubmit({ ...values });

  const reset = () => {
    setValues(DEFAULT_VALUES);
    onReset?.();
  };

  return (
    <div className="searchbar">
      {fields.includes('keyword') ? (
        <div className="field searchbar__search">
          <label className="field__label" htmlFor="search-keyword">
            关键字
          </label>
          <div className="search-input">
            <Icon name="search" />
            <input
              id="search-keyword"
              className="input"
              type="search"
              value={values.keyword}
              placeholder={placeholder}
              aria-label="搜索关键字"
              disabled={disabled}
              onChange={(event) => setValues((current) => ({ ...current, keyword: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  emit();
                }
              }}
            />
          </div>
        </div>
      ) : null}

      {fields.includes('direction') ? (
        <div className="field searchbar__dir">
          <label className="field__label" htmlFor="search-direction">
            方向
          </label>
          <select
            id="search-direction"
            className="select"
            aria-label="方向筛选"
            value={values.direction}
            disabled={disabled}
            onChange={(event) =>
              setValues((current) => ({ ...current, direction: event.target.value as '' | Direction }))
            }
          >
            <option value="">全部方向</option>
            <option value="in">入库</option>
            <option value="out">出库</option>
          </select>
        </div>
      ) : null}

      {fields.includes('worker') ? (
        <div className="field searchbar__worker">
          <label className="field__label" htmlFor="search-worker">
            工人
          </label>
          <select
            id="search-worker"
            className="select"
            aria-label="工人筛选"
            value={values.workerId}
            disabled={disabled}
            onChange={(event) =>
              setValues((current) => ({ ...current, workerId: event.target.value }))
            }
          >
            <option value="">全部工人</option>
            {workerOptions.map((worker) => (
              <option key={worker.id} value={worker.id}>
                {worker.name}
                {worker.active ? '' : '（已离厂）'}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {fields.includes('from') ? (
        <div className="field searchbar__date">
          <label className="field__label" htmlFor="search-from">
            开始日期
          </label>
          <input
            id="search-from"
            className="input"
            type="date"
            value={values.from}
            aria-label="开始日期"
            disabled={disabled}
            onChange={(event) => setValues((current) => ({ ...current, from: event.target.value }))}
          />
        </div>
      ) : null}

      {fields.includes('to') ? (
        <div className="field searchbar__date">
          <label className="field__label" htmlFor="search-to">
            结束日期
          </label>
          <input
            id="search-to"
            className="input"
            type="date"
            value={values.to}
            aria-label="结束日期"
            disabled={disabled}
            onChange={(event) => setValues((current) => ({ ...current, to: event.target.value }))}
          />
        </div>
      ) : null}

      <div className="searchbar__actions">
        <button type="button" className="btn" disabled={disabled} onClick={reset}>
          重置
        </button>
        <button type="button" className="btn btn--primary" disabled={disabled} onClick={emit}>
          查询
        </button>
      </div>
    </div>
  );
}