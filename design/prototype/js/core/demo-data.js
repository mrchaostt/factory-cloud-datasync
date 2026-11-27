/**
 * demo-data —— 内置演示数据（非真实业务数据）
 * 职责：给出物料主数据（自动补全候选）与 17 条流水，日期相对「今天」生成，
 *       保证「今日统计」始终有值；C-3011/M10×40 低结存用于演示 409。
 * 入参：无（每次 build() 返回全新深拷贝）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const MATERIALS = [
    { code: 'A-1001', specification: 'Φ12×3000', name: '圆钢 45#' },
    { code: 'A-1001', specification: 'Φ16×3000', name: '圆钢 45#' },
    { code: 'B-2003', specification: '1.5mm', name: '冷轧钢板' },
    { code: 'B-2003', specification: '2.0mm', name: '冷轧钢板' },
    { code: 'C-3010', specification: 'M8×30', name: '内六角螺栓' },
    { code: 'C-3011', specification: 'M10×40', name: '内六角螺栓' },
    { code: 'D-4020', specification: '6204-2RS', name: '深沟球轴承' },
    { code: 'E-5005', specification: '18L/桶', name: '防锈底漆' },
    { code: 'F-6001', specification: '5×10', name: '干磨砂纸' }
  ];

  function stamp(daysAgo, hour, minute) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return { on: P.dom.dateISO(d), at: d.toISOString() };
  }

  const LINES = [
    // [天前, 时, 分, 方向, 编码, 规格, 名称, 数量, 重量, 创建人]
    [7, 8, 20, 'in', 'A-1001', 'Φ12×3000', '圆钢 45#', '12.000', '1440.000', '王建国'],
    [7, 9, 5, 'in', 'D-4020', '6204-2RS', '深沟球轴承', '300.000', '54.000', '王建国'],
    [7, 10, 30, 'in', 'E-5005', '18L/桶', '防锈底漆', '24.000', '480.000', '王建国'],
    [7, 14, 10, 'in', 'F-6001', '5×10', '干磨砂纸', '200.000', '30.000', '王建国'],
    [5, 8, 40, 'in', 'A-1001', 'Φ16×3000', '圆钢 45#', '20.000', '3160.000', '赵明'],
    [5, 9, 20, 'in', 'B-2003', '2.0mm', '冷轧钢板', '6.000', '900.000', '赵明'],
    [5, 15, 0, 'out', 'A-1001', 'Φ16×3000', '圆钢 45#', '6.000', '948.000', '赵明'],
    [2, 8, 15, 'in', 'C-3011', 'M10×40', '内六角螺栓', '60.000', '9.000', '王建国'],
    [2, 10, 40, 'out', 'C-3011', 'M10×40', '内六角螺栓', '55.000', '8.250', '赵明'],
    [2, 13, 25, 'out', 'D-4020', '6204-2RS', '深沟球轴承', '120.000', '21.600', '赵明'],
    [2, 16, 5, 'out', 'F-6001', '5×10', '干磨砂纸', '40.000', '6.000', '赵明'],
    [0, 7, 52, 'in', 'A-1001', 'Φ16×3000', '圆钢 45#', '5.000', '790.000', '王建国'],
    [0, 8, 12, 'in', 'B-2003', '1.5mm', '冷轧钢板', '8.000', '960.000', '王建国'],
    [0, 8, 31, 'in', 'C-3010', 'M8×30', '内六角螺栓', '500.000', '12.500', '王建国'],
    [0, 9, 48, 'out', 'A-1001', 'Φ12×3000', '圆钢 45#', '4.000', '480.000', '赵明'],
    [0, 10, 20, 'out', 'B-2003', '2.0mm', '冷轧钢板', '2.000', '300.000', '赵明'],
    [0, 11, 5, 'out', 'C-3010', 'M8×30', '内六角螺栓', '120.000', '3.000', '赵明']
  ];

  // 已被修改过的流水（演示「编辑视图显示最后修改人」）
  const EDITED = {
    16: { by: '王建国', daysAgo: 0, hour: 10, minute: 35 },
    17: { by: '王建国', daysAgo: 0, hour: 11, minute: 20 }
  };

  function build() {
    const materials = MATERIALS.map(function (m) { return Object.assign({}, m); });
    const movements = LINES.map(function (line, index) {
      const t = stamp(line[0], line[1], line[2]);
      const ord = index + 1;
      const edit = EDITED[ord];
      const edited = edit ? stamp(edit.daysAgo, edit.hour, edit.minute) : null;
      return {
        id: 'mv-' + String(ord).padStart(3, '0'),
        ord: ord,
        direction: line[3],
        occurredOn: t.on,
        materialCode: line[4],
        specification: line[5],
        materialName: line[6],
        quantity: line[7],
        weightKg: line[8],
        createdByName: line[9],
        updatedByName: edit ? edit.by : line[9],
        createdAt: t.at,
        updatedAt: edited ? edited.at : t.at,
        deletedAt: null
      };
    });
    return { materials: materials, movements: movements };
  }

  P.demoData = {
    build: build,
    materials: MATERIALS
  };
})(window.Proto);