const mysql = require('mysql2/promise');
const { databaseConfig } = require('../db-config');
const { ownerForIdentity } = require('../../mcp/identity');
const demoFixtures = require('./demo-data');
const { sqlFilters, beanMatches, baseMatches, refinementMatches } = require('./search');
const { planSearch } = require('./search-aliases');
const { metricSql, summarize } = require('./brew-metrics');

// A pool connects to one server kind. Detect it from the server, never a tool argument.
const databaseKinds = new WeakMap();
async function databaseKind(pool, conn) {
  if (!databaseKinds.has(pool)) {
    databaseKinds.set(pool, (async () => {
      const [[row]] = await conn.query('SELECT VERSION() AS version');
      if (typeof row?.version !== 'string') throw new Error('Database version unavailable');
      return /tidb/i.test(row.version) ? 'tidb' : 'mysql';
    })());
  }
  const pending = databaseKinds.get(pool);
  try { return await pending; }
  catch (error) { if (databaseKinds.get(pool) === pending) databaseKinds.delete(pool); throw error; }
}

function createDemoRepository(fixtures = demoFixtures) {
  const attach = brew => {
    const bean = fixtures.beans.find(bean => bean.id === brew.bean_id);
    const dripper = fixtures.drippers.find(dripper => dripper.id === brew.dripper_id);
    return { ...brew, source_display_number: fixtures.brews.find(row => row.id === brew.source_brew_id)?.display_number ?? null, master_id: bean?.id ?? null, master_name: bean?.beans_name ?? null,
      master_process: bean?.process ?? null, master_roast: bean?.roast_level ?? null,
      master_finished: bean?.is_finished ?? null,
      saved_dripper_id: dripper?.id ?? null, dripper_name: dripper?.name ?? null, dripper_material: dripper?.material ?? null };
  };
  return {
    mode: 'demo',
    async search(filters) {
      const plan = planSearch(filters);
      if (!plan.ready) throw new Error('Search requires clarification');
      const excludedMissingMetadata = fixtures.brews.filter(brew => {
        const bean = fixtures.beans.find(bean => bean.id === brew.bean_id);
        return beanMatches(bean, filters, plan, false) &&
          baseMatches(brew, filters, fixtures.drippers.find(dripper => dripper.id === brew.dripper_id), plan) &&
          refinementMatches(brew, filters, plan) &&
          ((plan.text.process && !bean?.process?.trim()) || (plan.text.roast_level && !bean?.roast_level?.trim()));
      }).length;
      const beans = fixtures.beans.filter(bean => beanMatches(bean, filters, plan));
      const scope = fixtures.brews.filter(brew => beanMatches(fixtures.beans.find(bean => bean.id === brew.bean_id), filters, plan)
        && baseMatches(brew, filters, fixtures.drippers.find(dripper => dripper.id === brew.dripper_id), plan));
      const matches = scope.filter(brew => refinementMatches(brew, filters, plan));
      const summaries = beans.map(bean => {
        const rows = scope.filter(brew => brew.bean_id === bean.id);
        const rated = rows.filter(brew => brew.aroma !== null);
        return { ...bean, brew_count: rows.length, aroma_rated_count: rated.length,
          aroma_average: rated.length ? rated.reduce((sum, brew) => sum + brew.aroma, 0) / rated.length : null,
          aroma_at_least_4_count: rated.filter(brew => brew.aroma >= 4).length,
          starred_count: rows.filter(brew => brew.starred === 1).length,
          matching_count: rows.filter(brew => refinementMatches(brew, filters, plan)).length };
      });
      matches.sort((a, b) => (b.brewed_at || '').localeCompare(a.brewed_at || '') || b.id - a.id);
      const rows = matches.slice(filters.offset, filters.offset + filters.limit).map(attach);
      if (filters.include_pours) {
        const ids = new Set(rows.map(row => row.id)), grouped = new Map();
        for (const pour of fixtures.pours) if (ids.has(pour.brew_id)) {
          if (!grouped.has(pour.brew_id)) grouped.set(pour.brew_id, []);
          grouped.get(pour.brew_id).push({...pour});
        }
        for (const row of rows) row.pours = (grouped.get(row.id) || []).sort((a,b) => a.pour_order-b.pour_order || a.id-b.id);
      }
      return { total: matches.length, rows, beans: summaries.slice(0, 100), beansTruncated: summaries.length > 100,
        excludedMissingMetadata, summaryMetrics: filters.include_summary ? summarize(matches) : null };
    },
    async get(id) {
      const brew = fixtures.brews.find(brew => brew.id === id);
      return brew ? { ...attach(brew), pours: fixtures.pours.filter(pour => pour.brew_id === id).map(pour => ({ ...pour })) } : null;
    },
    async close() {},
  };
}

function createMysqlRepository(env = process.env, injectedPool, identity) {
  // No environment variable, tool argument, client ID or admin role can choose this owner.
  const ownerId = ownerForIdentity(identity);
  const pool = injectedPool || mysql.createPool({
    ...databaseConfig(env),
    user: env.MCP_DB_USER || env.DB_USER || 'root', password: env.MCP_DB_PASSWORD ?? env.DB_PASSWORD ?? '',
    connectionLimit: 4, connectTimeout: 5000,
    waitForConnections: true, queueLimit: 20, dateStrings: true,
  });
  const select = `b.*, mb.id AS master_id, mb.beans_name AS master_name,
    mb.process AS master_process, mb.roast_level AS master_roast, mb.is_finished AS master_finished,
    d.id AS saved_dripper_id, d.name AS dripper_name, d.material AS dripper_material,
    CASE WHEN source.owner_id = b.owner_id THEN b.source_brew_id ELSE NULL END AS source_brew_id,
    source.display_number AS source_display_number`;
  const dripperJoin = 'LEFT JOIN drippers d ON d.id = b.dripper_id AND d.owner_id = b.owner_id';
  const from = `FROM brews b LEFT JOIN myBeans mb ON mb.id = b.bean_id AND mb.owner_id = b.owner_id
    ${dripperJoin}
    LEFT JOIN brews source ON source.id = b.source_brew_id AND source.owner_id = b.owner_id`;
  // Each operation uses a consistent snapshot and fixed SELECTs only. MySQL also enforces
  // READ ONLY; TiDB rejects that clause (or treats it as a no-op). Do not enable no-op mode.
  async function read(callback) {
    const conn = await pool.getConnection();
    try {
      const kind = await databaseKind(pool, conn);
      await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await conn.query(kind === 'tidb' ? 'START TRANSACTION WITH CONSISTENT SNAPSHOT'
        : 'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      // Private callbacks supply fixed SQL fragments; all search input is passed separately in params.
      const query = async (sql, params = []) => (await conn.query({ sql, timeout: 10000, dateStrings: true }, params))[0]; // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
      const result = await callback(query);
      await conn.commit();
      return result;
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    } finally { conn.release(); }
  }
  return {
    mode: 'mysql',
    async search(filters) {
      return read(async query => {
        const f = sqlFilters(filters);
        const conditions = ['b.owner_id = ?', ...f.bean, ...f.metadata, ...f.base, ...f.match];
        const where = `WHERE ${conditions.join(' AND ')}`;
        const params = [ownerId, ...f.beanParams, ...f.metadataParams, ...f.baseParams, ...f.matchParams];
        const [count] = await query(`SELECT COUNT(*) AS total ${from} ${where}`, params);
        const rows = await query(`SELECT ${select} ${from} ${where}
          ORDER BY b.brewed_at DESC, b.id DESC LIMIT ? OFFSET ?`, [...params, filters.limit, filters.offset]);
        const matching = ['b.id IS NOT NULL', ...f.match].join(' AND ');
        const summaries = await query(`SELECT mb.id, mb.beans_name, mb.process, mb.roast_level, mb.is_finished,
          COUNT(b.id) AS brew_count, COUNT(b.aroma) AS aroma_rated_count, AVG(b.aroma) AS aroma_average,
          COALESCE(SUM(b.aroma >= 4), 0) AS aroma_at_least_4_count,
          COALESCE(SUM(b.starred = 1), 0) AS starred_count,
          SUM(CASE WHEN ${matching} THEN 1 ELSE 0 END) AS matching_count
          FROM myBeans mb LEFT JOIN (
            SELECT b.id, b.bean_id, b.owner_id, b.aroma, b.starred, b.notes FROM brews b ${dripperJoin}
            WHERE b.owner_id = ? ${f.base.length ? `AND ${f.base.join(' AND ')}` : ''}
          ) b ON b.bean_id = mb.id AND b.owner_id = mb.owner_id
          WHERE mb.owner_id = ? ${[...f.bean, ...f.metadata].length ? `AND ${[...f.bean, ...f.metadata].join(' AND ')}` : ''}
          GROUP BY mb.id, mb.beans_name, mb.process, mb.roast_level, mb.is_finished
          ORDER BY mb.id LIMIT 101`, [...f.matchParams, ownerId, ...f.baseParams, ownerId, ...f.beanParams, ...f.metadataParams]);
        let excludedMissingMetadata = 0;
        if (f.missingMetadata.length) {
          const baseline = ['b.owner_id = ?', ...f.bean, ...f.base, ...f.match, `(${f.missingMetadata.join(' OR ')})`];
          const [missing] = await query(`SELECT COUNT(*) AS excluded_missing_metadata ${from}
            WHERE ${baseline.join(' AND ')}`, [ownerId, ...f.beanParams, ...f.baseParams, ...f.matchParams]);
          excludedMissingMetadata = Number(missing.excluded_missing_metadata);
        }
        if (filters.include_pours && rows.length) {
          const pours = await query(`SELECT p.id, p.brew_id, p.pour_order, p.volume_ml, p.duration_s, p.wait_s
            FROM pours p JOIN brews b ON b.id = p.brew_id WHERE p.brew_id IN (?) AND b.owner_id = ?
            ORDER BY p.brew_id, p.pour_order, p.id`, [rows.map(row => row.id), ownerId]);
          const grouped = new Map();
          for (const pour of pours) {
            if (!grouped.has(pour.brew_id)) grouped.set(pour.brew_id, []);
            grouped.get(pour.brew_id).push(pour);
          }
          for (const row of rows) row.pours = grouped.get(row.id) || [];
        }
        let summaryMetrics = null;
        if (filters.include_summary) {
          summaryMetrics = {};
          // A fixed three aggregates regardless of result/page size. Window
          // functions keep exact medians in the DB without loading all records.
          for (const [name, expression] of Object.entries(metricSql)) {
            const [metric] = await query(`SELECT COUNT(*) AS valid_count, MIN(metric_value) AS min, MAX(metric_value) AS max,
              AVG(CASE WHEN rank_position IN (FLOOR((sample_size + 1) / 2), FLOOR((sample_size + 2) / 2))
                THEN metric_value ELSE NULL END) AS median
              FROM (SELECT ${expression} AS metric_value,
                ROW_NUMBER() OVER (ORDER BY ${expression}) AS rank_position, COUNT(*) OVER () AS sample_size
                ${from} ${where} AND (${expression}) IS NOT NULL) metric_rows`, params);
            summaryMetrics[name] = { valid_count: Number(metric.valid_count),
              missing_or_invalid_count: Number(count.total) - Number(metric.valid_count),
              min: metric.min == null ? null : Number(metric.min), max: metric.max == null ? null : Number(metric.max),
              median: metric.median == null ? null : Number(metric.median) };
          }
        }
        return { total: Number(count.total), rows, beans: summaries.slice(0, 100), beansTruncated: summaries.length > 100,
          excludedMissingMetadata, summaryMetrics };
      });
    },
    async get(id) {
      return read(async query => {
        const [brew] = await query(`SELECT ${select} ${from} WHERE b.id = ? AND b.owner_id = ?`, [id, ownerId]);
        if (!brew) return null;
        const pours = await query(`SELECT p.id, p.brew_id, p.pour_order, p.volume_ml, p.duration_s, p.wait_s
          FROM pours p JOIN brews b ON b.id = p.brew_id WHERE p.brew_id = ? AND b.owner_id = ? ORDER BY p.pour_order, p.id`, [id, ownerId]);
        return { ...brew, pours };
      });
    },
    async close() { await pool.end(); },
  };
}
function createRepository({ mode = process.env.MCP_DATA_MODE || 'mysql', env = process.env, identity, pool } = {}) {
  if (mode === 'demo') return createDemoRepository();
  if (mode === 'mysql') return createMysqlRepository(env, pool, identity);
  throw new Error('MCP_DATA_MODE must be demo or mysql');
}
module.exports = { createRepository, createDemoRepository, createMysqlRepository };
