const { allocateBrewNumber } = require('./brew-numbering');
const profiles = require('./grinding');
const express = require('express');
const path = require('path');
const mysql = require('mysql2/promise');
const { databaseConfig } = require('./db-config');
const { installAuth } = require('./auth');
const { isObject, isId, isFlag, isNotes, validPathId, validateBrew, validateBean, validateDripper } = require('./validation');

function createApp({ pool: injectedPool, env = process.env, logger = console.error } = {}) {
// CSRF is enforced by installAuth: session token + Origin validation; see auth integration tests.
const app = express(); // nosemgrep: javascript.express.security.audit.express-check-csurf-middleware-usage.express-check-csurf-middleware-usage
app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));
app.use(express.static(path.join(__dirname, '../frontend')));

const pool = injectedPool || mysql.createPool({
  ...databaseConfig(env),
  waitForConnections: true,
  connectionLimit: 10,
});

// Process health only: do not query or expose database details here.
app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'brewfolio' });
});

installAuth(app, pool, env);
if (env.MCP_ENABLED && !['true','false'].includes(env.MCP_ENABLED)) throw new Error('MCP_ENABLED must be true or false');
if (env.MCP_ENABLED === 'true') {
  if (!env.APP_ORIGIN) throw new Error('MCP OAuth requires APP_ORIGIN');
  require('../mcp/oauth').createOAuthProvider(pool, env).install(app);
}

// Fall back only for the specific V008 column, never for connection failures.
function missingColumn(err, name) {
  return (err.code === 'ER_BAD_FIELD_ERROR' || err.errno === 1054)
    && (err.sqlMessage || err.message || '').split("'")[1]?.split('.').pop() === name;
}
function migrationRequired(res) {
  return res.status(503).json({code:'V008_REQUIRED',error:'資料庫需更新至 V008'});
}

async function ownedDripper(conn, id, ownerId) {
  if (id === null) return true;
  // TiDB does not support FOR SHARE. Use its supported locking read to protect references.
  const [[row]] = await conn.query('SELECT id FROM drippers WHERE id = ? AND owner_id = ? FOR UPDATE', [id, ownerId]);
  return Boolean(row);
}

// ── Brews ────────────────────────────────────────────────

async function syncDerivedBrews(conn, sourceId, change, values, ownerId) {
  const updateSql = change === 'bean-and-dripper'
    ? 'UPDATE brews SET bean_id = ?, beans_name = ?, process = ?, roast_level = ?, dripper_id = ? WHERE id IN (?) AND owner_id = ?'
    : change === 'dripper'
      ? 'UPDATE brews SET dripper_id = ? WHERE id IN (?) AND owner_id = ?'
      : null;
  if (!updateSql) throw new Error('Unknown derived brew update');
  const visited = new Set([Number(sourceId)]);
  let parents = [Number(sourceId)];
  let count = 0;
  while (parents.length) {
    // Lock each generation so concurrent "brew again" inserts wait for the correction.
    const [children] = await conn.query(
      'SELECT id FROM brews WHERE source_brew_id IN (?) AND owner_id = ? ORDER BY id FOR UPDATE', [parents, ownerId]
    );
    const ids = children.map(row => row.id).filter(id => !visited.has(id));
    if (!ids.length) break;
    for (const id of ids) visited.add(id);
    await conn.query(updateSql, [...values, ids, ownerId]);
    count += ids.length;
    parents = ids;
  }
  return count;
}

// GET 列表：優先從 myBeans 取豆款資料，找不到才 fallback 到 brews 快照
app.get('/api/brews', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT b.id, b.display_number, b.brewed_at, b.H_I, b.starred, b.notes,
              b.dripper_id, d.name AS dripper_name, d.material AS dripper_material,
              TRIM(CONCAT_WS(' ',
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.beans_name, b.beans_name),
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.process,    b.process),
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.roast_level,b.roast_level)
              )) AS beans_display
       FROM brews b
       LEFT JOIN myBeans mb ON b.bean_id = mb.id AND mb.owner_id = b.owner_id
       LEFT JOIN drippers d ON b.dripper_id = d.id AND d.owner_id = b.owner_id
       WHERE b.owner_id = ?
       ORDER BY b.brewed_at DESC`, [req.user.id]
    );
    res.json(rows.map(r => ({ ...r, beans_display: r.beans_display || '未知豆款' })));
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// GET 單筆：優先從 myBeans 取豆款資料，找不到才 fallback 到 brews 快照
app.get('/api/brews/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  try {
    const detailSql = `SELECT b.id, b.display_number, b.brewed_at,
              b.bean_id, b.source_brew_id, source.display_number AS source_display_number, b.dripper_id,
              d.name AS dripper_name, d.material AS dripper_material,
              IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.beans_name, b.beans_name) AS beans_name,
              IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.process,    b.process)    AS process,
              IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.roast_level,b.roast_level) AS roast_level,
              TRIM(CONCAT_WS(' ',
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.beans_name, b.beans_name),
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.process,    b.process),
                IF(b.bean_id IS NOT NULL AND mb.id IS NOT NULL, mb.roast_level,b.roast_level)
              )) AS beans_display,
              b.grind, b.grinding, b.H_I AS H_I, b.bean_weight,
              b.water_vol, b.water_temp, b.ice_vol,
              b.sour, b.sweet, b.bitter, b.richness, b.aroma, b.notes, b.starred
       FROM brews b
       LEFT JOIN myBeans mb ON b.bean_id = mb.id AND mb.owner_id = b.owner_id
       LEFT JOIN drippers d ON b.dripper_id = d.id AND d.owner_id = b.owner_id
       LEFT JOIN brews source ON source.id = b.source_brew_id AND source.owner_id = b.owner_id
       WHERE b.id = ? AND b.owner_id = ?`;
    const args = [req.params.id, req.user.id];
    let brew;
    try {
      [[brew]] = await pool.query(detailSql, args);
    } catch (err) {
      if (!missingColumn(err,'grinding')) throw err;
      [[brew]] = await pool.query(detailSql.replace('b.grinding','NULL AS grinding'), args);
    }
    if (!brew) return res.status(404).json({ error: 'Not found' });
    const [pours] = await pool.query(
      'SELECT * FROM pours WHERE brew_id = ? ORDER BY pour_order ASC',
      [req.params.id]
    );
    res.json({ ...brew, grinding: JSON.parse(brew.grinding || 'null'), pours });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// POST 新增沖煮：收 bean_id，自動快照豆款資訊
async function saveBrew(req, res, editing = false) {
  if (editing && !validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  if (editing && !Array.isArray(req.body?.pours)) return res.status(400).json({ error: '請提供完整注水資料' });
  const validated = validateBrew(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const { brew, pours, warnings } = validated;
  const sourceId = brew.source_brew_id;
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    let existing;
    let displayNumber = editing ? null : await allocateBrewNumber(conn, req.user.id);
    if (editing) {
      [[existing]] = await conn.query('SELECT * FROM brews WHERE id = ? AND owner_id = ? FOR UPDATE', [req.params.id, req.user.id]);
      if (!existing) {
        await conn.rollback();
        return res.status(404).json({ error: '找不到沖煮紀錄' });
      }
    }
    if (editing) displayNumber = existing.display_number ?? null;
    if (!editing && sourceId !== null) {
      const [[source]] = await conn.query('SELECT id FROM brews WHERE id = ? AND owner_id = ? FOR UPDATE', [sourceId, req.user.id]);
      if (!source) {
        await conn.rollback();
        return res.status(400).json({ error: '來源紀錄已不存在，請移除來源連結後再儲存' });
      }
    }

    // 快照：從 myBeans 撈當下的豆款資料
    let beans_name = null, process = null, roast_level = null;
    if (editing && brew.bean_id === null && existing.bean_id === null) {
      ({ beans_name, process, roast_level } = existing);
    }
    if (brew.bean_id) {
      const [[bean]] = await conn.query(
        'SELECT beans_name, process, roast_level FROM myBeans WHERE id = ? AND owner_id = ? FOR UPDATE',
        [brew.bean_id, req.user.id]
      );
      if (!bean) {
        await conn.rollback();
        return res.status(400).json({ error: '豆款已不存在，請重新選擇豆款' });
      }
      ({ beans_name, process, roast_level } = bean);
    }

    if (!await ownedDripper(conn, brew.dripper_id, req.user.id)) {
      await conn.rollback();
      return res.status(400).json({ error: '濾杯不存在或無法使用' });
    }

    const grinding = brew.grinding === undefined
      ? existing?.grinding ?? null
      : brew.grinding ? JSON.stringify(brew.grinding) : null;
    let brewId;
    let syncedCount = 0;
    if (editing) {
      await conn.query(
        `UPDATE brews SET bean_id = ?, beans_name = ?, process = ?, roast_level = ?,
          grind = ?, grinding = ?, H_I = ?, bean_weight = ?, water_vol = ?, water_temp = ?, ice_vol = ?,
          sour = ?, sweet = ?, bitter = ?, richness = ?, aroma = ?, notes = ?, dripper_id = ?
          WHERE id = ? AND owner_id = ?`,
        [brew.bean_id, beans_name, process, roast_level, brew.grind, grinding, brew.H_I, brew.bean_weight,
          brew.water_vol, brew.water_temp, brew.ice_vol, brew.sour, brew.sweet, brew.bitter,
          brew.richness, brew.aroma, brew.notes, brew.dripper_id, req.params.id, req.user.id]
      );
      brewId = Number(req.params.id);
      syncedCount = await syncDerivedBrews(conn, brewId,
        'bean-and-dripper',
        [brew.bean_id, beans_name, process, roast_level, brew.dripper_id], req.user.id);
      await conn.query('DELETE FROM pours WHERE brew_id = ?', [brewId]);
    } else {
      const [result] = await conn.query(
        `INSERT INTO brews
           (bean_id, beans_name, process, roast_level,
            grind, grinding, H_I, bean_weight, water_vol, water_temp, ice_vol,
            sour, sweet, bitter, richness, aroma, notes, dripper_id, display_number, source_brew_id, owner_id)
         VALUES (?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          brew.bean_id, beans_name, process, roast_level,
          brew.grind, grinding, brew.H_I, brew.bean_weight,
          brew.water_vol, brew.water_temp, brew.ice_vol,
          brew.sour, brew.sweet, brew.bitter, brew.richness, brew.aroma,
          brew.notes || null, brew.dripper_id, displayNumber, sourceId, req.user.id,
        ]
      );
      brewId = result.insertId;
    }

    for (const p of pours) {
      await conn.query(
        'INSERT INTO pours (brew_id, pour_order, volume_ml, duration_s, wait_s) VALUES (?, ?, ?, ?, ?)',
        [brewId, p.pour_order, p.volume_ml, p.duration_s, p.wait_s]
      );
    }

    await conn.commit();
    res.json({ id: brewId, display_number: displayNumber, warnings, synced_count: syncedCount });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    if (missingColumn(err,'grinding') || missingColumn(err,'grind')) return migrationRequired(res);
    if (err.code === 'BREW_NUMBER_MIGRATION_REQUIRED') {
      return res.status(503).json({ error: '紀錄編號功能需要先完成資料庫 migration' });
    }
    if (err.code === 'ER_NO_REFERENCED_ROW_2' && err.message.includes('fk_brews_dripper')) {
      return res.status(400).json({ error: '濾杯已不存在，請重新選擇' });
    }
    // Keep SQL, parameters, notes and credentials out of both logs and browser errors.
    const code = typeof err.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(err.code) ? err.code : 'DATABASE_ERROR';
    logger(`[brewfolio] save_brew failed: ${code}`);
    res.status(500).json({ error: '資料操作失敗，請稍後重試' });
  } finally {
    if (conn) conn.release();
  }
}

app.post('/api/brews', (req, res) => saveBrew(req, res));
app.put('/api/brews/:id', (req, res) => saveBrew(req, res, true));

app.patch('/api/brews/:id/dripper', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  const id = isObject(req.body) ? req.body.dripper_id : undefined;
  if (id !== null && !isId(id)) return res.status(400).json({ error: '濾杯 ID 不正確' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[brew]] = await conn.query('SELECT id FROM brews WHERE id = ? AND owner_id = ? FOR UPDATE', [req.params.id, req.user.id]);
    if (!brew) {
      await conn.rollback();
      return res.status(404).json({ error: '找不到沖煮紀錄' });
    }
    if (!await ownedDripper(conn, id, req.user.id)) {
      await conn.rollback();
      return res.status(400).json({ error: '濾杯不存在或無法使用' });
    }
    await conn.query('UPDATE brews SET dripper_id = ? WHERE id = ? AND owner_id = ?', [id, req.params.id, req.user.id]);
    const syncedCount = await syncDerivedBrews(conn, req.params.id, 'dripper', [id], req.user.id);
    await conn.commit();
    res.json({ ok: true, synced_count: syncedCount });
  } catch (err) {
    if (conn) await conn.rollback();
    if (err.code === 'ER_NO_REFERENCED_ROW_2') return res.status(400).json({ error: '濾杯已不存在，請重新選擇' });
    res.status(500).json({ error: '資料操作失敗，請稍後重試' });
  } finally {
    if (conn) conn.release();
  }
});

// PATCH 更新 notes
app.patch('/api/brews/:id/notes', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  try {
    if (!isObject(req.body) || !Object.hasOwn(req.body, 'notes') || !isNotes(req.body.notes))
      return res.status(400).json({ error: '備註必須是文字或 null，且不可超過 65535 UTF-8 bytes' });
    const { notes } = req.body;
    const [result] = await pool.query(
      'UPDATE brews SET notes = ? WHERE id = ? AND owner_id = ?',
      [notes ?? null, req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// PATCH 更新 starred 狀態
app.patch('/api/brews/:id/starred', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  try {
    const starred = isObject(req.body) ? req.body.starred : undefined;
    if (!isFlag(starred))
      return res.status(400).json({ error: 'starred must be boolean' });
    const [result] = await pool.query(
      'UPDATE brews SET starred = ? WHERE id = ? AND owner_id = ?',
      [starred ? 1 : 0, req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, starred: starred ? 1 : 0 });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// DELETE 刪除沖煮
app.delete('/api/brews/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[brew]] = await conn.query('SELECT id FROM brews WHERE id = ? AND owner_id = ? FOR UPDATE', [req.params.id, req.user.id]);
    if (!brew) { await conn.rollback(); return res.status(404).json({ error: 'Not found' }); }
    await conn.query('DELETE FROM pours WHERE brew_id = ?', [req.params.id]);
    const [result] = await conn.query('DELETE FROM brews WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
    if (result.affectedRows === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Not found' });
    }
    await conn.commit();
    res.json({ ok: true });
  } catch (err) {
    if (conn) await conn.rollback();
    res.status(500).json({ error: '資料操作失敗，請稍後重試' });
  } finally {
    if (conn) conn.release();
  }
});

// ── Beans ────────────────────────────────────────────────

// GET 所有豆款
app.get('/api/beans', async (req, res) => {
  try {
    let rows;
    try {
      [rows] = await pool.query(
        'SELECT id, beans_name, process, roast_level, is_finished, details FROM myBeans WHERE owner_id = ? ORDER BY is_finished ASC, beans_name ASC', [req.user.id]
      );
    } catch (err) {
      if (!missingColumn(err,'details')) throw err;
      [rows] = await pool.query(
        'SELECT id, beans_name, process, roast_level, is_finished FROM myBeans WHERE owner_id = ? ORDER BY is_finished ASC, beans_name ASC', [req.user.id]
      );
      return res.json(rows.map(row => ({...row, details_available:false})));
    }
    res.json(rows.map(row => ({...row, details: JSON.parse(row.details || 'null')})));
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// POST 新增豆款
app.post('/api/beans', async (req, res) => {
  const validated = validateBean(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const { beans_name, process, roast_level } = validated.bean;
  try {
    const [result] = await pool.query(
      'INSERT INTO myBeans (beans_name, process, roast_level, owner_id) VALUES (?, ?, ?, ?)',
      [beans_name, process, roast_level, req.user.id]
    );
    res.json({ id: result.insertId });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// PUT 編輯豆款
app.put('/api/beans/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  const validated = validateBean(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const { beans_name, process, roast_level } = validated.bean;
  const details = req.body.details;
  if (details !== undefined && !profiles.details(details)) return res.status(400).json({error:'豆款詳情格式錯誤，最多 20 組研磨設定'});
  try {
    const [result] = details === undefined
      ? await pool.query('UPDATE myBeans SET beans_name = ?, process = ?, roast_level = ? WHERE id = ? AND owner_id = ?',
          [beans_name, process, roast_level, req.params.id, req.user.id])
      : await pool.query('UPDATE myBeans SET beans_name = ?, process = ?, roast_level = ?, details = ? WHERE id = ? AND owner_id = ?',
          [beans_name, process, roast_level, JSON.stringify(details), req.params.id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    if (missingColumn(err,'details')) return migrationRequired(res);
    res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// PATCH 用完狀態：保留豆款及所有歷史關聯
app.patch('/api/beans/:id/finished', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  const finished = isObject(req.body) ? req.body.is_finished : undefined;
  if (!isFlag(finished)) return res.status(400).json({ error: 'is_finished 必須是 boolean 或 0/1' });
  try {
    const [result] = await pool.query('UPDATE myBeans SET is_finished = ? WHERE id = ? AND owner_id = ?', [finished ? 1 : 0, req.params.id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, is_finished: finished ? 1 : 0 });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

// DELETE 只刪除未被沖煮紀錄使用的豆款，避免切斷歷史關聯
app.delete('/api/beans/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[bean]] = await conn.query('SELECT id FROM myBeans WHERE id = ? AND owner_id = ? FOR UPDATE', [req.params.id, req.user.id]);
    if (!bean) {
      await conn.rollback();
      return res.status(404).json({ error: 'Not found' });
    }
    const [[used]] = await conn.query('SELECT id FROM brews WHERE bean_id = ? LIMIT 1 FOR UPDATE', [req.params.id]);
    if (used) {
      await conn.rollback();
      return res.status(409).json({ error: '此豆款已有沖煮紀錄，請改為標示已用完，以保留歷史關聯' });
    }
    await conn.query('DELETE FROM myBeans WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
    await conn.commit();
    res.json({ ok: true });
  } catch (err) {
    if (conn) await conn.rollback();
    res.status(500).json({ error: '資料操作失敗，請稍後重試' });
  } finally {
    if (conn) conn.release();
  }
});

// The first grinder is the default. Compare revisions to prevent lost edits.
app.get('/api/grinders', async (req,res) => {
  try {
    const [[row]] = await pool.query('SELECT grinders FROM users WHERE id = ?', [req.user.id]);
    res.json(JSON.parse(row.grinders || '{"revision":0,"items":[]}'));
  } catch (err) {
    if (missingColumn(err,'grinders')) return migrationRequired(res);
    res.status(500).json({error:'磨豆機載入失敗'}); }
});
app.put('/api/grinders', async (req,res) => {
  const {items,revision} = req.body || {};
  if (!profiles.machines(items) || !Number.isSafeInteger(revision) || revision < 0) return res.status(400).json({error:'磨豆機資料不正確或超過容量'});
  const next = JSON.stringify({items,revision:revision+1});
  if (Buffer.byteLength(next)>65535) return res.status(400).json({error:'磨豆機資料超過容量'});
  try {
    const [result] = await pool.query(`UPDATE users SET grinders = ? WHERE id = ?
      AND COALESCE(CAST(JSON_EXTRACT(grinders, '$.revision') AS UNSIGNED), 0) = ?`, [next,req.user.id,revision]);
    if (!result.affectedRows) return res.status(409).json({error:'資料已變更，請重新開啟磨豆機管理'});
    res.json({items,revision:revision+1});
  } catch (err) {
    if (missingColumn(err,'grinders')) return migrationRequired(res);
    res.status(500).json({error:'磨豆機儲存失敗'}); }
});

// ── Drippers ─────────────────────────────────────────────
app.get('/api/drippers', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, name, material FROM drippers WHERE owner_id = ? ORDER BY name, material, id', [req.user.id]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

app.post('/api/drippers', async (req, res) => {
  const { name, material, error } = validateDripper(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const [result] = await pool.query('INSERT INTO drippers (name, material, owner_id) VALUES (?, ?, ?)', [name, material, req.user.id]);
    res.status(201).json({ id: result.insertId, name, material });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

app.put('/api/drippers/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  const { name, material, error } = validateDripper(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const [result] = await pool.query('UPDATE drippers SET name = ?, material = ? WHERE id = ? AND owner_id = ?', [name, material, req.params.id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: '找不到濾杯' });
    res.json({ id: Number(req.params.id), name, material });
  } catch (err) { res.status(500).json({ error: '資料操作失敗，請稍後重試' }); }
});

app.delete('/api/drippers/:id', async (req, res) => {
  if (!validPathId(req.params.id)) return res.status(400).json({ error: 'ID 必須是正整數' });
  try {
    const [result] = await pool.query('DELETE FROM drippers WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: '找不到濾杯' });
    res.json({ ok: true });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ error: '已有沖煮紀錄使用此濾杯，無法刪除' });
    res.status(500).json({ error: '資料操作失敗，請稍後重試' });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
return app;
}

module.exports = { createApp };
