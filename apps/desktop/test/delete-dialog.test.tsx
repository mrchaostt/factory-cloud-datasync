import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { DeleteDialog } from '../src/components/DeleteDialog';
import { ToastProvider } from '../src/components/Toast';
import { createFakeApi, mkMovement, mkPage, mkStockRow, noop } from './helpers';

describe('DeleteDialog', () => {
  it('物料改名后按 materialId 命中结存行，并展示创建人姓名', async () => {
    const record = mkMovement({
      id: 'mv-del',
      direction: 'in',
      materialId: 'm-1',
      materialName: '钢丝2.0',
      quantity: '2.000',
      weightKg: '0.500',
      createdBy: 'u-other',
      createdByName: '赵六'
    });
    const api = createFakeApi({
      listStock: vi.fn(async () =>
        mkPage([
          mkStockRow({
            materialId: 'm-1',
            materialName: '钢丝2.0（新名）',
            balanceQty: '5.000',
            balanceWeight: '0.750'
          })
        ])
      )
    });
    render(
      <ToastProvider>
        <DeleteDialog
          record={record}
          api={api}
          actorLabel={(id) => id}
          onClose={noop}
          onDeleted={noop}
          onRequireLogin={noop}
          onTimeout={noop}
        />
      </ToastProvider>
    );

    await waitFor(() => expect(screen.getByText('3 件 / 0.250 吨')).toBeInTheDocument());
    expect(screen.getByText('2 件')).toBeInTheDocument();
    expect(screen.getByText('赵六')).toBeInTheDocument();
    expect(screen.queryByText('u-other')).not.toBeInTheDocument();
  });
});