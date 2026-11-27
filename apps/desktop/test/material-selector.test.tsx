import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Material } from '@factory-cloud-datasnyc/shared';
import { MaterialSelector } from '../src/components/MaterialSelector';
import { mkMaterial, renderWithApi, createFakeApi } from './helpers';

const PINNED = [
  mkMaterial('m-1', '钢丝2.2'),
  mkMaterial('m-2', '钢丝1.95'),
  mkMaterial('m-3', '钢丝1.6')
];

function Harness({
  search,
  onChangeText,
  onPick,
  onCreate
}: {
  search(keyword: string): Promise<Material[]>;
  onChangeText?: (text: string) => void;
  onPick?: (material: Material) => void;
  onCreate?: (keyword: string) => void;
}) {
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<Material | null>(null);
  return (
    <MaterialSelector
      value={value}
      selected={selected}
      pinned={PINNED}
      search={search}
      onChangeText={(text) => {
        setValue(text);
        onChangeText?.(text);
      }}
      onPick={(material) => {
        setValue(material.name);
        setSelected(material);
        onPick?.(material);
      }}
      onCreate={(keyword) => onCreate?.(keyword)}
    />
  );
}

function setup(search: (keyword: string) => Promise<Material[]>) {
  const api = createFakeApi();
  const onChangeText = vi.fn();
  const onPick = vi.fn();
  const onCreate = vi.fn();
  const view = renderWithApi(
    <Harness search={search} onChangeText={onChangeText} onPick={onPick} onCreate={onCreate} />,
    api
  );
  return { ...view, onChangeText, onPick, onCreate };
}

describe('MaterialSelector', () => {
  it('获焦不自动展开', () => {
    setup(async () => []);
    const input = screen.getByLabelText('物料名称');
    input.focus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('点击展开当前方向 Top10，↑↓ + 回车选中', async () => {
    const user = userEvent.setup();
    const { onPick } = setup(async () => []);
    const input = screen.getByLabelText('物料名称');
    await user.click(input);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByText('钢丝2.2')).toBeInTheDocument();
    expect(screen.getByText('钢丝1.95')).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith(PINNED[1]);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('输入后按匹配度候选替换常用候选，Esc 只关候选', async () => {
    const user = userEvent.setup();
    const search = vi.fn(async () => [mkMaterial('m-9', '钢丝2.0')]);
    setup(search);
    const input = screen.getByLabelText('物料名称');
    await user.type(input, '钢丝2.0');
    await waitFor(() => expect(search).toHaveBeenCalledWith('钢丝2.0'));
    await waitFor(() => expect(screen.getAllByText('钢丝2.0').length).toBeGreaterThan(0));
    expect(screen.queryByText('钢丝1.95')).not.toBeInTheDocument();
    expect(screen.queryByText(/新建物料/)).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('钢丝2.0');
  });

  it('无精确匹配时给出「新建物料」入口', async () => {
    const user = userEvent.setup();
    const { onCreate } = setup(async () => []);
    const input = screen.getByLabelText('物料名称');
    await user.type(input, '镀锌钢丝4.0');
    await waitFor(() => expect(screen.getByText(/新建物料「镀锌钢丝4.0」/)).toBeInTheDocument());
    await user.click(screen.getByText(/新建物料「镀锌钢丝4.0」/));
    expect(onCreate).toHaveBeenCalledWith('镀锌钢丝4.0');
    expect((input as HTMLInputElement).value).toBe('镀锌钢丝4.0');
  });

  it('选中后收起候选，再次点击可重新打开', async () => {
    const user = userEvent.setup();
    setup(async () => []);
    const input = screen.getByLabelText('物料名称');
    await user.click(input);
    await user.click(screen.getByText('钢丝1.6'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('钢丝1.6');

    await user.click(input);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});