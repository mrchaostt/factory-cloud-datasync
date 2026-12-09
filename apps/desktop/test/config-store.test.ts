// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore, DEFAULT_API_BASE_URL, normalizeBaseUrl } from '../electron/config-store';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-config-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('ConfigStore（API_BASE_URL）', () => {
  it('无配置文件时用默认地址', () => {
    const store = new ConfigStore(path.join(tempDir(), 'config.json'));
    expect(store.get()).toEqual({ apiBaseUrl: DEFAULT_API_BASE_URL });
  });

  it('保存后读回并去掉末尾斜杠', () => {
    const file = path.join(tempDir(), 'config.json');
    const store = new ConfigStore(file);
    expect(store.save({ apiBaseUrl: 'https://example.com/api/' })).toEqual({
      apiBaseUrl: 'https://example.com/api'
    });
    expect(store.get()).toEqual({ apiBaseUrl: 'https://example.com/api' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      apiBaseUrl: 'https://example.com/api'
    });
  });

  it('拒绝非法地址', () => {
    const store = new ConfigStore(path.join(tempDir(), 'config.json'));
    expect(() => store.save({ apiBaseUrl: 'ftp://example.com' })).toThrow(/http/);
    expect(() => store.save({ apiBaseUrl: '' })).toThrow(/http/);
  });

  it('环境变量优先且不允许应用内修改', () => {
    const store = new ConfigStore(path.join(tempDir(), 'config.json'), 'http://127.0.0.1:8787');
    expect(store.get()).toEqual({ apiBaseUrl: 'http://127.0.0.1:8787' });
    expect(() => store.save({ apiBaseUrl: 'http://127.0.0.1:3000' })).toThrow(/环境变量/);
  });

  it('配置文件损坏时回落默认值', () => {
    const file = path.join(tempDir(), 'config.json');
    fs.writeFileSync(file, '{ broken json');
    expect(new ConfigStore(file).get()).toEqual({ apiBaseUrl: DEFAULT_API_BASE_URL });
  });

  it('旧开发库地址自动覆盖为当前生产默认地址', () => {
    const file = path.join(tempDir(), 'config.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        apiBaseUrl: 'https://handsome-coral-d3gfzgcs3fa4cb26c-1542663628.ap-shanghai.app.tcloudbase.com/material-api'
      })
    );
    expect(new ConfigStore(file).get()).toEqual({ apiBaseUrl: DEFAULT_API_BASE_URL });
  });

  it('地址规范化', () => {
    expect(normalizeBaseUrl('  http://127.0.0.1:3000/  ')).toBe('http://127.0.0.1:3000');
    expect(normalizeBaseUrl('https://a.example.com/gw')).toBe('https://a.example.com/gw');
    expect(normalizeBaseUrl('file:///tmp')).toBeNull();
    expect(normalizeBaseUrl('http://')).toBeNull();
    expect(normalizeBaseUrl(42)).toBeNull();
  });
});