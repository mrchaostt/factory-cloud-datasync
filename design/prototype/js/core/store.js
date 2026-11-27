/**
 * store —— 原型内存数据层（模拟 HTTPS API：延迟、鉴权、错误码、库存校验）
 * 职责：一个可替换的「数据网关」；页面与组件只通过它取数，不直接读演示数据。
 * 说明：真实实现中这里对应 packages/shared 的 api client；汇总一律在服务端 numeric 完成，
 *       本文件用 dec（BigInt 定点）模拟同样口径，绝不使用浮点数。
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const dec = P.dec;
  const ACCOUNTS = {
    editor01: { password: 'demo1234', displayName: '王建国', role: 'editor' },
    editor02: { password: 'demo1234', displayName: '赵明', role: 'editor' },
    viewer01: { password: 'demo1234', displayName: '李海燕', role: 'viewer' }
  };

  function fail(code, message, details) {
    const err = new Error(message);
    err.name = 'ApiError';
    err.code = code;
    err.details = details || null;
    return err;
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  P.createStore = function () {
    const demo = { empty: false, offline: false, tokenExpired: false, timeout: false };
    let master = [];
    let rows = [];
    let user = null;
    let lastUpdatedAt = null;
    let seq = 0;
    let common = [];

    function reset() {
      const data = P.demoData.build();
      master = data.materials;
      rows = data.movements;
      seq = rows.length;
      common = computeCommon(6);
      user = null;
      lastUpdatedAt = null;
      demo.empty = false;
      demo.offline = false;
      demo.tokenExpired = false;
      demo.timeout = false;
    }
    reset();

    /* ---------- 网络/鉴权模拟 ---------- */

    async function guardRead() {
      if (demo.offline) throw fail('NETWORK_ERROR', '网络不可用，请检查网络后重试。');
      await delay(260);
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录。');
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
    }

    async function guardWrite() {
      if (demo.offline) {
        throw fail('NETWORK_ERROR', '网络不可用，记录未保存。请恢复网络后重新提交。');
      }
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再保存。');
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
      await delay(680);
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再保存。');
      if (demo.timeout) {
        demo.timeout = false;
        throw fail('TIMEOUT', '请求超时，结果未知，请先刷新流水核对是否保存成功。');
      }
    }

    /* ---------- 内部计算 ---------- */

    function activeRows() {
      return rows.filter(function (r) { return !r.deletedAt; });
    }

    function groupState(source, name) {
      let q = dec.ZERO;
      let w = dec.ZERO;
      const key = String(name || '').trim().toLowerCase();
      source.forEach(function (r) {
        if (r.deletedAt) return;
        if (r.materialName.trim().toLowerCase() !== key) return;
        const sign = r.direction === 'in' ? 1n : -1n;
        q += sign * (dec.parse(r.quantity) || dec.ZERO);
        w += sign * (dec.parse(r.weightKg) || dec.ZERO);
      });
      return { q: q, w: w };
    }

    /* 结存分组键 = 物料名称（单键，与工厂 Excel 一致） */
    function groups(source) {
      const map = new Map();
      source.forEach(function (r) {
        if (r.deletedAt) return;
        const key = r.materialName.trim().toLowerCase();
        let g = map.get(key);
        if (!g) {
          g = {
            name: r.materialName,
            inQuantity: dec.ZERO,
            inWeightKg: dec.ZERO,
            outQuantity: dec.ZERO,
            outWeightKg: dec.ZERO,
            ord: 0
          };
          map.set(key, g);
        }
        const q = dec.parse(r.quantity) || dec.ZERO;
        const w = dec.parse(r.weightKg) || dec.ZERO;
        if (r.direction === 'in') {
          g.inQuantity += q;
          g.inWeightKg += w;
        } else {
          g.outQuantity += q;
          g.outWeightKg += w;
        }
        // 名称取该分组最新一条未删除流水的写法（保留用户输入的大小写）
        if (r.ord >= g.ord) {
          g.ord = r.ord;
          g.name = r.materialName;
        }
      });
      return Array.from(map.values());
    }

    function stockError(name, before, payload, after) {
      const insufficient = [];
      if (after.q < 0n) insufficient.push('quantity');
      if (after.w < 0n) insufficient.push('weight');
      return fail('INSUFFICIENT_STOCK', '结存不足，操作已回滚。', {
        materialName: name,
        quantityBalance: dec.format(before.q),
        weightBalance: dec.format(before.w),
        changeQuantity: payload.quantity,
        changeWeight: payload.weightKg,
        attemptedQuantityBalance: dec.format(after.q),
        attemptedWeightBalance: dec.format(after.w),
        insufficient: insufficient
      });
    }

    function validateWrite(input) {
      const payload = {
        direction: String(input.direction || '').trim(),
        occurredOn: String(input.occurredOn || '').trim(),
        materialName: String(input.materialName || '').trim(),
        quantity: String(input.quantity || '').trim(),
        weightKg: String(input.weightKg || '').trim()
      };
      if (payload.direction !== 'in' && payload.direction !== 'out') {
        throw fail('VALIDATION_ERROR', '方向必须为入库或出库。', { field: 'direction' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.occurredOn)) {
        throw fail('VALIDATION_ERROR', '日期格式应为 YYYY-MM-DD。', { field: 'occurredOn' });
      }
      if (!payload.materialName) {
        throw fail('VALIDATION_ERROR', '物料名称不能为空。', { field: 'materialName' });
      }
      /* 主数据只经 createMaterial 写入；流水写接口不接受未知名称，避免绕过新建确认 */
      if (!findMaterial(payload.materialName)) {
        throw fail('VALIDATION_ERROR',
          '物料「' + payload.materialName + '」不在物料主数据里，请先在物料框里确认新建。',
          { field: 'materialName' });
      }
      if (!dec.isPositive(payload.quantity)) {
        throw fail('VALIDATION_ERROR', '数量必须大于 0，最多 3 位小数。', { field: 'quantity' });
      }
      if (!dec.isPositive(payload.weightKg)) {
        throw fail('VALIDATION_ERROR', '重量必须大于 0，最多 3 位小数。', { field: 'weightKg' });
      }
      payload.quantity = dec.normalize(payload.quantity);
      payload.weightKg = dec.normalize(payload.weightKg);
      return payload;
    }

    function findMaterial(name) {
      const key = String(name || '').trim().toLowerCase();
      return master.find(function (m) { return m.trim().toLowerCase() === key; }) || null;
    }

    /* 常用置顶：按演示流水频次降序，同频按首次出现先后；只在数据重置时算一次，
       录入新流水不改变顺序，避免候选来回跳动（真实系统由服务端按频次聚合）。 */
    function computeCommon(limit) {
      const stat = new Map();
      rows.forEach(function (r) {
        if (r.deletedAt) return;
        const key = r.materialName.trim().toLowerCase();
        const hit = stat.get(key);
        if (hit) hit.count += 1;
        else stat.set(key, { name: r.materialName.trim(), count: 1, first: stat.size });
      });
      return Array.from(stat.values())
        .sort(function (a, b) {
          if (a.count !== b.count) return b.count - a.count;
          return a.first - b.first;
        })
        .slice(0, limit)
        .map(function (item) { return item.name; });
    }

    /* ---------- 鉴权 ---------- */

    async function login(username, password) {
      if (demo.offline) throw fail('NETWORK_ERROR', '网络不可用，无法登录。');
      await delay(420);
      const account = ACCOUNTS[String(username || '').trim()];
      if (!account || account.password !== String(password || '')) {
        throw fail('UNAUTHORIZED', '用户名或密码不正确。');
      }
      demo.tokenExpired = false;
      user = {
        id: 'u-' + String(username).trim(),
        username: String(username).trim(),
        displayName: account.displayName,
        role: account.role
      };
      return { token: 'demo-token', user: clone(user) };
    }

    function logout() {
      user = null;
      lastUpdatedAt = null;
    }

    /* ---------- 流水查询 ---------- */

    async function listMovements(query) {
      const q = query || {};
      const keyword = String(q.keyword || '').trim().toLowerCase();
      const direction = q.direction || '';
      const from = q.from || '';
      const to = q.to || '';
      const page = Math.max(1, Number(q.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));

      await guardRead();
      lastUpdatedAt = new Date();

      if (demo.empty) {
        return { items: [], total: 0, page: 1, pageSize: pageSize };
      }

      let list = activeRows();
      if (keyword) {
        list = list.filter(function (r) {
          return r.materialName.toLowerCase().indexOf(keyword) >= 0;
        });
      }
      if (direction) list = list.filter(function (r) { return r.direction === direction; });
      if (from) list = list.filter(function (r) { return r.occurredOn >= from; });
      if (to) list = list.filter(function (r) { return r.occurredOn <= to; });

      list.sort(function (a, b) {
        if (a.occurredOn !== b.occurredOn) return a.occurredOn < b.occurredOn ? 1 : -1;
        return b.ord - a.ord;
      });

      const total = list.length;
      const start = (page - 1) * pageSize;
      return {
        items: clone(list.slice(start, start + pageSize)),
        total: total,
        page: page,
        pageSize: pageSize
      };
    }

    async function listStock(query) {
      const q = query || {};
      const keyword = String(q.keyword || '').trim().toLowerCase();
      const page = Math.max(1, Number(q.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));

      await guardRead();
      lastUpdatedAt = new Date();

      if (demo.empty) return { items: [], total: 0, page: 1, pageSize: pageSize };

      let list = groups(activeRows());
      if (keyword) {
        list = list.filter(function (g) {
          return g.name.toLowerCase().indexOf(keyword) >= 0;
        });
      }
      list.sort(function (a, b) {
        return a.name.localeCompare(b.name, 'zh-Hans-CN');
      });

      const total = list.length;
      const start = (page - 1) * pageSize;
      const items = list.slice(start, start + pageSize).map(function (g) {
        return {
          name: g.name,
          inQuantity: dec.format(g.inQuantity),
          inWeightKg: dec.format(g.inWeightKg),
          outQuantity: dec.format(g.outQuantity),
          outWeightKg: dec.format(g.outWeightKg),
          quantityBalance: dec.format(g.inQuantity - g.outQuantity),
          weightBalance: dec.format(g.inWeightKg - g.outWeightKg)
        };
      });
      return { items: items, total: total, page: page, pageSize: pageSize };
    }

    async function statsToday() {
      await guardRead();
      lastUpdatedAt = new Date();
      const today = P.dom.dateISO(new Date());
      const result = {
        date: today,
        in: { recordCount: 0, quantity: '0.000', weightKg: '0.000' },
        out: { recordCount: 0, quantity: '0.000', weightKg: '0.000' }
      };
      if (demo.empty) return result;
      const buckets = { in: { c: 0, q: dec.ZERO, w: dec.ZERO }, out: { c: 0, q: dec.ZERO, w: dec.ZERO } };
      activeRows().forEach(function (r) {
        if (r.occurredOn !== today) return;
        const bucket = buckets[r.direction];
        if (!bucket) return;
        bucket.c += 1;
        bucket.q += dec.parse(r.quantity) || dec.ZERO;
        bucket.w += dec.parse(r.weightKg) || dec.ZERO;
      });
      ['in', 'out'].forEach(function (dir) {
        result[dir] = {
          recordCount: buckets[dir].c,
          quantity: dec.format(buckets[dir].q),
          weightKg: dec.format(buckets[dir].w)
        };
      });
      return result;
    }

    /* ---------- 写操作 ---------- */

    async function createMovement(input) {
      await guardWrite();
      const payload = validateWrite(input);
      const before = groupState(activeRows(), payload.materialName);
      const sign = payload.direction === 'in' ? 1n : -1n;
      const after = {
        q: before.q + sign * dec.parse(payload.quantity),
        w: before.w + sign * dec.parse(payload.weightKg)
      };
      if (after.q < 0n || after.w < 0n) {
        throw stockError(payload.materialName, before, payload, after);
      }
      seq += 1;
      const now = new Date();
      const record = {
        id: 'mv-' + String(seq).padStart(3, '0'),
        ord: seq,
        direction: payload.direction,
        occurredOn: payload.occurredOn,
        materialName: payload.materialName,
        quantity: payload.quantity,
        weightKg: payload.weightKg,
        createdByName: user.displayName,
        updatedByName: user.displayName,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        deletedAt: null
      };
      rows.push(record);
      lastUpdatedAt = now;
      return clone(record);
    }

    async function updateMovement(id, patch) {
      await guardWrite();
      const current = rows.find(function (r) { return r.id === id && !r.deletedAt; });
      if (!current) throw fail('NOT_FOUND', '流水不存在或已删除。');
      if (!patch || !Object.keys(patch).length) {
        throw fail('VALIDATION_ERROR', '至少需要修改一个业务字段。');
      }
      const merged = validateWrite(Object.assign({}, current, patch));
      const next = Object.assign({}, current, {
        direction: merged.direction,
        occurredOn: merged.occurredOn,
        materialName: merged.materialName,
        quantity: merged.quantity,
        weightKg: merged.weightKg,
        updatedByName: user.displayName,
        updatedAt: new Date().toISOString()
      });
      const nextRows = rows.map(function (r) { return r.id === id ? next : r; });
      const names = [current.materialName, next.materialName];
      // 编辑态的可出库量必须扣除本条，否则 409 明细会拿「含本条」的结存当可用量
      const others = activeRows().filter(function (r) { return r.id !== id; });
      names.forEach(function (name) {
        const before = groupState(others, name);
        const after = groupState(nextRows, name);
        if (after.q < 0n || after.w < 0n) {
          throw stockError(name, before, merged, after);
        }
      });
      rows = nextRows;
      lastUpdatedAt = new Date();
      return clone(next);
    }

    async function deleteMovement(id) {
      await guardWrite();
      const current = rows.find(function (r) { return r.id === id && !r.deletedAt; });
      if (!current) throw fail('NOT_FOUND', '流水不存在或已删除。');
      const nextRows = rows.map(function (r) {
        if (r.id !== id) return r;
        return Object.assign({}, r, {
          deletedAt: new Date().toISOString(),
          deletedByName: user.displayName,
          updatedByName: user.displayName,
          updatedAt: new Date().toISOString()
        });
      });
      const before = groupState(activeRows(), current.materialName);
      const after = groupState(nextRows, current.materialName);
      if (after.q < 0n || after.w < 0n) {
        throw stockError(current.materialName, before, current, after);
      }
      rows = nextRows;
      lastUpdatedAt = new Date();
      return clone(current);
    }

    /* ---------- 同步只读查询（表单内展示，真实实现走 GET /stock） ---------- */

    function balanceFor(name, excludeId) {
      const key = String(name || '').trim();
      if (!key) return null;
      const source = excludeId
        ? activeRows().filter(function (r) { return r.id !== excludeId; })
        : activeRows();
      const g = groups(source).find(function (item) {
        return item.name.trim().toLowerCase() === key.toLowerCase();
      });
      if (!g) return { exists: false, quantity: '0.000', weightKg: '0.000', name: key };
      return {
        exists: true,
        name: g.name,
        quantity: dec.format(g.inQuantity - g.outQuantity),
        weightKg: dec.format(g.inWeightKg - g.outWeightKg)
      };
    }

    function movementById(id) {
      const found = rows.find(function (r) { return r.id === id && !r.deletedAt; });
      return found ? clone(found) : null;
    }

    /* 候选池：物料主数据（Excel 种子）+ 已有流水的名称，按名称去重 */
    function materialPool() {
      const pool = [];
      const seen = {};
      function push(name) {
        const key = String(name || '').trim().toLowerCase();
        if (!key || seen[key]) return;
        seen[key] = true;
        pool.push(String(name).trim());
      }
      master.forEach(push);
      groups(activeRows()).forEach(function (g) { push(g.name); });
      return pool;
    }

    /* 搜索候选：精确 > 前缀 > 包含，其次名称短者优先；调用方不再分组或置顶 */
    function searchMaterials(keyword) {
      const key = String(keyword || '').trim().toLowerCase();
      if (!key) return [];
      function score(name) {
        const lowered = name.toLowerCase();
        const at = lowered.indexOf(key);
        if (at < 0) return -1;
        if (lowered === key) return 0;
        if (at === 0) return 1;
        return 2;
      }
      return materialPool()
        .map(function (name) { return { name: name, score: score(name) }; })
        .filter(function (item) { return item.score >= 0; })
        .sort(function (a, b) {
          if (a.score !== b.score) return a.score - b.score;
          if (a.name.length !== b.name.length) return a.name.length - b.name.length;
          return a.name.localeCompare(b.name, 'zh-Hans-CN');
        })
        .slice(0, 8)
        .map(function (item) { return item.name; });
    }

    /* 常用置顶（按演示流水频次，最多 6 个，顺序固定） */
    function commonMaterials() {
      return common.slice();
    }

    function materialExists(name) {
      if (findMaterial(name)) return true;
      const key = String(name || '').trim().toLowerCase();
      return activeRows().some(function (r) { return r.materialName.trim().toLowerCase() === key; });
    }

    /* 新建物料：仅 editor；名称唯一（主数据里已有则拒绝） */
    async function createMaterial(name) {
      await guardWrite();
      if (!user || user.role !== 'editor') {
        throw fail('FORBIDDEN', '查看员账号不能新建物料。');
      }
      const value = String(name || '').trim();
      if (!value) throw fail('VALIDATION_ERROR', '物料名称不能为空。', { field: 'materialName' });
      if (findMaterial(value)) {
        throw fail('VALIDATION_ERROR', '物料「' + value + '」已存在。', { field: 'materialName' });
      }
      master.push(value);
      lastUpdatedAt = new Date();
      return value;
    }

    function allMaterials() {
      return materialPool();
    }

    function countMovements() {
      return activeRows().length;
    }

    return {
      login: login,
      logout: logout,
      listMovements: listMovements,
      createMovement: createMovement,
      updateMovement: updateMovement,
      deleteMovement: deleteMovement,
      listStock: listStock,
      statsToday: statsToday,
      balanceFor: balanceFor,
      movementById: movementById,
      searchMaterials: searchMaterials,
      commonMaterials: commonMaterials,
      createMaterial: createMaterial,
      materialExists: materialExists,
      allMaterials: allMaterials,
      countMovements: countMovements,
      setDemo: function (key, value) { demo[key] = !!value; },
      getDemo: function () { return Object.assign({}, demo); },
      reset: reset,
      getUser: function () { return user ? clone(user) : null; },
      getLastUpdatedAt: function () { return lastUpdatedAt; }
    };
  };
})(window.Proto);