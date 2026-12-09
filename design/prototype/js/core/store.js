/**
 * store —— 原型内存数据层（模拟 HTTPS API：延迟、鉴权、错误码、库存校验、职工与账号管理）
 * 职责：一个可替换的「数据网关」；页面与组件只通过它取数，不直接读演示数据。
 * 说明：真实实现中这里对应 packages/shared 的 api client；汇总一律在服务端 numeric 完成，
 *       本文件用 dec（BigInt 定点）模拟同样口径，绝不使用浮点数。
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const dec = P.dec;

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

  function copyQuick(source) {
    const quick = source || {};
    return {
      in: Array.isArray(quick.in) ? quick.in.slice() : [],
      out: Array.isArray(quick.out) ? quick.out.slice() : []
    };
  }

  P.createStore = function () {
    const demo = { empty: false, offline: false, tokenExpired: false, timeout: false };
    let master = [];
    let rows = [];
    let workers = [];
    let users = [];
    let workerProductions = [];
    let user = null;
    let lastUpdatedAt = null;
    let seq = 0;
    let workerSeq = 0;
    let userSeq = 0;
    let requestSeq = 0;
    let quickConfig = copyQuick(P.demoData.quick);
    let syncJournal = [];
    let syncedRequestIds = new Set();
    let lastMasterCacheAt = new Date();

    function reset() {
      const data = P.demoData.build();
      master = data.materials;
      rows = data.movements;
      workers = data.workers;
      users = data.users;
      workerProductions = data.workerProductions;
      seq = rows.length;
      workerSeq = workers.length;
      userSeq = users.length;
      user = null;
      lastUpdatedAt = null;
      requestSeq = 0;
      quickConfig = copyQuick(P.demoData.quick);
      syncJournal = data.syncJournal || [];
      syncedRequestIds = new Set(
        syncJournal
          .filter(function (entry) { return entry.status === 'synced'; })
          .map(function (entry) { return entry.clientRequestId; })
      );
      lastMasterCacheAt = new Date();
      demo.empty = false;
      demo.offline = false;
      demo.tokenExpired = false;
      demo.timeout = false;
    }
    reset();

    /* ---------- 网络/鉴权模拟 ---------- */

    async function guardRead() {
      if (demo.offline) throw fail('NETWORK_ERROR', '网络不可用，请检查网络后重试。');
      await delay(200);
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录。');
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
    }

    async function guardWrite() {
      if (demo.offline) {
        throw fail('NETWORK_ERROR', '网络不可用，记录未保存。请恢复网络后重新提交。');
      }
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再保存。');
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
      await delay(360);
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再保存。');
      if (demo.timeout) {
        demo.timeout = false;
        throw fail('TIMEOUT', '请求超时，结果未知，请先刷新流水核对是否保存成功。');
      }
    }

    function requireAdmin() {
      if (!user || user.role !== 'admin') {
        throw fail('FORBIDDEN', '仅老板账号（admin）可执行此操作。');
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

    function findMaterial(name) {
      const key = String(name || '').trim().toLowerCase();
      return master.find(function (m) { return m.trim().toLowerCase() === key; }) || null;
    }

    function findWorker(id) {
      return workers.find(function (w) { return w.id === id; }) || null;
    }

    function validateWrite(input) {
      const source = input || {};
      const rawDestination = source.destination === null || source.destination === undefined
        ? ''
        : String(source.destination).trim();
      const payload = {
        direction: String(source.direction || '').trim(),
        occurredOn: String(source.occurredOn || '').trim(),
        materialName: String(source.materialName || '').trim(),
        quantity: String(source.quantity || '').trim(),
        weightKg: String(source.weightKg || '').trim(),
        workerId: source.workerId ? String(source.workerId).trim() : null,
        destination: rawDestination || null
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

      if (payload.direction === 'in') {
        if (!payload.workerId) {
          throw fail('VALIDATION_ERROR', '入库必须选择职工。', { field: 'workerId' });
        }
        const worker = findWorker(payload.workerId);
        if (!worker) {
          throw fail('VALIDATION_ERROR', '所选职工不存在。', { field: 'workerId' });
        }
        payload.workerName = worker.name;
        payload.destination = null;
      } else {
        payload.workerId = null;
        payload.workerName = null;
        if (payload.destination && payload.destination.length > 100) {
          throw fail('VALIDATION_ERROR', '出库去向最多 100 个字符。', { field: 'destination' });
        }
      }
      return payload;
    }

    function syncWorkerProduction(mv, nowIso) {
      const existing = workerProductions.find(function (wp) { return wp.movementId === mv.id; });
      if (mv.deletedAt || mv.direction !== 'in' || !mv.workerId) {
        if (existing && !existing.deletedAt) {
          existing.deletedAt = mv.deletedAt || nowIso;
          existing.updatedAt = nowIso;
        }
        return;
      }
      if (existing) {
        existing.workerId = mv.workerId;
        existing.workerName = mv.workerName;
        existing.occurredOn = mv.occurredOn;
        existing.materialName = mv.materialName;
        existing.quantity = mv.quantity;
        existing.weightKg = mv.weightKg;
        existing.updatedAt = nowIso;
        existing.deletedAt = null;
      } else {
        workerProductions.push({
          id: 'wp-' + mv.id,
          movementId: mv.id,
          workerId: mv.workerId,
          workerName: mv.workerName,
          occurredOn: mv.occurredOn,
          materialName: mv.materialName,
          quantity: mv.quantity,
          weightKg: mv.weightKg,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null
        });
      }
    }

    /* ---------- 鉴权 ---------- */

    async function login(username, password, opts) {
      if (demo.offline) throw fail('NETWORK_ERROR', '网络不可用，无法登录。');
      await delay(300);
      const uname = String(username || '').trim();
      const account = users.find(function (u) { return !u.deletedAt && u.username === uname; });
      if (!account || account.password !== String(password || '')) {
        throw fail('UNAUTHORIZED', '用户名或密码不正确。');
      }
      if (!account.enabled) {
        throw fail('UNAUTHORIZED', '该账号已被停用，请联系老板处理。');
      }
      if (opts && opts.clientType === 'mobile' && account.role !== 'admin') {
        throw fail('FORBIDDEN', '手机端仅限老板账号（admin）登录。');
      }
      demo.tokenExpired = false;
      user = {
        id: account.id,
        username: account.username,
        displayName: account.displayName,
        role: account.role
      };
      return { token: 'demo-token', user: clone(user) };
    }

    function logout() {
      user = null;
      lastUpdatedAt = null;
    }

    async function changePassword(currentPassword, newPassword) {
      await guardWrite();
      const account = users.find(function (u) { return !u.deletedAt && u.id === user.id; });
      if (!account) throw fail('UNAUTHORIZED', '当前账号不存在，请重新登录。');
      if (account.password !== String(currentPassword || '')) {
        throw fail('VALIDATION_ERROR', '当前密码不正确。', { field: 'currentPassword' });
      }
      const nextPwd = String(newPassword || '');
      if (nextPwd.length < 6) {
        throw fail('VALIDATION_ERROR', '新密码长度至少为 6 位。', { field: 'newPassword' });
      }
      account.password = nextPwd;
      account.updatedAt = new Date().toISOString();
      logout();
      return { ok: true };
    }

    /* ---------- 职工管理与产量 ---------- */

    async function listWorkers(query) {
      const q = query || {};
      const keyword = String(q.keyword || '').trim().toLowerCase();
      const includeInactive = !!q.includeInactive;
      await guardRead();
      lastUpdatedAt = new Date();
      if (demo.empty) return [];
      return clone(workers.filter(function (w) {
        if (!includeInactive && !w.active) return false;
        if (keyword) {
          const phone = String(w.phone || '').toLowerCase();
          if (w.name.toLowerCase().indexOf(keyword) < 0 &&
              w.id.toLowerCase().indexOf(keyword) < 0 &&
              phone.indexOf(keyword) < 0) {
            return false;
          }
        }
        return true;
      }));
    }

    async function createWorker(input) {
      await guardWrite();
      const name = String((input && input.name) || '').trim();
      const rawPhone = input && input.phone !== undefined && input.phone !== null ? String(input.phone).trim() : '';
      const rawJoinedOn = input && input.joinedOn !== undefined && input.joinedOn !== null ? String(input.joinedOn).trim() : '';
      if (!name) throw fail('VALIDATION_ERROR', '职工姓名不能为空。', { field: 'name' });
      if (name.length > 30) throw fail('VALIDATION_ERROR', '职工姓名最多 30 个字符。', { field: 'name' });
      if (rawPhone.length > 30) throw fail('VALIDATION_ERROR', '电话号码最多 30 个字符。', { field: 'phone' });
      if (rawJoinedOn && !/^\d{4}-\d{2}-\d{2}$/.test(rawJoinedOn)) {
        throw fail('VALIDATION_ERROR', '进厂时间格式应为 YYYY-MM-DD。', { field: 'joinedOn' });
      }
      workerSeq += 1;
      const now = new Date();
      const record = {
        id: 'w-' + String(workerSeq).padStart(2, '0'),
        name: name,
        phone: rawPhone || null,
        joinedOn: rawJoinedOn || P.dom.dateISO(now),
        active: true,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      };
      workers.push(record);
      lastUpdatedAt = now;
      return clone(record);
    }

    async function updateWorker(id, patch) {
      await guardWrite();
      const target = findWorker(id);
      if (!target) throw fail('NOT_FOUND', '职工不存在。');
      const p = patch || {};
      if (p.name !== undefined) {
        const name = String(p.name || '').trim();
        if (!name) throw fail('VALIDATION_ERROR', '职工姓名不能为空。', { field: 'name' });
        if (name.length > 30) throw fail('VALIDATION_ERROR', '职工姓名最多 30 个字符。', { field: 'name' });
        target.name = name;
      }
      if (p.phone !== undefined) {
        const rawPhone = p.phone === null ? '' : String(p.phone).trim();
        if (rawPhone.length > 30) throw fail('VALIDATION_ERROR', '电话号码最多 30 个字符。', { field: 'phone' });
        target.phone = rawPhone || null;
      }
      if (p.joinedOn !== undefined) {
        const rawJoinedOn = p.joinedOn === null ? '' : String(p.joinedOn).trim();
        if (rawJoinedOn && !/^\d{4}-\d{2}-\d{2}$/.test(rawJoinedOn)) {
          throw fail('VALIDATION_ERROR', '进厂时间格式应为 YYYY-MM-DD。', { field: 'joinedOn' });
        }
        target.joinedOn = rawJoinedOn || null;
      }
      if (p.active !== undefined) {
        target.active = !!p.active;
      }
      target.updatedAt = new Date().toISOString();
      lastUpdatedAt = new Date();
      return clone(target);
    }

    async function deleteWorker(id) {
      await guardWrite();
      const target = findWorker(id);
      if (!target) throw fail('NOT_FOUND', '职工不存在。');
      target.active = false;
      target.updatedAt = new Date().toISOString();
      lastUpdatedAt = new Date();
      return clone(target);
    }

    async function getWorkerProduction(workerId, query) {
      const q = query || {};
      const from = String(q.from || '').trim();
      const to = String(q.to || '').trim();
      await guardRead();
      lastUpdatedAt = new Date();
      const worker = findWorker(workerId);
      if (!worker) throw fail('NOT_FOUND', '职工不存在。');

      const records = demo.empty ? [] : workerProductions.filter(function (wp) {
        if (wp.deletedAt) return false;
        if (wp.workerId !== workerId) return false;
        if (from && wp.occurredOn < from) return false;
        if (to && wp.occurredOn > to) return false;
        return true;
      });

      const byMat = new Map();
      let totalQ = dec.ZERO;
      let totalW = dec.ZERO;
      records.forEach(function (wp) {
        const qVal = dec.parse(wp.quantity) || dec.ZERO;
        const wVal = dec.parse(wp.weightKg) || dec.ZERO;
        totalQ += qVal;
        totalW += wVal;
        const key = wp.materialName.trim().toLowerCase();
        let agg = byMat.get(key);
        if (!agg) {
          agg = { materialName: wp.materialName, recordCount: 0, inQuantity: dec.ZERO, inWeightKg: dec.ZERO };
          byMat.set(key, agg);
        }
        agg.recordCount += 1;
        agg.inQuantity += qVal;
        agg.inWeightKg += wVal;
      });

      const summary = Array.from(byMat.values()).sort(function (a, b) {
        return a.materialName.localeCompare(b.materialName, 'zh-Hans-CN');
      }).map(function (agg) {
        return {
          materialName: agg.materialName,
          recordCount: agg.recordCount,
          inQuantity: dec.format(agg.inQuantity),
          inWeightKg: dec.format(agg.inWeightKg)
        };
      });

      const sortedItems = records.slice().sort(function (a, b) {
        if (a.occurredOn !== b.occurredOn) return a.occurredOn < b.occurredOn ? 1 : -1;
        return a.createdAt < b.createdAt ? 1 : -1;
      });

      return {
        worker: clone(worker),
        range: { from: from || null, to: to || null },
        totals: {
          recordCount: records.length,
          inQuantity: dec.format(totalQ),
          inWeightKg: dec.format(totalW)
        },
        summary: summary,
        items: clone(sortedItems)
      };
    }

    function allWorkers(includeInactive) {
      return clone(workers.filter(function (w) { return includeInactive ? true : w.active; }));
    }

    /* 时间段内全厂入库产量汇总：用于「导出职工产量」预览（职工人数 / 条数 / 按人规格汇总）。
       口径与 getWorkerProduction 一致，仅统计未删除的入库记录（不含出库）。 */
    async function workerProductionSummary(query) {
      const q = query || {};
      const from = String(q.from || '').trim();
      const to = String(q.to || '').trim();
      await guardRead();
      lastUpdatedAt = new Date();

      const byWorker = new Map();
      let recordCount = 0;
      if (!demo.empty) {
        workerProductions.forEach(function (wp) {
          if (wp.deletedAt) return;
          if (from && wp.occurredOn < from) return;
          if (to && wp.occurredOn > to) return;
          recordCount += 1;
          let entry = byWorker.get(wp.workerId);
          if (!entry) {
            entry = {
              workerId: wp.workerId,
              workerName: wp.workerName,
              recordCount: 0,
              inQuantity: dec.ZERO,
              inWeightKg: dec.ZERO,
              byMaterial: new Map()
            };
            byWorker.set(wp.workerId, entry);
          }
          const qVal = dec.parse(wp.quantity) || dec.ZERO;
          const wVal = dec.parse(wp.weightKg) || dec.ZERO;
          entry.recordCount += 1;
          entry.inQuantity += qVal;
          entry.inWeightKg += wVal;
          const key = wp.materialName.trim().toLowerCase();
          let agg = entry.byMaterial.get(key);
          if (!agg) {
            agg = { materialName: wp.materialName, recordCount: 0, quantity: dec.ZERO, weightKg: dec.ZERO };
            entry.byMaterial.set(key, agg);
          }
          agg.recordCount += 1;
          agg.quantity += qVal;
          agg.weightKg += wVal;
        });
      }

      let totalQ = dec.ZERO;
      let totalW = dec.ZERO;
      const items = Array.from(byWorker.values()).map(function (entry) {
        totalQ += entry.inQuantity;
        totalW += entry.inWeightKg;
        const specs = Array.from(entry.byMaterial.values()).sort(function (a, b) {
          return a.materialName.localeCompare(b.materialName, 'zh-Hans-CN');
        }).map(function (agg) {
          return {
            materialName: agg.materialName,
            recordCount: agg.recordCount,
            quantity: dec.format(agg.quantity),
            weightKg: dec.format(agg.weightKg)
          };
        });
        return {
          workerId: entry.workerId,
          workerName: entry.workerName,
          recordCount: entry.recordCount,
          inQuantity: dec.format(entry.inQuantity),
          inWeightKg: dec.format(entry.inWeightKg),
          specs: specs
        };
      }).sort(function (a, b) {
        return a.workerName.localeCompare(b.workerName, 'zh-Hans-CN');
      });

      return {
        range: { from: from || null, to: to || null },
        workerCount: items.length,
        recordCount: recordCount,
        inQuantity: dec.format(totalQ),
        inWeightKg: dec.format(totalW),
        items: items
      };
    }

    function searchWorkers(keyword) {
      const key = String(keyword || '').trim().toLowerCase();
      return clone(workers.filter(function (w) {
        if (!w.active) return false;
        if (!key) return true;
        const phone = String(w.phone || '').toLowerCase();
        return w.name.toLowerCase().indexOf(key) >= 0 || w.id.toLowerCase().indexOf(key) >= 0 || phone.indexOf(key) >= 0;
      }));
    }

    /* ---------- 账号管理（仅 admin） ---------- */

    function sanitizeUser(u) {
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        role: u.role,
        enabled: u.enabled,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt
      };
    }

    async function listUsers() {
      await guardRead();
      requireAdmin();
      lastUpdatedAt = new Date();
      return users.filter(function (u) { return !u.deletedAt; }).map(sanitizeUser);
    }

    async function createUser(input) {
      await guardWrite();
      requireAdmin();
      const username = String((input && input.username) || '').trim();
      const displayName = String((input && input.displayName) || '').trim();
      const role = input && input.role !== undefined ? String(input.role).trim() : 'logger';
      const password = String((input && input.password) || '');
      if (!username || username.length > 32) {
        throw fail('VALIDATION_ERROR', '用户名不能为空且不超过 32 字。', { field: 'username' });
      }
      if (users.some(function (u) { return !u.deletedAt && u.username.toLowerCase() === username.toLowerCase(); })) {
        throw fail('VALIDATION_ERROR', '用户名「' + username + '」已存在。', { field: 'username' });
      }
      if (!displayName || displayName.length > 30) {
        throw fail('VALIDATION_ERROR', '显示名不能为空且不超过 30 字。', { field: 'displayName' });
      }
      if (role !== 'logger') {
        throw fail('VALIDATION_ERROR', '仅允许新增录入员（logger）账号，老板账号全局唯一。', { field: 'role' });
      }
      if (password.length < 6) {
        throw fail('VALIDATION_ERROR', '初始密码长度至少为 6 位。', { field: 'password' });
      }
      userSeq += 1;
      const now = new Date().toISOString();
      const record = {
        id: 'u-' + username + '-' + userSeq,
        username: username,
        displayName: displayName,
        role: 'logger',
        password: password,
        enabled: true,
        deletedAt: null,
        createdAt: now,
        updatedAt: now
      };
      users.push(record);
      lastUpdatedAt = new Date();
      return sanitizeUser(record);
    }

    async function updateUser(id, patch) {
      await guardWrite();
      requireAdmin();
      const target = users.find(function (u) { return !u.deletedAt && u.id === id; });
      if (!target) throw fail('NOT_FOUND', '账号不存在。');
      const p = patch || {};
      if (p.role !== undefined && String(p.role) !== target.role) {
        throw fail('VALIDATION_ERROR', '不支持修改账号角色。', { field: 'role' });
      }
      const nextEnabled = p.enabled !== undefined ? !!p.enabled : target.enabled;
      if (target.role === 'admin' && !nextEnabled) {
        throw fail('VALIDATION_ERROR', '老板账号（admin）不可停用。');
      }
      if (p.displayName !== undefined) {
        const dn = String(p.displayName || '').trim();
        if (!dn || dn.length > 30) {
          throw fail('VALIDATION_ERROR', '显示名不能为空且不超过 30 字。', { field: 'displayName' });
        }
        target.displayName = dn;
      }
      target.enabled = nextEnabled;
      target.updatedAt = new Date().toISOString();
      lastUpdatedAt = new Date();
      return sanitizeUser(target);
    }

    async function deleteUser(id) {
      await guardWrite();
      requireAdmin();
      const target = users.find(function (u) { return !u.deletedAt && u.id === id; });
      if (!target) throw fail('NOT_FOUND', '账号不存在。');
      if (target.role === 'admin') {
        throw fail('VALIDATION_ERROR', '老板账号（admin）不可删除。');
      }
      const now = new Date().toISOString();
      target.deletedAt = now;
      target.enabled = false;
      target.updatedAt = now;
      lastUpdatedAt = new Date();
      return { ok: true, id: target.id };
    }

    async function resetUserPassword(id, newPassword) {
      await guardWrite();
      requireAdmin();
      const target = users.find(function (u) { return !u.deletedAt && u.id === id; });
      if (!target) throw fail('NOT_FOUND', '账号不存在。');
      const pwd = String(newPassword || '');
      if (pwd.length < 6) {
        throw fail('VALIDATION_ERROR', '新密码长度至少为 6 位。', { field: 'newPassword' });
      }
      target.password = pwd;
      target.updatedAt = new Date().toISOString();
      lastUpdatedAt = new Date();
      return { ok: true };
    }

    /* ---------- 流水查询 ---------- */

    async function listMovements(query) {
      const q = query || {};
      const keyword = String(q.keyword || '').trim().toLowerCase();
      const direction = q.direction || '';
      const workerId = String(q.workerId || '').trim();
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
          const mat = (r.materialName || '').toLowerCase();
          const wName = (r.workerName || '').toLowerCase();
          const dest = (r.destination || '').toLowerCase();
          return mat.indexOf(keyword) >= 0 || wName.indexOf(keyword) >= 0 || dest.indexOf(keyword) >= 0;
        });
      }
      if (direction) list = list.filter(function (r) { return r.direction === direction; });
      if (workerId) list = list.filter(function (r) { return r.workerId === workerId; });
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
      const from = String(q.from || '').trim();
      const to = String(q.to || '').trim();
      const page = Math.max(1, Number(q.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));

      await guardRead();
      lastUpdatedAt = new Date();

      if (demo.empty) return { items: [], total: 0, page: 1, pageSize: pageSize };

      let source = activeRows();
      if (from) source = source.filter(function (r) { return r.occurredOn >= from; });
      if (to) source = source.filter(function (r) { return r.occurredOn <= to; });

      let list = groups(source);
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

    /* ---------- 本地预写同步账本（模拟 sync-journal.json） ---------- */

    function findJournalEntry(clientRequestId) {
      const id = String(clientRequestId || '');
      return syncJournal.find(function (entry) { return entry.clientRequestId === id; }) || null;
    }

    function nextRequestId() {
      let id;
      do {
        requestSeq += 1;
        id = 'req-' + Date.now().toString(36) + '-' + requestSeq.toString(36) + '-' +
          Math.random().toString(36).slice(2, 8);
      } while (syncJournal.some(function (entry) { return entry.clientRequestId === id; }) ||
        syncedRequestIds.has(id));
      return id;
    }

    /* 先本地校验，再按批次落一条账本；同一 clientRequestId 重复提交直接拒绝，避免重复入账 */
    function buildJournalEntry(payloads, clientRequestId) {
      const nowIso = new Date().toISOString();
      const first = payloads[0];
      const rawId = String(clientRequestId || '').trim();
      const id = rawId || nextRequestId();
      if (findJournalEntry(id) || syncedRequestIds.has(id)) {
        throw fail('VALIDATION_ERROR', 'clientRequestId 已存在，请勿重复提交。', { field: 'clientRequestId' });
      }
      return {
        clientRequestId: id,
        createdAt: nowIso,
        updatedAt: nowIso,
        status: 'pending',
        direction: first.direction,
        occurredOn: first.occurredOn,
        workerId: first.workerId || null,
        workerName: first.workerName || null,
        destination: first.destination || null,
        items: payloads.map(function (payload) {
          return {
            materialName: payload.materialName,
            quantity: payload.quantity,
            weightKg: payload.weightKg
          };
        }),
        errorCode: null,
        errorMessage: null,
        syncedIds: []
      };
    }

    function markJournalSynced(entry, ids) {
      entry.status = 'synced';
      entry.syncedIds = (ids || []).slice();
      entry.errorCode = null;
      entry.errorMessage = null;
      entry.updatedAt = new Date().toISOString();
      syncedRequestIds.add(entry.clientRequestId);
    }

    function markJournalFailed(entry, err) {
      entry.status = 'failed';
      entry.errorCode = (err && err.code) || 'SYNC_FAILED';
      entry.errorMessage = (err && err.message) || '同步失败，请稍后重试。';
      entry.updatedAt = new Date().toISOString();
    }

    function removeJournalEntry(clientRequestId) {
      const id = String(clientRequestId || '');
      syncJournal = syncJournal.filter(function (entry) { return entry.clientRequestId !== id; });
    }

    function byCreatedAtAsc(a, b) {
      if (a.createdAt === b.createdAt) return 0;
      return a.createdAt < b.createdAt ? -1 : 1;
    }

    function applyValidatedRows(validated) {
      const now = new Date();
      const nowIso = now.toISOString();
      const ids = validated.map(function (payload) {
        seq += 1;
        const record = {
          id: 'mv-' + String(seq).padStart(3, '0'),
          ord: seq,
          direction: payload.direction,
          occurredOn: payload.occurredOn,
          materialName: payload.materialName,
          quantity: payload.quantity,
          weightKg: payload.weightKg,
          workerId: payload.workerId,
          workerName: payload.workerName,
          destination: payload.destination,
          createdByName: user.displayName,
          updatedByName: user.displayName,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null
        };
        rows.push(record);
        syncWorkerProduction(record, nowIso);
        return record.id;
      });
      lastUpdatedAt = now;
      return ids;
    }

    /* ---------- 写操作 ---------- */

    async function createMovement(input) {
      const payload = validateWrite(input);
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
      const entry = buildJournalEntry([payload], input && input.clientRequestId);
      syncJournal.push(entry);

      if (demo.offline) {
        return { offlineQueued: true, entry: clone(entry) };
      }

      try {
        await guardWrite();
        const before = groupState(activeRows(), payload.materialName);
        const sign = payload.direction === 'in' ? 1n : -1n;
        const after = {
          q: before.q + sign * dec.parse(payload.quantity),
          w: before.w + sign * dec.parse(payload.weightKg)
        };
        if (after.q < 0n || after.w < 0n) {
          throw stockError(payload.materialName, before, payload, after);
        }
        const ids = applyValidatedRows([payload]);
        const record = rows[rows.length - 1];
        markJournalSynced(entry, ids);
        return Object.assign(clone(record), { offlineQueued: false });
      } catch (err) {
        /* 明确业务错误让表单当场提示修正，账本不留下这条脏记录 */
        removeJournalEntry(entry.clientRequestId);
        throw err;
      }
    }

    async function createMovementsBatch(input) {
      const batch = input || {};
      const lines = Array.isArray(batch.items) ? batch.items : [];
      if (!lines.length) {
        throw fail('VALIDATION_ERROR', '至少需要录入一条物料明细。', { field: 'items' });
      }
      const validated = lines.map(function (line) {
        return validateWrite({
          direction: batch.direction,
          occurredOn: batch.occurredOn,
          workerId: batch.workerId,
          destination: batch.destination,
          materialName: line.materialName,
          quantity: line.quantity,
          weightKg: line.weightKg
        });
      });
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');

      const entry = buildJournalEntry(validated, batch.clientRequestId);
      syncJournal.push(entry);

      if (demo.offline) {
        return { offlineQueued: true, entry: clone(entry) };
      }

      try {
        await guardWrite();
        const simulated = activeRows().slice();
        validated.forEach(function (payload) {
          const before = groupState(simulated, payload.materialName);
          const sign = payload.direction === 'in' ? 1n : -1n;
          const after = {
            q: before.q + sign * dec.parse(payload.quantity),
            w: before.w + sign * dec.parse(payload.weightKg)
          };
          if (after.q < 0n || after.w < 0n) {
            throw stockError(payload.materialName, before, payload, after);
          }
          simulated.push({
            direction: payload.direction,
            materialName: payload.materialName,
            quantity: payload.quantity,
            weightKg: payload.weightKg,
            deletedAt: null
          });
        });

        const beforeCount = rows.length;
        const ids = applyValidatedRows(validated);
        const created = rows.slice(beforeCount).map(function (record) { return clone(record); });
        markJournalSynced(entry, ids);
        created.offlineQueued = false;
        return created;
      } catch (err) {
        removeJournalEntry(entry.clientRequestId);
        throw err;
      }
    }

    async function updateMovement(id, patch) {
      await guardWrite();
      const current = rows.find(function (r) { return r.id === id && !r.deletedAt; });
      if (!current) throw fail('NOT_FOUND', '流水不存在或已删除。');
      if (!patch || !Object.keys(patch).length) {
        throw fail('VALIDATION_ERROR', '至少需要修改一个业务字段。');
      }
      const merged = validateWrite(Object.assign({}, current, patch));
      const nowIso = new Date().toISOString();
      const next = Object.assign({}, current, {
        direction: merged.direction,
        occurredOn: merged.occurredOn,
        materialName: merged.materialName,
        quantity: merged.quantity,
        weightKg: merged.weightKg,
        workerId: merged.workerId,
        workerName: merged.workerName,
        destination: merged.destination,
        updatedByName: user.displayName,
        updatedAt: nowIso
      });
      const nextRows = rows.map(function (r) { return r.id === id ? next : r; });
      const names = [current.materialName, next.materialName];
      const others = activeRows().filter(function (r) { return r.id !== id; });
      names.forEach(function (name) {
        const before = groupState(others, name);
        const after = groupState(nextRows, name);
        if (after.q < 0n || after.w < 0n) {
          throw stockError(name, before, merged, after);
        }
      });
      rows = nextRows;
      syncWorkerProduction(next, nowIso);
      lastUpdatedAt = new Date();
      return clone(next);
    }

    async function deleteMovement(id) {
      await guardWrite();
      const current = rows.find(function (r) { return r.id === id && !r.deletedAt; });
      if (!current) throw fail('NOT_FOUND', '流水不存在或已删除。');
      const nowIso = new Date().toISOString();
      const deleted = Object.assign({}, current, {
        deletedAt: nowIso,
        deletedByName: user.displayName,
        updatedByName: user.displayName,
        updatedAt: nowIso
      });
      const nextRows = rows.map(function (r) { return r.id === id ? deleted : r; });
      const before = groupState(activeRows(), current.materialName);
      const after = groupState(nextRows, current.materialName);
      if (after.q < 0n || after.w < 0n) {
        throw stockError(current.materialName, before, current, after);
      }
      rows = nextRows;
      syncWorkerProduction(deleted, nowIso);
      lastUpdatedAt = new Date();
      return clone(current);
    }

    /* ---------- 同步只读查询 ---------- */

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

    function quickMaterials(direction) {
      const list = quickConfig[direction === 'out' ? 'out' : 'in'] || [];
      return list.slice();
    }

    function getQuickConfig() {
      return {
        in: quickConfig.in.slice(),
        out: quickConfig.out.slice(),
        allMaterials: materialPool()
      };
    }

    async function saveQuickConfig(direction, names) {
      await guardWrite();
      const dir = direction === 'out' ? 'out' : 'in';
      const seen = {};
      const next = [];
      (Array.isArray(names) ? names : []).forEach(function (name) {
        const value = String(name || '').trim();
        if (!value) return;
        const canonical = findMaterial(value);
        if (!canonical) return;
        const key = canonical.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        next.push(canonical);
      });
      quickConfig[dir] = next;
      lastUpdatedAt = new Date();
      lastMasterCacheAt = lastUpdatedAt;
      return next.slice();
    }

    function materialExists(name) {
      if (findMaterial(name)) return true;
      const key = String(name || '').trim().toLowerCase();
      return activeRows().some(function (r) { return r.materialName.trim().toLowerCase() === key; });
    }

    async function createMaterial(name, options) {
      await guardWrite();
      if (!user || (user.role !== 'logger' && user.role !== 'admin')) {
        throw fail('FORBIDDEN', '仅录入员或老板账号可新建物料。');
      }
      const value = String(name || '').trim();
      if (!value) throw fail('VALIDATION_ERROR', '物料名称不能为空。', { field: 'materialName' });
      if (findMaterial(value)) {
        throw fail('VALIDATION_ERROR', '物料「' + value + '」已存在。', { field: 'materialName' });
      }
      master.push(value);
      const opts = options || {};
      if (opts.addToIn && quickConfig.in.indexOf(value) < 0) quickConfig.in.push(value);
      if (opts.addToOut && quickConfig.out.indexOf(value) < 0) quickConfig.out.push(value);
      lastUpdatedAt = new Date();
      lastMasterCacheAt = lastUpdatedAt;
      return value;
    }

    function allMaterials() {
      return materialPool();
    }

    function countMovements() {
      return activeRows().length;
    }

    /* ---------- 本地预写同步账本读写 ---------- */

    function listSyncJournal() {
      const counts = { pending: 0, failed: 0, synced: 0 };
      syncJournal.forEach(function (entry) {
        if (counts[entry.status] !== undefined) counts[entry.status] += 1;
      });
      const entries = clone(syncJournal).sort(function (a, b) {
        if (a.createdAt === b.createdAt) return 0;
        return a.createdAt < b.createdAt ? 1 : -1;
      });
      return {
        online: !demo.offline,
        lastMasterCacheAt: lastMasterCacheAt,
        counts: counts,
        entries: entries
      };
    }

    let syncInFlight = null;

    async function syncPending() {
      if (demo.offline) throw fail('NETWORK_ERROR', '网络不可用，待同步记录已保留在本地。');
      if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再同步。');
      if (!user) throw fail('UNAUTHORIZED', '请先登录。');
      if (syncInFlight) return syncInFlight;

      syncInFlight = (async function () {
        const pending = syncJournal.filter(function (entry) { return entry.status === 'pending'; });
        const ordered = pending
          .filter(function (entry) { return entry.direction === 'in'; })
          .sort(byCreatedAtAsc)
          .concat(pending
            .filter(function (entry) { return entry.direction === 'out'; })
            .sort(byCreatedAtAsc));

        let syncedCount = 0;
        let failedCount = 0;

        for (let i = 0; i < ordered.length; i += 1) {
          const entry = ordered[i];
          /* 幂等：同一 clientRequestId 已在服务端入账（例如上次超时但实际成功）时直接留底 */
          if (syncedRequestIds.has(entry.clientRequestId)) {
            entry.status = 'synced';
            entry.updatedAt = new Date().toISOString();
            continue;
          }
          if (entry.status !== 'pending') continue;
          await delay(120);
          if (demo.tokenExpired) throw fail('UNAUTHORIZED', '登录已过期，请重新登录后再同步。');
          /* 异步等待后再复检一次，防止并发入账 */
          if (syncedRequestIds.has(entry.clientRequestId) || entry.status !== 'pending') continue;
          try {
            const validated = entry.items.map(function (item) {
              return validateWrite({
                direction: entry.direction,
                occurredOn: entry.occurredOn,
                workerId: entry.workerId,
                destination: entry.destination,
                materialName: item.materialName,
                quantity: item.quantity,
                weightKg: item.weightKg
              });
            });

            const simulated = activeRows().slice();
            validated.forEach(function (payload) {
              const before = groupState(simulated, payload.materialName);
              const sign = payload.direction === 'in' ? 1n : -1n;
              const after = {
                q: before.q + sign * dec.parse(payload.quantity),
                w: before.w + sign * dec.parse(payload.weightKg)
              };
              if (after.q < 0n || after.w < 0n) {
                throw stockError(payload.materialName, before, payload, after);
              }
              simulated.push({
                direction: payload.direction,
                materialName: payload.materialName,
                quantity: payload.quantity,
                weightKg: payload.weightKg,
                deletedAt: null
              });
            });

            const ids = applyValidatedRows(validated);
            markJournalSynced(entry, ids);
            syncedCount += 1;
          } catch (err) {
            /* 单条失败（如出库结存不足）只标记该条，不阻塞后续记录继续推送 */
            markJournalFailed(entry, err);
            failedCount += 1;
          }
        }

        const snapshot = listSyncJournal();
        return { syncedCount: syncedCount, failedCount: failedCount, entries: snapshot.entries };
      })();

      try {
        return await syncInFlight;
      } finally {
        syncInFlight = null;
      }
    }

    async function retrySyncItem(clientRequestId) {
      const entry = findJournalEntry(clientRequestId);
      if (!entry) throw fail('NOT_FOUND', '同步记录不存在。');
      if (entry.status !== 'failed') {
        throw fail('VALIDATION_ERROR', '只有同步失败的记录可以重试。');
      }
      entry.status = 'pending';
      entry.errorCode = null;
      entry.errorMessage = null;
      entry.updatedAt = new Date().toISOString();
      return syncPending();
    }

    function deleteSyncItem(clientRequestId) {
      const entry = findJournalEntry(clientRequestId);
      if (!entry) throw fail('NOT_FOUND', '同步记录不存在。');
      if (entry.status === 'synced') {
        throw fail('VALIDATION_ERROR', '已同步的记录只做留底，不能删除。');
      }
      removeJournalEntry(entry.clientRequestId);
      return { ok: true, clientRequestId: entry.clientRequestId };
    }

    function enterOfflineCachedSession() {
      let account = users.find(function (u) {
        return !u.deletedAt && u.enabled && u.role === 'logger';
      });
      if (!account) {
        account = users.find(function (u) { return !u.deletedAt && u.enabled; });
      }
      if (!account) throw fail('NOT_FOUND', '本地没有可用的登录缓存，请联网登录一次。');
      demo.offline = true;
      demo.tokenExpired = false;
      user = {
        id: account.id,
        username: account.username,
        displayName: account.displayName,
        role: account.role
      };
      lastUpdatedAt = new Date();
      return { offline: true, user: clone(user), lastMasterCacheAt: lastMasterCacheAt };
    }

    return {
      login: login,
      logout: logout,
      changePassword: changePassword,
      listWorkers: listWorkers,
      createWorker: createWorker,
      updateWorker: updateWorker,
      deleteWorker: deleteWorker,
      getWorkerProduction: getWorkerProduction,
      workerProductionSummary: workerProductionSummary,
      allWorkers: allWorkers,
      searchWorkers: searchWorkers,
      listUsers: listUsers,
      createUser: createUser,
      updateUser: updateUser,
      deleteUser: deleteUser,
      resetUserPassword: resetUserPassword,
      listMovements: listMovements,
      createMovement: createMovement,
      createMovementsBatch: createMovementsBatch,
      updateMovement: updateMovement,
      deleteMovement: deleteMovement,
      listStock: listStock,
      statsToday: statsToday,
      balanceFor: balanceFor,
      movementById: movementById,
      searchMaterials: searchMaterials,
      quickMaterials: quickMaterials,
      getQuickConfig: getQuickConfig,
      saveQuickConfig: saveQuickConfig,
      createMaterial: createMaterial,
      materialExists: materialExists,
      allMaterials: allMaterials,
      countMovements: countMovements,
      listSyncJournal: listSyncJournal,
      syncPending: syncPending,
      retrySyncItem: retrySyncItem,
      deleteSyncItem: deleteSyncItem,
      enterOfflineCachedSession: enterOfflineCachedSession,
      setDemo: function (key, value) { demo[key] = !!value; },
      getDemo: function () { return Object.assign({}, demo); },
      reset: reset,
      getUser: function () { return user ? clone(user) : null; },
      getLastUpdatedAt: function () { return lastUpdatedAt; }
    };
  };
})(window.Proto);
