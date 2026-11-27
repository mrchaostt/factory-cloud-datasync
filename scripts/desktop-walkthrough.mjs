import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { runCli } from './lib/cli.mjs';

/**
 * 桌面端实机走查：用 CDP 驱动真实 Electron，对指定 API 完成「登录 → 首页 → 流水 → 结存 →
 * 内联新建物料 → 新增入库 → 复核流水与结存」并逐屏截图。
 *
 * 前置：仓库根 npm install、apps/desktop 已 npm run build。
 *
 * 环境变量：
 *   WALK_API_BASE_URL  必填，被测 API 地址（写入 Electron 的 API_BASE_URL）
 *   WALK_USERNAME      必填，录入员账号
 *   WALK_PASSWORD      必填，录入员口令
 *   WALK_MATERIAL      物料名称（默认「走查物料-<日期>」，不存在时走界面内联新建）
 *   WALK_QUANTITY      入库数量（默认 10）
 *   WALK_WEIGHT        入库重量千克（默认 20）
 *   WALK_OUT_DIR       截图目录（默认 .tmp/walk）
 *   WALK_DEBUG_PORT    CDP 端口（默认 9333）
 *   WALK_CLEAR_SESSION 置 1 时先删除本地登录态，保证从登录页开始
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DESKTOP = join(ROOT, 'apps/desktop');
const require = createRequire(import.meta.url);

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function sessionFile() {
  const base =
    platform() === 'darwin'
      ? join(homedir(), 'Library/Application Support')
      : platform() === 'win32'
        ? (process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'));
  return join(base, 'FactoryMaterial', 'session.bin');
}

function setValueScript(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到元素：' + ${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((ok, fail) => {
      this.ws.addEventListener('open', () => ok());
      this.ws.addEventListener('error', () => fail(new Error('CDP WebSocket 连接失败')));
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const entry = this.pending.get(message.id);
      if (!entry) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        entry.fail(new Error(message.error.message));
      } else {
        entry.ok(message.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    const promise = new Promise((ok, fail) => this.pending.set(id, { ok, fail }));
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `页面执行失败：${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
      );
    }
    return result.result.value;
  }

  async waitFor(expression, label, timeoutMs = 20000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await this.evaluate(`Boolean(${expression})`)) {
        return;
      }
      await sleep(200);
    }
    throw new Error(`等待超时：${label}`);
  }

  async shot(dir, name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = join(dir, `${name}.png`);
    await writeFile(file, Buffer.from(data, 'base64'));
    return file;
  }

  close() {
    this.ws.close();
  }
}

async function findPageTarget(port) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
      if (page) {
        return page;
      }
    } catch {
      // 调试端口尚未就绪
    }
    await sleep(500);
  }
  throw new Error('Electron 调试端口未就绪');
}

export async function desktopWalkthrough(env = process.env, log = console.log) {
  const api = (env.WALK_API_BASE_URL ?? '').trim();
  const username = (env.WALK_USERNAME ?? '').trim();
  const password = env.WALK_PASSWORD ?? '';
  if (api === '' || username === '' || password === '') {
    throw new Error('缺少 WALK_API_BASE_URL / WALK_USERNAME / WALK_PASSWORD。');
  }
  const material = (env.WALK_MATERIAL ?? '').trim() || `走查物料-${new Date().toISOString().slice(0, 10)}`;
  const quantity = (env.WALK_QUANTITY ?? '10').trim() || '10';
  const weight = (env.WALK_WEIGHT ?? '20').trim() || '20';
  const outDir = resolve(ROOT, env.WALK_OUT_DIR ?? '.tmp/walk');
  const port = Number(env.WALK_DEBUG_PORT ?? 9333);

  if (env.WALK_CLEAR_SESSION === '1') {
    await rm(sessionFile(), { force: true });
  }
  await mkdir(outDir, { recursive: true });

  const child = spawn(require('electron'), ['.', `--remote-debugging-port=${port}`], {
    cwd: DESKTOP,
    env: { ...process.env, API_BASE_URL: api },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(`[out] ${chunk}`));
  child.stderr.on('data', (chunk) => logs.push(`[err] ${chunk}`));

  const shots = [];
  let cdp;
  try {
    const target = await findPageTarget(port);
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.waitFor(
      `document.querySelector('#login-username') || document.querySelector('.home-actions')`,
      '登录页或已登录首页',
    );
    shots.push(await cdp.shot(outDir, '01-login'));
    if (await cdp.evaluate(`Boolean(document.querySelector('#login-username'))`)) {
      const currentApi = await cdp.evaluate(
        `document.querySelector('.login-settings__body')?.textContent ?? ''`,
      );
      log(`走查 API：${currentApi.replace(/^\\s*保存当前：/, '')}`);
      await cdp.evaluate(setValueScript('#login-username', username));
      await cdp.evaluate(setValueScript('#login-password', password));
      await cdp.evaluate(`document.querySelector('form button[type="submit"]').click()`);
    } else {
      log('检测到已保存登录态，跳过登录步骤（如需从登录页开始可设 WALK_CLEAR_SESSION=1）');
    }
    await cdp.waitFor(`document.querySelector('.home-actions')`, '首页加载');
    await sleep(800);
    shots.push(await cdp.shot(outDir, '02-home'));

    await cdp.evaluate(
      `[...document.querySelectorAll('.nav-item')].find((el) => el.textContent.trim() === '流水').click()`,
    );
    await cdp.waitFor(`document.querySelector('.page-title')?.textContent === '流水'`, '流水页');
    await sleep(1000);
    shots.push(await cdp.shot(outDir, '03-movements'));

    await cdp.evaluate(
      `[...document.querySelectorAll('.nav-item')].find((el) => el.textContent.trim() === '结存').click()`,
    );
    await cdp.waitFor(`document.querySelector('.page-title')?.textContent === '结存'`, '结存页');
    await sleep(1500);
    shots.push(await cdp.shot(outDir, '04-stock'));

    await cdp.evaluate(
      `[...document.querySelectorAll('.nav-item')].find((el) => el.textContent.trim() === '首页').click()`,
    );
    await cdp.waitFor(`document.querySelector('.home-actions')`, '回到首页');
    await cdp.evaluate(
      `[...document.querySelectorAll('.home-actions .btn')].find((el) => el.textContent.includes('新增入库')).click()`,
    );
    await cdp.waitFor(`document.querySelector('#movement-quantity')`, '录入弹窗');
    await sleep(300);
    shots.push(await cdp.shot(outDir, '05-editor-empty'));

    await cdp.evaluate(setValueScript('input[aria-label="物料名称"]', material));
    await sleep(700);
    if (await cdp.evaluate(`Boolean(document.querySelector('.ms__create'))`)) {
      await cdp.evaluate(`document.querySelector('.ms__create').click()`);
      await cdp.waitFor(
        `[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === '确认新建')`,
        '新建物料确认弹窗',
      );
      shots.push(await cdp.shot(outDir, '05b-create-material-confirm'));
      await cdp.evaluate(
        `[...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '确认新建').click()`,
      );
      await cdp.waitFor(
        `![...document.querySelectorAll('button')].some((el) => el.textContent.trim() === '确认新建')`,
        '新建物料确认弹窗关闭',
      );
      await sleep(800);
      log(`内联新建物料：${material}`);
    } else {
      await cdp.evaluate(
        `(() => {
          const option = [...document.querySelectorAll('.ms__item .ms__name')].find((el) => el.textContent.trim() === ${JSON.stringify(material)});
          if (!option) throw new Error('物料候选里既没有新建入口也没有精确匹配');
          option.parentElement.click();
          return true;
        })()`,
      );
      await sleep(300);
    }

    const selected = await cdp.evaluate(`document.querySelector('input[aria-label="物料名称"]').value`);
    if (selected.trim() !== material) {
      throw new Error(`物料未选中，输入框当前值：${selected}`);
    }

    await cdp.evaluate(setValueScript('#movement-quantity', quantity));
    await cdp.evaluate(setValueScript('#movement-weight', weight));
    await sleep(200);
    shots.push(await cdp.shot(outDir, '06-editor-filled'));

    await cdp.evaluate(
      `document.querySelector('.modal button[type="submit"], form button[type="submit"]').click()`,
    );
    await cdp.waitFor(`!document.querySelector('#movement-quantity')`, '录入弹窗关闭（保存成功）');
    await sleep(1500);
    shots.push(await cdp.shot(outDir, '07-after-save'));

    await cdp.evaluate(
      `[...document.querySelectorAll('.nav-item')].find((el) => el.textContent.trim() === '流水').click()`,
    );
    await cdp.waitFor(`document.querySelector('.page-title')?.textContent === '流水'`, '流水页');
    await sleep(800);
    await cdp.evaluate(setValueScript('input[aria-label="搜索关键字"]', material));
    await cdp.evaluate(
      `[...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '查询').click()`,
    );
    await sleep(1500);
    const movementRow = await cdp.evaluate(
      `(() => {
        const row = [...document.querySelectorAll('table tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(material)}));
        return row ? row.textContent.replace(/\\s+/g, ' ').trim() : null;
      })()`,
    );
    shots.push(await cdp.shot(outDir, '08-movements-after-save'));

    await cdp.evaluate(
      `[...document.querySelectorAll('.nav-item')].find((el) => el.textContent.trim() === '结存').click()`,
    );
    await cdp.waitFor(`document.querySelector('.page-title')?.textContent === '结存'`, '结存页');
    await sleep(800);
    await cdp.evaluate(setValueScript('input[aria-label="搜索关键字"]', material));
    await cdp.evaluate(
      `[...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '查询').click()`,
    );
    await sleep(1800);
    const stockRow = await cdp.evaluate(
      `(() => {
        const row = [...document.querySelectorAll('table tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(material)}));
        return row ? row.textContent.replace(/\\s+/g, ' ').trim() : null;
      })()`,
    );
    shots.push(await cdp.shot(outDir, '09-stock-after-save'));

    const result = { api, material, movementRow, stockRow, screenshots: shots };
    if (movementRow === null || stockRow === null) {
      result.ok = false;
    } else {
      result.ok = true;
    }
    return result;
  } catch (error) {
    if (logs.length > 0) {
      log(logs.join(''));
    }
    throw error;
  } finally {
    cdp?.close();
    child.kill('SIGTERM');
    await sleep(500);
  }
}

async function main() {
  const result = await desktopWalkthrough(process.env, console.log);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    throw new Error('流水或结存页未查到本次新增记录。');
  }
}

runCli(import.meta.url, 'desktop-walkthrough', main);