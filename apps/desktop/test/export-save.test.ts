// @vitest-environment node
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { ManagerVerifyFetch, SaveExportDialogOptions, SaveExportDeps } from '../electron/export-save';
import {
  detectRequiresManagerFromWorkbook,
  MainSessionTracker,
  MANAGER_EXPORT_DENIED,
  MANAGER_EXPORT_REVOKED,
  MOVEMENT_DETAIL_SHEET_NAMES,
  parseWorkbookSheetNames,
  readZipEntryUtf8,
  saveExportWithPermission,
  verifyManagerRoleFromServer
} from '../electron/export-save';

// ---------------------------------------------------------------------------
// 构造最小 ZIP：测试用真实字节验证主进程独立识别工作簿种类
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    value = CRC_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

interface ZipInput {
  name: string;
  text: string;
  /** false 时按「存储」（压缩方式 0）写入，覆盖 method 0 的读取分支 */
  deflate?: boolean;
}

function buildZip(entries: ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const source = Buffer.from(entry.text, 'utf8');
    const method = entry.deflate === false ? 0 : 8;
    const compressed = method === 0 ? source : deflateRawSync(source);
    const crc = crc32(source);

    const local = Buffer.alloc(30 + name.length + compressed.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(source.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    compressed.copy(local, 30 + name.length);
    locals.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(source.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

/** 与 shared 生成的 xl/workbook.xml 同构：带 workbookPr / calcPr 兄弟元素与 r 命名空间 */
function workbookXml(sheetNames: string[]): string {
  const sheets = sheetNames
    .map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr/>
<sheets>${sheets}</sheets>
<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>
</workbook>`;
}

/** 流水表明细（可导出）：工作表名与顺序必须与 shared 的 DETAIL_SHEET_NAMES 完全一致 */
function detailXlsx(options: { deflate?: boolean } = {}): Buffer {
  return buildZip([
    { name: 'xl/workbook.xml', text: workbookXml([...MOVEMENT_DETAIL_SHEET_NAMES]), ...options },
    { name: 'xl/sharedStrings.xml', text: '<sst/>', ...options }
  ]);
}

/** 职工产量表（仅管理角色）：首个表就是产量汇总 */
function workersXlsx(): Buffer {
  return buildZip([
    { name: 'xl/workbook.xml', text: workbookXml(['产量汇总', '张三']), deflate: false },
    { name: 'xl/sharedStrings.xml', text: '<sst/>' }
  ]);
}

function base64Of(bytes: Buffer): string {
  return bytes.toString('base64');
}

interface Harness {
  deps: SaveExportDeps;
  verifyManager: ReturnType<typeof vi.fn>;
  writeFile: ReturnType<typeof vi.fn>;
  showSaveDialog: ReturnType<typeof vi.fn>;
  /** 模拟用户在对话框停留期间的会话变化，再放行对话框 */
  openDialog: (duringDialog?: () => void) => Promise<void>;
}

function harness(options: {
  /** 依次返回的校验结果；缺省恒为 true */
  verifyResults?: boolean[];
  verifyImpl?: () => Promise<boolean>;
} = {}): Harness {
  const results = [...(options.verifyResults ?? [])];
  const verifyManager = vi.fn(
    options.verifyImpl ??
      (async () => (results.length > 0 ? (results.shift() as boolean) : true))
  );
  const writeFile = vi.fn(async (filePath: string) => ({
    filePath,
    fileName: filePath.split('/').pop() ?? 'x.xlsx',
    renamed: false
  }));
  let pending: Array<(next: { canceled: boolean; filePath?: string }) => void> = [];

  const showSaveDialog = vi.fn(
    (_options: SaveExportDialogOptions) =>
      new Promise<{ canceled: boolean; filePath?: string }>((resolve) => {
        pending.push(resolve);
      })
  );

  const deps: SaveExportDeps = {
    verifyManager,
    defaultDirectory: () => '/tmp/exports',
    showSaveDialog,
    writeFile
  };

  const openDialog = async (duringDialog?: () => void): Promise<void> => {
    // 等对话框真正弹出（showSaveDialog 被调用）后再放进「用户操作」
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    duringDialog?.();
    const resolve = pending.shift();
    pending = [];
    resolve?.({ canceled: false, filePath: '/tmp/exports/职工产量统计.xlsx' });
  };

  return { deps, verifyManager, writeFile, showSaveDialog, openDialog };
}

describe('ZIP 读取与工作簿种类识别（独立于渲染进程传参）', () => {
  it('能从 deflate 与 stored 两种条目的真实 XLSX 字节里读出 xl/workbook.xml', () => {
    for (const deflate of [true, false]) {
      const bytes = detailXlsx({ deflate });
      const xml = readZipEntryUtf8(bytes, 'xl/workbook.xml');
      expect(xml).toContain('name="出入库汇总"');
      expect(readZipEntryUtf8(bytes, 'xl/missing.xml')).toBeNull();
    }
  });

  it('畸形 / 越界字节返回 null，不会抛出也不会越界读取', () => {
    expect(readZipEntryUtf8(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'xl/workbook.xml')).toBeNull();
    const truncated = detailXlsx().subarray(0, 40);
    expect(readZipEntryUtf8(truncated, 'xl/workbook.xml')).toBeNull();
  });

  it('流水表明细不需要管理角色；产量表 / 无法识别的工作簿一律要求', () => {
    expect(detectRequiresManagerFromWorkbook(detailXlsx())).toBe(false);
    expect(detectRequiresManagerFromWorkbook(workersXlsx())).toBe(true);
    // 缺 xl/workbook.xml：无法证明是流水表 → fail-closed
    expect(
      detectRequiresManagerFromWorkbook(
        buildZip([{ name: 'xl/other.xml', text: '<x/>' }])
      )
    ).toBe(true);
    // 根本不是 ZIP
    expect(detectRequiresManagerFromWorkbook(Buffer.from('not a zip'))).toBe(true);
  });
});

describe('xl/workbook.xml 结构白名单解析（伪造结构一律 fail-closed）', () => {
  /** 用给定 XML 原文构造只含 workbook.xml 的 ZIP */
  function workbookZipWith(xml: string): Buffer {
    return buildZip([{ name: 'xl/workbook.xml', text: xml, deflate: false }]);
  }

  const sheetElements = MOVEMENT_DETAIL_SHEET_NAMES.map(
    (name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`
  ).join('');

  it('自家流水明细结构能解出完整工作表名列表', () => {
    const xml = workbookXml([...MOVEMENT_DETAIL_SHEET_NAMES]);
    expect(parseWorkbookSheetNames(xml)).toEqual([...MOVEMENT_DETAIL_SHEET_NAMES]);
    expect(parseWorkbookSheetNames(`\uFEFF${xml}\n`)).toEqual([...MOVEMENT_DETAIL_SHEET_NAMES]);
    // 无 XML 声明也能解析
    expect(
      parseWorkbookSheetNames(
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets>${sheetElements}</sheets></workbook>`
      )
    ).toEqual([...MOVEMENT_DETAIL_SHEET_NAMES]);
  });

  it('注释 / CDATA / DOCTYPE 中的表名不参与识别', () => {
    const inComment = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><!-- ${sheetElements} --><sheets>${sheetElements}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(inComment)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(inComment))).toBe(true);

    const inCdata = `<workbook><sheets><![CDATA[<sheet name="出入库汇总"/>]]></sheets></workbook>`;
    expect(parseWorkbookSheetNames(inCdata)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(inCdata))).toBe(true);

    const withDoctype = `<!DOCTYPE workbook [<!ENTITY x "y">]><workbook><sheets>${sheetElements}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(withDoctype)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(withDoctype))).toBe(true);
  });

  it('表名出现在 <sheets> 之外（游离 <sheet> / 其它元素属性）同样不认', () => {
    const straySheet = `<workbook><sheets>${sheetElements}</sheets><sheet name="出入库汇总"/></workbook>`;
    expect(parseWorkbookSheetNames(straySheet)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(straySheet))).toBe(true);

    // <sheets> 里混入非 <sheet> 标签（哪怕它带 name 属性）也直接判为畸形
    const nonSheetChild = `<workbook><sheets>${sheetElements}<decoy name="明细表"/></sheets></workbook>`;
    expect(parseWorkbookSheetNames(nonSheetChild)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(nonSheetChild))).toBe(true);
  });

  it('多出 / 缺少 <sheet>、多个 <sheets>、未闭合根元素全部 fail-closed', () => {
    const extraSheet = `<workbook><sheets>${sheetElements}<sheet name="产量汇总"/></sheets></workbook>`;
    // 结构仍可解析（11 个表），但不在白名单里 → 依然要求管理角色
    expect(parseWorkbookSheetNames(extraSheet)).toHaveLength(MOVEMENT_DETAIL_SHEET_NAMES.length + 1);
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(extraSheet))).toBe(true);

    const missingSheet = `<workbook><sheets>${MOVEMENT_DETAIL_SHEET_NAMES.slice(0, -1)
      .map((name, index) => `<sheet name="${name}" sheetId="${index + 1}"/>`)
      .join('')}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(missingSheet)).toHaveLength(MOVEMENT_DETAIL_SHEET_NAMES.length - 1);
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(missingSheet))).toBe(true);

    const twoSheetsBlocks = `<workbook><sheets>${sheetElements}</sheets><sheets/></workbook>`;
    expect(parseWorkbookSheetNames(twoSheetsBlocks)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(twoSheetsBlocks))).toBe(true);

    const unclosedRoot = `<workbook><sheets>${sheetElements}</sheets>`;
    expect(parseWorkbookSheetNames(unclosedRoot)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(unclosedRoot))).toBe(true);

    const trailingJunk = `<workbook><sheets>${sheetElements}</sheets></workbook><workbook/>`;
    expect(parseWorkbookSheetNames(trailingJunk)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(workbookZipWith(trailingJunk))).toBe(true);
  });

  it('属性写坏、name 缺失或为空、sheet 不是自闭合都 fail-closed', () => {
    const brokenAttr = `<workbook><sheets><sheet name="主页" broken/><sheet name="说明"/></sheets></workbook>`;
    expect(parseWorkbookSheetNames(brokenAttr)).toBeNull();

    const missingName = `<workbook><sheets><sheet sheetId="1"/></sheets></workbook>`;
    expect(parseWorkbookSheetNames(missingName)).toBeNull();

    const emptyName = `<workbook><sheets><sheet name="" sheetId="1"/></sheets></workbook>`;
    expect(parseWorkbookSheetNames(emptyName)).toBeNull();

    const nestedTag = `<workbook><sheets><sheet name="主页"><child/></sheet></sheets></workbook>`;
    expect(parseWorkbookSheetNames(nestedTag)).toBeNull();

    const notSelfClosing = `<workbook><sheets><sheet name="主页" sheetId="1"></sheet></sheets></workbook>`;
    expect(parseWorkbookSheetNames(notSelfClosing)).toBeNull();

    const strayText = `<workbook><sheets>oops<sheet name="主页"/></sheets></workbook>`;
    expect(parseWorkbookSheetNames(strayText)).toBeNull();

    for (const xml of [brokenAttr, missingName, emptyName, nestedTag, notSelfClosing, strayText]) {
      expect(detectRequiresManagerFromWorkbook(workbookZipWith(xml))).toBe(true);
    }
  });

  it('伪造结构的工作簿在落盘前依然强制校验管理角色', async () => {
    const forked = workbookZipWith(
      `<workbook><!-- <sheet name="出入库汇总"/><sheet name="明细表"/> --><sheets>${sheetElements}</sheets><sheet name="明细表"/></workbook>`
    );
    const h = harness({ verifyResults: [false] });
    await expect(
      saveExportWithPermission({ fileName: '简易出入库表.xlsx', base64: base64Of(forked) }, h.deps)
    ).resolves.toEqual({ saved: false, canceled: false, message: MANAGER_EXPORT_DENIED });
    expect(h.verifyManager).toHaveBeenCalledTimes(1);
    expect(h.showSaveDialog).not.toHaveBeenCalled();
    expect(h.writeFile).not.toHaveBeenCalled();
  });
});

describe('verifyManagerRoleFromServer（主进程直接问服务端）', () => {
  const fetchReturning = (ok: boolean, status: number, body: unknown) =>
    vi.fn(async () => ({
      ok,
      status,
      json: async () => body
    }));

  it('boss / admin 返回 true；logger 返回 false', async () => {
    for (const role of ['boss', 'admin']) {
      const fetchImpl = fetchReturning(true, 200, { data: { role } });
      await expect(
        verifyManagerRoleFromServer('token-1', 'https://api.example.com/material-api/', fetchImpl)
      ).resolves.toBe(true);
    }
    const loggerFetch = fetchReturning(true, 200, { data: { role: 'logger' } });
    await expect(
      verifyManagerRoleFromServer('token-1', 'https://api.example.com', loggerFetch)
    ).resolves.toBe(false);
  });

  it('请求地址与请求头符合契约（去掉结尾斜杠、带 Bearer 与桌面端标识）', async () => {
    const fetchImpl = fetchReturning(true, 200, { data: { role: 'admin' } });
    await verifyManagerRoleFromServer('token-abc', 'https://api.example.com/material-api///', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      { method: string; headers: Record<string, string>; signal: AbortSignal }
    ];
    expect(url).toBe('https://api.example.com/material-api/auth/me');
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer token-abc');
    expect(init.headers['X-Client-Type']).toBe('desktop');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('401 / 403 / 网络异常 / 解析异常 / 缺 token / 缺地址 全部返回 false（fail-closed）', async () => {
    for (const status of [401, 403, 500]) {
      await expect(
        verifyManagerRoleFromServer('token-1', 'https://api.example.com', fetchReturning(false, status, {}))
      ).resolves.toBe(false);
    }
    await expect(
      verifyManagerRoleFromServer(
        'token-1',
        'https://api.example.com',
        vi.fn(async () => {
          throw new Error('network down');
        })
      )
    ).resolves.toBe(false);
    await expect(
      verifyManagerRoleFromServer(
        'token-1',
        'https://api.example.com',
        vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new Error('bad json');
          }
        }))
      )
    ).resolves.toBe(false);
    const fetchImpl = fetchReturning(true, 200, { data: {} });
    await expect(verifyManagerRoleFromServer(null, 'https://api.example.com', fetchImpl)).resolves.toBe(false);
    await expect(verifyManagerRoleFromServer('token-1', '', fetchImpl)).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('主进程 export:save 权限校验（职工产量导出）', () => {
  it('流水表明细（真实 XLSX 字节）无需校验管理角色，录入员也能保存', async () => {
    const h = harness({ verifyImpl: async () => false });
    const saving = saveExportWithPermission(
      { fileName: '简易出入库表.xlsx', base64: base64Of(detailXlsx()) },
      h.deps
    );
    await h.openDialog();
    await expect(saving).resolves.toMatchObject({ saved: true });
    expect(h.verifyManager).not.toHaveBeenCalled();
    expect(h.writeFile).toHaveBeenCalledTimes(1);
  });

  it('产量表即使渲染进程省略 requireManager，也会在对话框前后各校验一次', async () => {
    const h = harness({ verifyResults: [true, true] });
    const saving = saveExportWithPermission(
      { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()) },
      h.deps
    );
    await h.openDialog();
    await expect(saving).resolves.toMatchObject({ saved: true });
    expect(h.verifyManager).toHaveBeenCalledTimes(2);
    expect(h.writeFile).toHaveBeenCalledTimes(1);
  });

  it('产量表校验不通过时在弹出另存对话框前就被拒绝，且不写盘', async () => {
    const h = harness({ verifyResults: [false] });
    await expect(
      saveExportWithPermission(
        { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()) },
        h.deps
      )
    ).resolves.toEqual({ saved: false, canceled: false, message: MANAGER_EXPORT_DENIED });
    expect(h.showSaveDialog).not.toHaveBeenCalled();
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it('渲染进程显式 requireManager 只能变严：流水表声明后同样校验管理角色', async () => {
    const h = harness({ verifyResults: [false] });
    await expect(
      saveExportWithPermission(
        { fileName: '简易出入库表.xlsx', base64: base64Of(detailXlsx()), requireManager: true },
        h.deps
      )
    ).resolves.toEqual({ saved: false, canceled: false, message: MANAGER_EXPORT_DENIED });
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it('对话框打开期间角色被收回：文件绝不落盘', async () => {
    const h = harness({ verifyResults: [true, false] });
    const saving = saveExportWithPermission(
      { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()) },
      h.deps
    );
    await h.openDialog();

    await expect(saving).resolves.toEqual({
      saved: false,
      canceled: false,
      message: MANAGER_EXPORT_REVOKED
    });
    expect(h.verifyManager).toHaveBeenCalledTimes(2);
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it('对话框打开期间登出（服务端校验返回 false）：文件绝不落盘', async () => {
    const h = harness({
      verifyImpl: (() => {
        let call = 0;
        return async () => {
          call += 1;
          return call === 1;
        };
      })()
    });
    const saving = saveExportWithPermission(
      { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()), requireManager: true },
      h.deps
    );
    await h.openDialog();
    await expect(saving).resolves.toMatchObject({ saved: false, message: MANAGER_EXPORT_REVOKED });
    expect(h.writeFile).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 主进程会话追踪：校验目标绑定登录地址，且结果必须属于当前会话
// ---------------------------------------------------------------------------

/** 可控的 /auth/me 响应：调用方决定何时 resolve，用来制造「请求在途」窗口 */
function deferredManagerFetch(body: unknown = { data: { role: 'boss' } }) {
  const calls: Array<{ url: string; resolve: () => void; reject: () => void }> = [];
  const fetchImpl = vi.fn(
    (url: string) =>
      new Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>((resolve, reject) => {
        calls.push({
          url,
          resolve: () => resolve({ ok: true, status: 200, json: async () => body }),
          reject: () => reject(new Error('network down'))
        });
      })
  );
  return { fetchImpl, calls };
}

describe('MainSessionTracker（会话绑定与在途校验）', () => {
  it('登录后再改 apiBaseUrl（甚至同 token 重新 bindSession）仍只向登录时的地址校验', async () => {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com/material-api');

    // 渲染进程通过 config:set 改地址后，又因刷新 displayName 重新保存同一 token
    tracker.bindSession('token-1', 'https://attacker.example.com');

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://login.example.com/material-api/auth/me');
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(true);
  });

  it('换 token 重新登录时绑定新的登录地址', async () => {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com');
    tracker.bindSession('token-2', 'https://other.example.com');

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    expect(calls[0]!.url).toBe('https://other.example.com/auth/me');
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(true);
  });

  it('未登录 / 已登出时直接返回 false，且不发起请求', async () => {
    const tracker = new MainSessionTracker();
    const fetchImpl = vi.fn();
    await expect(tracker.verifyManager(fetchImpl as never)).resolves.toBe(false);

    tracker.bindSession('token-1', 'https://login.example.com');
    tracker.clearSession();
    await expect(tracker.verifyManager(fetchImpl as never)).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('在途 /auth/me 期间登出：即便旧请求返回 boss 也判为 false', async () => {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com');

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    expect(calls).toHaveLength(1);
    tracker.clearSession();
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(false);
  });

  it('在途 /auth/me 期间换成另一个会话：旧请求结果一律作废', async () => {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com');

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    tracker.bindSession('token-2', 'https://login.example.com');
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(false);
  });

  it('在途期间登出再登回同一 token：代次已变，仍判为 false', async () => {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com');

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    tracker.clearSession();
    tracker.bindSession('token-1', 'https://login.example.com');
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(false);
  });

  it('异步 session:load / session:save 期间被 clearSession 中断：迟到的 commitSession 不会复活旧会话', async () => {
    const tracker = new MainSessionTracker();
    const opSeq = tracker.beginSessionOp();
    // 模拟 await 期间渲染进程触发了 session:clear
    tracker.clearSession();
    expect(tracker.commitSession(opSeq, 'stale-token', 'https://login.example.com')).toBe(false);

    const fetchImpl = vi.fn();
    await expect(tracker.verifyManager(fetchImpl as never)).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('异步 session:load 空结果晚于新登录完成：迟到的 commitCleared 不会清空新会话', async () => {
    const tracker = new MainSessionTracker();
    const loadOpSeq = tracker.beginSessionOp();
    tracker.bindSession('fresh-token', 'https://login.example.com');
    expect(tracker.commitCleared(loadOpSeq)).toBe(false);

    const { fetchImpl, calls } = deferredManagerFetch();
    const verifying = tracker.verifyManager(fetchImpl);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve();
    await expect(verifying).resolves.toBe(true);
  });

  it('XML 畸形自闭合（/ 与 > 间含空白）与非法 XML 声明一律 fail-closed', () => {
    const badSelfClose = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook><sheets>${MOVEMENT_DETAIL_SHEET_NAMES.map(
      (name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}" / >`
    ).join('')}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(badSelfClose)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(buildZip([{ name: 'xl/workbook.xml', text: badSelfClose }]))).toBe(true);

    const badDecl = `<?xml broken version="9.9"?><workbook><sheets>${MOVEMENT_DETAIL_SHEET_NAMES.map(
      (name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ).join('')}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(badDecl)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(buildZip([{ name: 'xl/workbook.xml', text: badDecl }]))).toBe(true);

    const leadingWsDecl = ` <?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook><sheets>${MOVEMENT_DETAIL_SHEET_NAMES.map(
      (name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ).join('')}</sheets></workbook>`;
    expect(parseWorkbookSheetNames(leadingWsDecl)).toBeNull();
    expect(detectRequiresManagerFromWorkbook(buildZip([{ name: 'xl/workbook.xml', text: leadingWsDecl }]))).toBe(true);
  });
});

describe('sessionRev 在途变化时 export:save 绝不写盘', () => {
  /** 让第 N 次 /auth/me 停在「在途」，由测试决定何时放行与何时改会话 */
  function trackerWithGate() {
    const tracker = new MainSessionTracker();
    tracker.bindSession('token-1', 'https://login.example.com');
    const pending: Array<() => void> = [];
    const fetchImpl = vi.fn(
      () =>
        new Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>((resolve) => {
          pending.push(() => resolve({ ok: true, status: 200, json: async () => ({ data: { role: 'boss' } }) }));
        })
    );
    return { tracker, fetchImpl, pending };
  }

  function trackingHarness(tracker: MainSessionTracker, fetchImpl: ManagerVerifyFetch) {
    const h = harness({ verifyImpl: () => tracker.verifyManager(fetchImpl) });
    return h;
  }

  it('首个校验在途时清空会话：拒绝保存且不弹对话框', async () => {
    const { tracker, fetchImpl, pending } = trackerWithGate();
    const h = trackingHarness(tracker, fetchImpl);
    const saving = saveExportWithPermission(
      { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()) },
      h.deps
    );
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    tracker.clearSession();
    pending.shift()?.();

    await expect(saving).resolves.toEqual({
      saved: false,
      canceled: false,
      message: MANAGER_EXPORT_DENIED
    });
    expect(h.showSaveDialog).not.toHaveBeenCalled();
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it('对话框期间的校验在途时切换到新会话：文件绝不落盘', async () => {
    const { tracker, fetchImpl, pending } = trackerWithGate();
    const h = trackingHarness(tracker, fetchImpl);
    const saving = saveExportWithPermission(
      { fileName: '职工产量统计.xlsx', base64: base64Of(workersXlsx()) },
      h.deps
    );
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()?.();

    await h.openDialog();
    // 对话框已选好路径，落盘前第二次校验在途时用户换了账号
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    tracker.bindSession('token-2', 'https://login.example.com');
    pending.shift()?.();

    await expect(saving).resolves.toEqual({
      saved: false,
      canceled: false,
      message: MANAGER_EXPORT_REVOKED
    });
    expect(h.writeFile).not.toHaveBeenCalled();
  });
});
