import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { LoginPage } from '../src/pages/LoginPage';

describe('LoginPage', () => {
  it('不使用演示账号预填，登录后回调用户名密码', async () => {
    const onLogin = vi.fn(async () => {});
    render(
      <LoginPage
        baseUrl="http://127.0.0.1:3000"
        onLogin={onLogin}
        onSaveBaseUrl={vi.fn(async () => ({ ok: true }))}
      />
    );
    const username = screen.getByLabelText('用户名') as HTMLInputElement;
    const password = screen.getByLabelText('密码') as HTMLInputElement;
    expect(username.value).toBe('');
    expect(password.value).toBe('');

    const user = userEvent.setup();
    await user.type(username, 'editor01');
    await user.type(password, 'demo1234');
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(onLogin).toHaveBeenCalledWith('editor01', 'demo1234');
  });

  it('空表单与登录失败给出明确提示', async () => {
    const onLogin = vi.fn(async () => {
      throw new ApiError('UNAUTHORIZED', '用户名或密码不正确。');
    });
    render(
      <LoginPage
        baseUrl="http://127.0.0.1:3000"
        onLogin={onLogin}
        onSaveBaseUrl={vi.fn(async () => ({ ok: true }))}
      />
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(screen.getByText('请输入用户名和密码。')).toBeInTheDocument();

    await user.type(screen.getByLabelText('用户名'), 'editor01');
    await user.type(screen.getByLabelText('密码'), 'wrong');
    await user.click(screen.getByRole('button', { name: '登录' }));
    await waitFor(() => expect(screen.getByText('用户名或密码不正确。')).toBeInTheDocument());
  });

  it('连接设置可保存 API 地址并回显结果', async () => {
    const onSaveBaseUrl = vi.fn(async () => ({ ok: true }));
    render(
      <LoginPage
        baseUrl="http://127.0.0.1:3000"
        onLogin={vi.fn(async () => {})}
        onSaveBaseUrl={onSaveBaseUrl}
      />
    );
    const user = userEvent.setup();
    const input = screen.getByLabelText('API 地址') as HTMLInputElement;
    await user.clear(input);
    await user.type(input, 'http://127.0.0.1:8787');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(onSaveBaseUrl).toHaveBeenCalledWith('http://127.0.0.1:8787');
    await screen.findByText('已保存，后续登录与请求都会使用该地址。');
  });

  it('保存失败时展示服务端提示', async () => {
    render(
      <LoginPage
        baseUrl="http://127.0.0.1:3000"
        onLogin={vi.fn(async () => {})}
        onSaveBaseUrl={vi.fn(async () => ({ ok: false, message: '当前 API 地址由环境变量指定。' }))}
      />
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('当前 API 地址由环境变量指定。');
  });
});