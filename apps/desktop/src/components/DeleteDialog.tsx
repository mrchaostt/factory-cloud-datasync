import { useEffect, useState } from 'react';
import {
  MAX_PAGE_SIZE,
  type Movement
} from '@factory-cloud-datasnyc/shared';
import type { DesktopApi } from '../lib/api-context';
import { addDecimal, clampBalance, subtractDecimal } from '../lib/decimal';
import { WRITE_ERROR_TITLES, asApiError } from '../lib/errors';
import { formatQuantity } from '../lib/format';
import { Banner, type BannerAction } from './Banner';
import { Modal } from './Modal';
import { useToast } from './Toast';

export interface DeleteDialogProps {
  record: Movement | null;
  api: DesktopApi;
  actorLabel(id: string): string;
  onClose(): void;
  onDeleted(record: Movement): void;
  onRequireLogin(): void;
  onTimeout(): void;
}

type DeleteError = { title: string; message: string; actions: BannerAction[] } | null;

export function DeleteDialog({
  record,
  api,
  actorLabel,
  onClose,
  onDeleted,
  onRequireLogin,
  onTimeout
}: DeleteDialogProps) {
  const toast = useToast();
  const [afterBalance, setAfterBalance] = useState<{ quantity: string; weightKg: string } | null>(null);
  const [balanceFailed, setBalanceFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<DeleteError>(null);

  useEffect(() => {
    if (!record) {
      setAfterBalance(null);
      setBalanceFailed(false);
      setError(null);
      return;
    }
    let active = true;
    setAfterBalance(null);
    setBalanceFailed(false);
    api
      .listStock({ keyword: record.materialName, pageSize: MAX_PAGE_SIZE })
      .then((page) => {
        if (!active) {
          return;
        }
        const row =
          page.items.find((item) => item.materialId === record.materialId) ??
          page.items.find((item) => item.materialName === record.materialName);
        if (!row) {
          setAfterBalance({ quantity: '0.000', weightKg: '0.000' });
          return;
        }
        const quantity =
          record.direction === 'in'
            ? subtractDecimal(row.balanceQty, record.quantity)
            : addDecimal(row.balanceQty, record.quantity);
        const weightKg =
          record.direction === 'in'
            ? subtractDecimal(row.balanceWeight, record.weightKg)
            : addDecimal(row.balanceWeight, record.weightKg);
        setAfterBalance({
          quantity: clampBalance(quantity),
          weightKg: clampBalance(weightKg)
        });
      })
      .catch(() => {
        if (active) {
          setBalanceFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, record]);

  if (!record) {
    return null;
  }

  const isIn = record.direction === 'in';
  const label = isIn ? '入库' : '出库';

  const remove = async () => {
    if (deleting) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await api.deleteMovement(record.id);
      setDeleting(false);
      toast.show(`已删除「${record.materialName}」这条流水`, 'success');
      onDeleted(record);
    } catch (rawError) {
      setDeleting(false);
      const err = asApiError(rawError);
      const actions: BannerAction[] = [];
      let title = WRITE_ERROR_TITLES[err.code] ?? '删除失败';
      let message = err.message;
      if (err.code === 'UNAUTHORIZED') {
        actions.push({ label: '重新登录', tone: 'primary', onClick: onRequireLogin });
      } else if (err.code === 'TIMEOUT') {
        title = '请求超时，结果未知';
        message = '删除结果未知，请先刷新流水核对。';
        actions.push({
          label: '核对流水',
          tone: 'primary',
          onClick: () => {
            onClose();
            onTimeout();
          }
        });
      } else if (err.code === 'NOT_FOUND') {
        title = '记录不存在或已删除';
        message = '该记录可能已被删除，请刷新流水后重试。';
      }
      setError({ title, message, actions });
    }
  };

  return (
    <Modal
      open
      tone="danger"
      title="删除这条流水？"
      message="删除后该记录不再计入结存，界面无法恢复。"
      details={[
        { label: '物料', value: record.materialName },
        { label: '日期', value: record.occurredOn },
        { label: `${label}数量`, value: `${formatQuantity(record.quantity)} 件` },
        { label: `${label}重量`, value: `${record.weightKg} 吨` },
        { label: '创建人', value: record.createdByName.trim() || actorLabel(record.createdBy) },
        {
          label: '删除后结存',
          value: afterBalance
            ? `${formatQuantity(afterBalance.quantity)} 件 / ${afterBalance.weightKg} 吨`
            : balanceFailed
              ? '结存数据暂不可用'
              : '读取中…'
        }
      ]}
      note="若删除会导致任一结存为负，服务端会整体回滚并提示。"
      dismissible={!deleting}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={deleting} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn--danger" disabled={deleting} onClick={() => void remove()}>
            {deleting ? '删除中…' : '确认删除'}
          </button>
        </>
      }
    >
      {error ? (
        <Banner
          tone="danger"
          title={error.title}
          message={error.message}
          actions={error.actions}
          dismissible
          onClose={() => setError(null)}
        />
      ) : null}
    </Modal>
  );
}