import { useEffect, useState } from 'react';
import type { Direction, StatsToday } from '@factory-cloud-datasnyc/shared';
import { useApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { dateFullCNFromISO } from '../lib/format';
import { Banner } from '../components/Banner';
import { Icon } from '../components/Icon';
import { Loading } from '../components/EmptyState';
import { StatCard } from '../components/StatCard';
import type { PageDataProps } from './page-props';

export interface HomePageProps extends PageDataProps {
  onCreate(direction: Direction): void;
  /** 是否有流水写权限（movements:write）；false 时隐藏新增入库 / 出库入口 */
  canWriteMovements?: boolean;
}

export function HomePage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin,
  onCreate,
  canWriteMovements = true
}: HomePageProps) {
  const api = useApi();
  const [stats, setStats] = useState<StatsToday | null>(null);
  const [error, setError] = useState<{ title: string; message: string; unauthorized: boolean } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    onFetchState('loading');
    api
      .statsToday()
      .then((result) => {
        if (!active) return;
        setStats(result);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        const err = asApiError(rawError);
        setError({
          title: err.code === 'UNAUTHORIZED' ? '登录已过期' : err.code === 'NETWORK_ERROR' ? '加载失败：网络不可用' : '加载失败',
          message: err.message,
          unauthorized: err.code === 'UNAUTHORIZED'
        });
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce, retry, onLoaded, onFetchState]);

  return (
    <div className="home">
      <div className="home-head">
        <div>
          <div className="home-date">{stats ? dateFullCNFromISO(stats.date) : '—'}</div>
          <p className="home-note">
            数量为整数（件），重量保留 3 位小数（吨）；合计由服务端按 numeric 汇总，客户端不做浮点计算。
          </p>
        </div>
        <div className="home-actions">
          {canWriteMovements ? (
            <>
              <button type="button" className="btn btn--in" onClick={() => onCreate('in')}>
                <Icon name="plus" size={14} />
                新增入库
              </button>
              <button type="button" className="btn btn--out" onClick={() => onCreate('out')}>
                <Icon name="plus" size={14} />
                新增出库
              </button>
            </>
          ) : (
            <span className="home-readonly">当前账号为只读权限，如需录入请联系老板或管理员。</span>
          )}
        </div>
      </div>

      {error ? (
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
      ) : null}

      {stats ? (
        <div className="stat-grid">
          <StatCard
            direction="in"
            recordCount={stats.in.recordCount}
            quantity={stats.in.quantity}
            weightKg={stats.in.weightKg}
          />
          <StatCard
            direction="out"
            recordCount={stats.out.recordCount}
            quantity={stats.out.quantity}
            weightKg={stats.out.weightKg}
          />
        </div>
      ) : error ? null : (
        <Loading />
      )}

      <div className="home-foot">
        <Icon name="info" size={14} />
        数据以云端为准；本机同步维护本地预写账本与主数据缓存，断网也可继续录入入库/出库，联网后自动按「先入后出」同步。
      </div>
    </div>
  );
}