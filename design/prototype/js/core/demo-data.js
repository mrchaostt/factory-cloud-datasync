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
    { id: 'w-06', name: '刘洋', phone: null, joinedOn: '2023-11-20', active: false }
  ];

  const USERS = [
    { id: 'u-admin', username: 'admin', displayName: '李海燕', role: 'admin', password: '123456', enabled: true },
    { id: 'u-logger', username: 'logger', displayName: '王建国', role: 'logger', password: '123456', enabled: true },
    { id: 'u-logger02', username: 'logger02', displayName: '赵明', role: 'logger', password: '123456', enabled: true }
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
          workerId: mv.workerId,
          workerName: mv.workerName,
          occurredOn: mv.occurredOn,
          materialName: mv.materialName,
          quantity: mv.quantity,
          weightKg: mv.weightKg,
          createdAt: mv.createdAt,
          updatedAt: mv.updatedAt,
          deletedAt: null
        });
      }
      return mv;
    });
    return {
      materials: materials,
      workers: workers,
      users: users,
      movements: movements,
      workerProductions: workerProductions
    };
  }

  P.demoData = {
    build: build,
    materials: MATERIALS,
    quick: QUICK
  };
})(window.Proto);