/**
 * demo-data —— 内置演示数据（非真实业务数据）
 * 职责：物料主数据取工厂在用 Excel「商品名称」表的实际行（去首尾空格去重），
 *       再给出 17 条以物料名称为唯一键的流水，日期相对「今天」生成，
 *       保证「今日统计」始终有值；钢丝2.0 只剩 5.000 件 / 0.750 吨，用于演示 409。
 * 入参：无（每次 build() 返回全新深拷贝）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  /* 来源：简易出入库表(1).xlsx / 「商品名称」表 A 列数据行（首行是表头） */
  const MATERIALS = [
    '镀锌铁2.8', '镀锌铁3.0', '镀锌铁3.1', '钢丝0.7', '钢丝0.8', '钢丝0.9', '钢丝1.0', '钢丝1.1', '钢丝1.2', '钢丝1.3',
    '钢丝1.4', '钢丝1.5', '钢丝1.6', '钢丝1.7', '钢丝1.75', '钢丝1.8', '钢丝1.85', '钢丝1.88', '钢丝1.9', '钢丝1.95',
    '钢丝1.97', '钢丝10.0', '钢丝11.0', '钢丝2.0', '钢丝2.05', '钢丝2.1', '钢丝2.15', '钢丝2.2', '钢丝2.3', '钢丝2.4',
    '钢丝2.5', '钢丝2.6', '钢丝2.7', '钢丝2.8', '钢丝2.9', '钢丝3.0', '钢丝3.1', '钢丝3.13', '钢丝3.15', '钢丝3.2',
    '钢丝3.3', '钢丝3.4', '钢丝3.5', '钢丝3.6', '钢丝2.35', '钢丝3.7', '钢丝3.8', '钢丝3.8（82B)', '钢丝4.0', '钢丝4.2',
    '钢丝4.5', '钢丝4.6', '钢丝4.7', '钢丝4.8', '钢丝4.9', '钢丝5.0', '钢丝5.5', '钢丝5.9', '钢丝6.0', '钢丝6.5',
    '钢丝7.2', '钢丝7.0', '钢丝7.5', '钢丝8.0', '钢丝.39', '钢丝9.0', '铁丝6.0', '铁丝.9', '铁丝1.95', '铁丝2.85',
    '铁丝3.5', '铁丝3.7', '铁丝4.3', '铁丝6.2', '铁丝7.93', '围甲1.8', '围甲2.0', '铁丝5.8', '铁丝5.0', '铁丝4.0',
    '铁丝4.6', '钢丝3.9', '镀锌铁2.2', '钢丝12', '镀锌钢丝3.6', '镀锌钢丝2.0', '钢丝1.68'
  ];

  function stamp(daysAgo, hour, minute) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return { on: P.dom.dateISO(d), at: d.toISOString() };
  }

  /* 当前方向的常用物料 Top10（演示期静态写死：按 Excel「明细表」11577 条按方向计次得出）。
     实现阶段改为服务端按方向聚合返回，客户端不再自带清单。 */
  const QUICK = {
    out: ['钢丝1.95', '钢丝1.6', '钢丝2.2', '钢丝3.8（82B)', '钢丝4.0', '钢丝4.8', '钢丝1.75', '钢丝2.05', '钢丝3.0', '钢丝2.1'],
    in: ['钢丝2.2', '钢丝1.95', '钢丝1.6', '钢丝4.8', '钢丝3.8（82B)', '钢丝1.4', '钢丝2.1', '钢丝1.75', '钢丝3.2', '钢丝4.0']
  };

  const WORKERS = [
    { id: 'w-01', name: '张伟', phone: '13800138001', joinedOn: '2024-03-15', active: true },
    { id: 'w-02', name: '张伟', phone: '13800138002', joinedOn: '2024-06-01', active: true },
    { id: 'w-03', name: '李强', phone: '13800138003', joinedOn: '2024-09-10', active: true },
    { id: 'w-04', name: '王芳', phone: '13800138004', joinedOn: '2025-02-18', active: true },
    { id: 'w-05', name: '陈磊', phone: '13800138005', joinedOn: '2025-05-06', active: true },
    { id: 'w-06', name: '刘洋', phone: null, joinedOn: '2023-11-20', active: false },
    { id: 'w-07', name: '赵军', phone: '13800138007', joinedOn: '2024-04-12', active: true },
    { id: 'w-08', name: '孙敏', phone: '13800138008', joinedOn: '2024-05-20', active: true },
    { id: 'w-09', name: '周涛', phone: '13800138009', joinedOn: '2024-07-08', active: true },
    { id: 'w-10', name: '吴霞', phone: '13800138010', joinedOn: '2024-08-19', active: true },
    { id: 'w-11', name: '郑勇', phone: '13800138011', joinedOn: '2024-10-03', active: true },
    { id: 'w-12', name: '冯静', phone: '13800138012', joinedOn: '2024-11-15', active: true },
    { id: 'w-13', name: '褚亮', phone: '13800138013', joinedOn: '2025-01-09', active: true },
    { id: 'w-14', name: '卫平', phone: '13800138014', joinedOn: '2025-02-22', active: true },
    { id: 'w-15', name: '蒋红', phone: '13800138015', joinedOn: '2025-03-18', active: true },
    { id: 'w-16', name: '沈波', phone: '13800138016', joinedOn: '2025-04-27', active: true },
    { id: 'w-17', name: '韩雪', phone: '13800138017', joinedOn: '2025-06-11', active: true },
    { id: 'w-18', name: '杨帆', phone: null, joinedOn: '2023-08-05', active: false }
  ];

  const USERS = [
    { id: 'u-admin', username: 'admin', displayName: '李海燕', role: 'admin', password: '123456', enabled: true },
    { id: 'u-logger', username: 'logger', displayName: '王建国', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger02', username: 'logger02', displayName: '赵明', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger03', username: 'logger03', displayName: '孙师傅', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger04', username: 'logger04', displayName: '周丽', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger05', username: 'logger05', displayName: '吴刚', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger06', username: 'logger06', displayName: '郑梅', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger07', username: 'logger07', displayName: '冯超', role: 'logger', password: '123456', enabled: false },
    { id: 'u-logger08', username: 'logger08', displayName: '陈敏', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger09', username: 'logger09', displayName: '卫强', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger10', username: 'logger10', displayName: '蒋涛', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger11', username: 'logger11', displayName: '沈芳', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger12', username: 'logger12', displayName: '韩磊', role: 'logger', password: '123456', enabled: false }
  ];

  const LINES = [
    // [天前, 时, 分, 方向, 物料名称, 数量, 重量, 创建人, workerId, destination]
    [7, 8, 20, 'in', '钢丝1.5', '12.000', '1440.000', '王建国', null, null],
    [7, 9, 5, 'in', '围甲1.8', '300.000', '54.000', '王建国', 'w-01', null],
    [7, 10, 30, 'in', '钢丝5.0', '24.000', '480.000', '王建国', 'w-02', null],
    [7, 14, 10, 'in', '铁丝4.0', '200.000', '30.000', '王建国', 'w-03', null],
    [5, 8, 40, 'in', '钢丝1.6', '20.000', '3160.000', '赵明', 'w-04', null],
    [5, 9, 20, 'in', '镀锌铁3.0', '6.000', '900.000', '赵明', 'w-05', null],
    [5, 15, 0, 'out', '钢丝1.6', '6.000', '948.000', '赵明', null, '华东金属有限公司'],
    [2, 8, 15, 'in', '钢丝2.0', '64.000', '9.600', '王建国', 'w-01', null],
    [2, 10, 40, 'out', '钢丝2.0', '55.000', '8.250', '赵明', null, '宏达五金厂'],
    [2, 13, 25, 'out', '围甲1.8', '120.000', '21.600', '赵明', null, '李经理'],
    [2, 16, 5, 'out', '铁丝4.0', '40.000', '6.000', '赵明', null, '恒信建材'],
    [0, 7, 52, 'in', '钢丝1.5', '5.000', '600.000', '王建国', 'w-01', null],
    [0, 8, 12, 'in', '镀锌铁2.8', '8.000', '960.000', '王建国', 'w-03', null],
    [0, 8, 31, 'in', '钢丝3.0', '500.000', '12.500', '王建国', 'w-04', null],
    [0, 9, 48, 'out', '钢丝2.0', '4.000', '0.600', '赵明', null, '华东金属有限公司'],
    [0, 10, 20, 'out', '镀锌铁2.8', '2.000', '240.000', '赵明', null, '宏达五金厂'],
    [0, 11, 5, 'out', '钢丝3.0', '120.000', '3.000', '赵明', null, '张总']
  ];

  // 追加大批量确定性历史演示流水（3~48 天前，不改动钢丝2.0的 409 结存，也不改动今日统计），
  // 便于在主「流水」页和任意「职工详情 → 流水明细」中直接体验多页分页。
  (function appendBulkDemoLines() {
    const specs = [
      ['钢丝2.2', 60, 0.18],
      ['钢丝1.95', 80, 0.15],
      ['钢丝1.8', 70, 0.14],
      ['钢丝4.8', 35, 0.30],
      ['铁丝4.0', 90, 0.16],
      ['镀锌铁3.0', 40, 0.25],
      ['围甲1.8', 110, 0.18],
      ['钢丝1.6', 50, 0.22],
      ['钢丝3.0', 75, 0.12],
      ['镀锌铁2.8', 30, 0.20]
    ];
    const destinations = ['华东金属有限公司', '宏达五金厂', '恒信建材', '李经理', '张总', '永兴钢材市场'];
    const activeWorkers = ['w-01', 'w-02', 'w-03', 'w-04', 'w-05'];

    // 每名在厂职工补 24 条历史入库（共 120 条），每位职工详情均有 4~5 页流水明细
    activeWorkers.forEach(function (workerId, wIdx) {
      for (let i = 0; i < 24; i += 1) {
        const daysAgo = 3 + ((i * 2 + wIdx) % 42);
        const hour = 8 + ((i + wIdx) % 9);
        const minute = (i * 11 + wIdx * 7) % 60;
        const spec = specs[(i + wIdx * 2) % specs.length];
        const qtyNum = spec[1] + ((i * 7 + wIdx * 5) % 40);
        const weightNum = qtyNum * spec[2];
        const creator = (i + wIdx) % 2 === 0 ? '王建国' : '赵明';
        LINES.push([
          daysAgo,
          hour,
          minute,
          'in',
          spec[0],
          qtyNum.toFixed(3),
          weightNum.toFixed(3),
          creator,
          workerId,
          null
        ]);
      }
    });

    // 已离厂职工 w-06（刘洋）补 10 条历史入库，勾选「显示已离厂」点开也能看到 2 页
    for (let i = 0; i < 10; i += 1) {
      const daysAgo = 18 + i * 3;
      const spec = specs[(i + 3) % specs.length];
      const qtyNum = spec[1] + (i * 5);
      const weightNum = qtyNum * spec[2];
      LINES.push([
        daysAgo,
        9 + (i % 7),
        (i * 13) % 60,
        'in',
        spec[0],
        qtyNum.toFixed(3),
        weightNum.toFixed(3),
        '王建国',
        'w-06',
        null
      ]);
    }

    // 补充 24 条历史出库（数量远小于入库，保证结存为正），丰富主流水页的出库分页演示
    for (let i = 0; i < 24; i += 1) {
      const daysAgo = 2 + ((i * 2) % 36);
      const spec = specs[i % specs.length];
      const qtyNum = Math.max(10, Math.floor(spec[1] * 0.4) + (i % 12));
      const weightNum = qtyNum * spec[2];
      LINES.push([
        daysAgo,
        13 + (i % 5),
        (i * 17) % 60,
        'out',
        spec[0],
        qtyNum.toFixed(3),
        weightNum.toFixed(3),
        i % 2 === 0 ? '赵明' : '王建国',
        null,
        destinations[i % destinations.length]
      ]);
    }
  })();

  // 已被修改过的流水（演示「编辑视图显示最后修改人」）
  const EDITED = {
    16: { by: '王建国', daysAgo: 0, hour: 10, minute: 35 },
    17: { by: '王建国', daysAgo: 0, hour: 11, minute: 20 }
  };

  function build() {
    const materials = MATERIALS.slice();
    const workerMap = {};
    const workers = WORKERS.map(function (w, idx) {
      const t = stamp(30 - idx * 3, 9, 0);
      const item = {
        id: w.id,
        name: w.name,
        phone: w.phone || null,
        joinedOn: w.joinedOn || t.on,
        active: w.active,
        createdAt: t.at,
        updatedAt: t.at
      };
      workerMap[w.id] = item;
      return item;
    });
    const users = USERS.map(function (u, idx) {
      const t = stamp(40 - idx * 2, 9, 0);
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        role: u.role,
        password: u.password,
        enabled: u.enabled,
        deletedAt: null,
        createdAt: t.at,
        updatedAt: t.at
      };
    });
    const workerProductions = [];
    const movements = LINES.map(function (line, index) {
      const t = stamp(line[0], line[1], line[2]);
      const ord = index + 1;
      const edit = EDITED[ord];
      const edited = edit ? stamp(edit.daysAgo, edit.hour, edit.minute) : null;
      const wId = line[8] || null;
      const wObj = wId ? workerMap[wId] : null;
      const mvId = 'mv-' + String(ord).padStart(3, '0');
      const mv = {
        id: mvId,
        ord: ord,
        direction: line[3],
        occurredOn: t.on,
        materialName: line[4],
        quantity: line[5],
        weightKg: line[6],
        workerId: line[3] === 'in' ? wId : null,
        workerName: line[3] === 'in' && wObj ? wObj.name : null,
        destination: line[3] === 'out' ? (line[9] || null) : null,
        createdByName: line[7],
        updatedByName: edit ? edit.by : line[7],
        createdAt: t.at,
        updatedAt: edited ? edited.at : t.at,
        deletedAt: null
      };
      if (mv.direction === 'in' && mv.workerId) {
        workerProductions.push({
          id: 'wp-' + mvId,
          movementId: mvId,
          direction: mv.direction,
          workerId: mv.workerId,
          workerName: mv.workerName,
          occurredOn: mv.occurredOn,
          materialName: mv.materialName,
          quantity: mv.quantity,
          weightKg: mv.weightKg,
          createdByName: mv.createdByName,
          createdAt: mv.createdAt,
          updatedAt: mv.updatedAt,
          deletedAt: null
        });
      }
      return mv;
    });
    const syncJournal = [];
    const syncSpecs = [
      ['钢丝2.2', '60.000', '10.800'],
      ['钢丝1.95', '80.000', '12.000'],
      ['钢丝1.8', '50.000', '7.000'],
      ['铁丝4.0', '100.000', '16.000'],
      ['镀锌铁3.0', '30.000', '7.500'],
      ['围甲1.8', '120.000', '21.600']
    ];
    for (let i = 0; i < 15; i += 1) {
      const t = stamp(Math.floor(i / 3), 16 - (i % 7), (i * 7) % 60);
      const isIn = i % 3 !== 2;
      const spec = syncSpecs[i % syncSpecs.length];
      const status = i < 2 ? 'pending' : (i === 2 ? 'failed' : 'synced');
      syncJournal.push({
        clientRequestId: 'demo-sync-' + String(i + 1).padStart(3, '0'),
        createdAt: t.at,
        updatedAt: t.at,
        status: status,
        direction: isIn ? 'in' : 'out',
        occurredOn: t.on,
        workerId: isIn ? 'w-0' + ((i % 5) + 1) : null,
        workerName: isIn ? WORKERS[i % 5].name : null,
        destination: isIn ? null : (i % 2 === 0 ? '华东金属有限公司' : '宏达五金厂'),
        items: [{ materialName: spec[0], quantity: spec[1], weightKg: spec[2] }],
        errorCode: status === 'failed' ? 'INSUFFICIENT_STOCK' : null,
        errorMessage: status === 'failed' ? '出库数量超过当前结存，请核对后重试。' : null,
        syncedIds: status === 'synced' ? ['mv-sync-' + (i + 1)] : []
      });
    }

    return {
      materials: materials,
      workers: workers,
      users: users,
      movements: movements,
      workerProductions: workerProductions,
      syncJournal: syncJournal
    };
  }

  P.demoData = {
    build: build,
    materials: MATERIALS,
    quick: QUICK
  };
})(window.Proto);