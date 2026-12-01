import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Worker } from '@factory-cloud-datasnyc/shared';
import { WorkerSelector } from '../src/components/WorkerSelector';
import { createFakeApi, mkWorker, renderWithApi } from './helpers';

function Harness({
  search,
  onPick,
  onCreate
}: {
  search(keyword: string): Promise<Worker[]>;
  onPick?: (worker: Worker) => void;
  onCreate?: (keyword: string) => void;
}) {
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<Worker | null>(null);
  return (
    <WorkerSelector
      value={value}
      selected={selected}
      search={search}
      onChangeText={setValue}
      onPick={(worker) => {
        setValue(worker.name);
        setSelected(worker);
        onPick?.(worker);
      }}
      onCreate={(keyword) => onCreate?.(keyword)}
    />
  );
}

function setup(search: (keyword: string) => Promise<Worker[]>) {
  const api = createFakeApi();
  const onPick = vi.fn();
  const onCreate = vi.fn();
  renderWithApi(<Harness search={search} onPick={onPick} onCreate={onCreate} />, api);
  return { onPick, onCreate };
}

describe('WorkerSelector', () => {
  it('输入姓名实时搜索并选中，候选收起且输入框显示姓名', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [mkWorker('w-1', '张三')]);
    const { onPick } = setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.click(input);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.type(input, '张');
    await waitFor(() => expect(search).toHaveBeenCalledWith('张'));
    const option = await screen.findByRole('option', { name: '张三' });
    await user.click(option);

    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'w-1', name: '张三' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('张三');
  });

  it('同名工人显示创建时间与短编号，便于人工区分', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [
      mkWorker('w-aaaa', '张三', { createdAt: '2026-11-20T02:00:00.000Z' }),
      mkWorker('w-bbbb', '张三', { createdAt: '2026-11-25T03:00:00.000Z' })
    ]);
    setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.type(input, '张三');
    await waitFor(() => expect(screen.getAllByText('张三').length).toBeGreaterThan(1));
    expect(screen.getByText(/#w-aa/)).toBeInTheDocument();
    expect(screen.getByText(/#w-bb/)).toBeInTheDocument();
    expect(screen.getAllByText(/创建于/).length).toBe(2);
  });

  it('未选中时始终提供新建入口（已有同名工人也允许新建）', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [mkWorker('w-1', '张三')]);
    const { onCreate } = setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.type(input, '张三');
    const create = await screen.findByRole('option', { name: /新建工人「张三」/ });
    expect(create).toBeInTheDocument();
    await user.click(create);
    expect(onCreate).toHaveBeenCalledWith('张三');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('快捷键 ↑↓ + 回车选中第一个候选', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [mkWorker('w-1', '张三'), mkWorker('w-2', '李四')]);
    const { onPick } = setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.type(input, 'a');
    await waitFor(() => expect(search).toHaveBeenCalled());
    await screen.findByRole('option', { name: '张三' });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'w-1' }));
  });

  it('候选项有电话时一并展示电话号码', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [mkWorker('w-1', '张三', { phone: '13800138000' })]);
    setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.type(input, '138');
    expect(await screen.findByText('13800138000')).toBeInTheDocument();
  });

  it('搜索防抖尚未返回时，不展示新建项且按回车不误建工人', async () => {
    const user = userEvent.setup();
    const search = vi.fn(() => new Promise<Worker[]>(() => undefined));
    const { onCreate } = setup(search);
    const input = screen.getByLabelText('工人姓名');
    await user.type(input, '张三');
    expect(screen.queryByRole('option', { name: /新建工人/ })).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('已选中工人后再次点击输入框，按空关键字展开全部在厂工人', async () => {
    const user = userEvent.setup();
    const w1 = mkWorker('w-1', '张三');
    const w2 = mkWorker('w-2', '李四');
    const search = vi.fn(async (kw: string) =>
      kw ? [w1, w2].filter((w) => w.name.includes(kw)) : [w1, w2]
    );
    render(
      <WorkerSelector
        value="张三"
        selected={w1}
        search={search}
        onChangeText={() => undefined}
        onPick={() => undefined}
        onCreate={() => undefined}
      />
    );
    await user.click(screen.getByLabelText('工人姓名'));
    await waitFor(() => expect(search).toHaveBeenCalledWith(''));
    expect(await screen.findByRole('option', { name: '张三' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '李四' })).toBeInTheDocument();
  });
});
