import { useEffect, useState } from 'react';
import type { Paginated, StockRow } from '@factory-cloud-datasnyc/shared';
import { useApi } from '../lib/api-context';
import { PAGE_SIZE } from '../lib/constants';
import { asApiError } from '../lib/errors';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Pagination } from '../components/Pagination';
import { SearchBar } from '../components/SearchBar';
import { StockTable } from '../components/StockTable';
import type { PageDataProps } from './page-props';

export interface StockPageProps extends PageDataProps {}

export function StockPage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin
}: StockPageProps) {
  const api = useApi();
  const [keyword, setKeyword] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paginated<StockRow> | null>(null);
  const [error, setError] = useState<{ title: string; message: string; unauthorized: boolean } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    onFetchState('loading');
    api
      .listStock({
        keyword: keyword.trim() || undefined,
        from: from || undefined,
        to: to || undefined,
        page,
        pageSize: PAGE_SIZE
      })
      .then((result) => {
        if (!active) return;
        const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
        if (result.page > totalPages) {
          setPage(totalPages);
          return;
        }
        setData(result);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        const err = asApiError(rawError);
        setError({
          title:
            err.code === 'UNAUTHORIZED'
              ? '登录已过期'
              : err.code === 'NETWORK_ERROR'
                ? '加载失败：网络不可用'
                : '加载失败',
          message: err.message,
          unauthorized: err.code === 'UNAUTHORIZED'
        });
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce, page, keyword, from, to, retry, onLoaded, onFetchState]);

  const hasFilter = Boolean(keyword.trim() || from || to);

  return (
    <div className="card card--split">
      <SearchBar
        fields={['keyword', 'from', 'to']}
        placeholder="搜索物料名称"
        onSubmit={(values) => {
          setKeyword(values.keyword);
          setFrom(values.from);
          setTo(values.to);
          setPage(1);
        }}
        onReset={() => {
          setKeyword('');
          setFrom('');
          setTo('');
          setPage(1);
        }}
      />

      <div className="card--split__body">
        {error ? (
          <div style={{ padding: 14 }}>
            <Banner
              tone="danger"
              title={error.title}
              message={error.message}
              actions={
                error.unauthorized
                  ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
                  : [{ label: '重试', onClick: () => setRetry((value) => value + 1) }]
              }
            />
          </div>
        ) : !data ? (
          <Loading />
        ) : data.items.length === 0 ? (
          <EmptyState
            title={hasFilter ? '没有匹配的物料结存' : '暂无结存数据'}
            description={
              hasFilter
                ? '试试更换关键字或日期范围，或清空搜索条件。'
                : '录入入库流水后，这里按物料名称显示累计入库、累计出库与当前结存。'
            }
          />
        ) : (
          <StockTable items={data.items} />
        )}
      </div>

      {data && data.total > 0 && !error ? (
        <div className="card--split__pager">
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />
        </div>
      ) : null}
    </div>
  );
}