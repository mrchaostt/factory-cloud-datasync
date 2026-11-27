export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  disabled?: boolean;
  onChange(page: number): void;
}

function pageWindow(current: number, totalPages: number): number[] {
  const pages: number[] = [];
  const from = Math.max(1, current - 2);
  const to = Math.min(totalPages, from + 4);
  for (let page = from; page <= to; page += 1) {
    pages.push(page);
  }
  return pages;
}

export function Pagination({ page, pageSize, total, disabled, onChange }: PaginationProps) {
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));

  const go = (next: number) => {
    if (disabled || next < 1 || next > totalPages || next === page) {
      return;
    }
    onChange(next);
  };

  return (
    <div className="pager">
      <span className="pager__info">
        共 {total} 条 · 每页 {pageSize} 条
      </span>
      <span className="pager__spacer" />
      <span className="pager__info">
        第 {page} / {totalPages} 页
      </span>
      <div className="pager__btns">
        <button
          type="button"
          className="pager__btn"
          aria-label="上一页"
          disabled={disabled || page <= 1}
          onClick={() => go(page - 1)}
        >
          上一页
        </button>
        {pageWindow(page, totalPages).map((number) => (
          <button
            key={number}
            type="button"
            className={`pager__btn${number === page ? ' is-active' : ''}`}
            aria-current={number === page ? 'page' : undefined}
            onClick={() => go(number)}
          >
            {number}
          </button>
        ))}
        <button
          type="button"
          className="pager__btn"
          aria-label="下一页"
          disabled={disabled || page >= totalPages}
          onClick={() => go(page + 1)}
        >
          下一页
        </button>
      </div>
    </div>
  );
}