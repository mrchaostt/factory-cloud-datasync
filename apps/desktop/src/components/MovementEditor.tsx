import { useState } from 'react';
import { ApiError, type Material, type Movement } from '@factory-cloud-datasnyc/shared';
import type { DesktopApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { Modal } from './Modal';
import {
  MovementForm,
  type CachedMaster,
  type MovementDraft,
  type MovementSavedSummary,
  type MovementSubmitPayload
} from './MovementForm';
import { useToast } from './Toast';

export interface EditorRequest {
  mode: 'create' | 'edit';
  direction: 'in' | 'out';
  record?: Movement | null;
  draft?: MovementDraft | null;
  /** 每次打开递增，强制表单以新的初始值挂载 */
  nonce: number;
}

export interface MovementEditorProps {
  request: EditorRequest | null;
  api: DesktopApi;
  /** 当前账号是否有流水写权限（movements:write）；无权限时不允许内联新建物料 */
  canWrite: boolean;
  actorLabel(id: string): string;
  onClose(): void;
  onSaved(intent: 'save' | 'continue', summary: MovementSavedSummary): void;
  onRequireLogin(draft: MovementDraft): void;
  onTimeout(): void;
  /** 离线模式：仅可选择已缓存的物料与在厂工人，保存写入本地账本 */
  offline?: boolean;
  /** 离线缓存主数据 */
  cachedMaster?: CachedMaster | null;
  /** 自定义提交入口（离线账本）；未传时保持 api.createMovement / createMovementsBatch */
  onSubmitMovement?: (
    payload: MovementSubmitPayload
  ) => Promise<{ offlineQueued: boolean }>;
}

interface PendingCreate {
  name: string;
  resolve(material: Material | null): void;
  reject(error: unknown): void;
}

export function MovementEditor({
  request,
  api,
  canWrite,
  actorLabel,
  onClose,
  onSaved,
  onRequireLogin,
  onTimeout,
  offline = false,
  cachedMaster = null,
  onSubmitMovement
}: MovementEditorProps) {
  const toast = useToast();
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [creating, setCreating] = useState(false);

  const ensureMaterial = (name: string): Promise<Material | null> => {
    if (!canWrite) {
      return Promise.reject(new ApiError('FORBIDDEN', '当前账号没有流水录入权限，不能新建物料。'));
    }
    return new Promise<Material | null>((resolve, reject) => {
      setPendingCreate({ name, resolve, reject });
    });
  };

  const cancelCreate = () => {
    const pending = pendingCreate;
    setPendingCreate(null);
    pending?.resolve(null);
  };

  const confirmCreate = async () => {
    if (!pendingCreate || creating) {
      return;
    }
    setCreating(true);
    try {
      const created = await api.createMaterial(pendingCreate.name);
      const pending = pendingCreate;
      setPendingCreate(null);
      pending.resolve(created);
      toast.show(`已新建物料「${created.name}」`, 'success');
    } catch (error) {
      const pending = pendingCreate;
      setPendingCreate(null);
      pending.reject(asApiError(error));
    } finally {
      setCreating(false);
    }
  };

  const open = request !== null;
  const mode = request?.mode ?? 'create';
  const direction = request?.direction ?? 'in';
  const label = direction === 'in' ? '入库' : '出库';

  return (
    <>
      <Modal
        open={open}
        title={mode === 'edit' ? '编辑流水' : `新增${label}`}
        width="780px"
        formMode
        headIcon={mode === 'edit' ? 'edit' : direction === 'in' ? 'arrowIn' : 'arrowOut'}
        onClose={onClose}
        dismissible={!creating}
      >
        {request ? (
          <MovementForm
            key={`${request.mode}-${request.record?.id ?? 'new'}-${request.nonce}`}
            mode={request.mode}
            direction={request.direction}
            record={request.record ?? null}
            draft={request.draft ?? null}
            api={api}
            actorLabel={actorLabel}
            ensureMaterial={ensureMaterial}
            onSaved={onSaved}
            onCancel={onClose}
            onRequireLogin={onRequireLogin}
            onTimeout={onTimeout}
            offline={offline}
            cachedMaster={cachedMaster}
            onSubmitMovement={onSubmitMovement}
          />
        ) : null}
      </Modal>

      <Modal
        open={pendingCreate !== null}
        nested
        tone="warn"
        title={`新建物料「${pendingCreate?.name ?? ''}」？`}
        message="物料主数据里还没有这个名称。确认后按此名称新建物料，之后可直接在候选里选择。"
        details={[{ label: '物料名称', value: pendingCreate?.name ?? '' }]}
        note="物料名称就是结存分组键，名称唯一；请与工厂 Excel「商品名称」保持一致。新建物料初始结存为 0。"
        dismissible={!creating}
        onClose={cancelCreate}
        footer={
          <>
            <button type="button" className="btn" disabled={creating} onClick={cancelCreate}>
              返回修改
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={creating}
              onClick={() => void confirmCreate()}
            >
              {creating ? '新建中…' : '确认新建'}
            </button>
          </>
        }
      />
    </>
  );
}
