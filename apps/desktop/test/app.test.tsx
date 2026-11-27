import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { DesktopBridge } from '../electron/bridge';
import { App } from '../src/App';
import { SECURE_STORAGE_NOTICE } from '../src/lib/bridge';
import {
  EDITOR_USER,
  createFakeApi,
  mkLoginResult,
  mkMaterial,
  mkMovement,
  mkPage,
  mkStats,
  mkStockRow
} from './helpers';

function mkBridge(overrides: Partial<DesktopBridge> = {}): DesktopBridge {
  return Object.assign(
    {
      loadSession: vi.fn(async () => ({ session: null, encryptionAvailable: true })),
      saveSession: vi.fn(async () => ({ persisted: true, encryptionAvailable: true })),
      clearSession: vi.fn(async () => undefined),
      getConfig: vi.fn(async () => ({ apiBaseUrl: 'http://127.0.0.1:3000' })),
      setConfig: vi.fn(async (patch: { apiBaseUrl?: string }) => ({
        ok: true,
        config: { apiBaseUrl: patch.apiBaseUrl ?? 'http://127.0.0.1:3000' }
      }))
    } satisfies DesktopBridge,
    overrides
  );
}

const MAT = mkMaterial('m-1', '钢丝2.0');

async function login(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('用户名'), 'editor01');
  await user.type(screen.getByLabelText('密码'), 'demo1234');
  await user.click(screen.getByRole('button', { name: '登录' }));
}

describe('App', () => {
  it('登录 → 首页统计；安全存储不可用时提示仅内存保存', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      saveSession: vi.fn(async () => ({ persisted: false, encryptionAvailable: false }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);

    expect(await screen.findByText('513.000')).toBeInTheDocument();
    expect(bridge.saveSession).toHaveBeenCalledWith({ token: 'token-1', user: EDITOR_USER });
    expect(await screen.findByText(SECURE_STORAGE_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument();
  });

  it('已保存会话直接进入首页；加密不可用时同样提示', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: EDITOR_USER },
        encryptionAvailable: false
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);
    expect(await screen.findByText('513.000')).toBeInTheDocument();
    expect(screen.getByText(SECURE_STORAGE_NOTICE)).toBeInTheDocument();
    expect(api.setToken).toHaveBeenCalledWith('saved-token');
  });

  it('退出登录会清空安全存储并回到登录页', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: EDITOR_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);
    const user = userEvent.setup();
    await screen.findByText('513.000');
    await user.click(screen.getByRole('button', { name: '退出登录' }));
    expect(bridge.clearSession).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '登录' })).toBeInTheDocument();
  });

  it('读请求 401 重新登录后回到原页面', async () => {
    const listMovements = vi
      .fn()
      .mockResolvedValueOnce(mkPage([mkMovement()], 1, 20, 1))
      .mockRejectedValueOnce(new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。'))
      .mockResolvedValue(mkPage([mkMovement()], 1, 20, 1));
    const api = createFakeApi({
      statsToday: vi.fn(async () => mkStats()),
      listMovements
    });
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513.000');
    await user.click(screen.getByRole('button', { name: '流水' }));
    await screen.findByText('钢丝2.0');

    await user.click(screen.getByRole('button', { name: /刷新/ }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    await login(user);

    await waitFor(() => expect(listMovements).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('heading', { name: '流水' })).toBeInTheDocument();
    expect(await screen.findByText('钢丝2.0')).toBeInTheDocument();
  });

  it('401 后重新登录会恢复刚才的表单内容', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult()),
      statsToday: vi.fn(async () => mkStats()),
      listMovements: vi.fn(async () => mkPage([mkMovement()], 1, 20, 1)),
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const bridge = mkBridge();
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513.000');

    await user.click(screen.getByRole('button', { name: '流水' }));
    await user.click(await screen.findByRole('button', { name: /新增出库/ }));
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await user.type(screen.getByLabelText('出库数量'), '3');
    await user.type(screen.getByLabelText('出库重量'), '0.6');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    expect(await screen.findByText('登录已过期，请重新登录。登录后会回到刚才的表单。')).toBeInTheDocument();

    await login(user);
    const dialog = await screen.findByRole('dialog', { name: '新增出库' });
    expect(dialog).toBeInTheDocument();
    await waitFor(() =>
      expect((screen.getByLabelText('物料名称') as HTMLInputElement).value).toBe('钢丝2.0')
    );
    expect((screen.getByLabelText('出库数量') as HTMLInputElement).value).toBe('3.000');
    expect((screen.getByLabelText('出库重量') as HTMLInputElement).value).toBe('0.600');
  });
});