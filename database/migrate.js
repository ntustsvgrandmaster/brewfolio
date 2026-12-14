const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { databaseConfig } = require('../backend/db-config');

const directory = path.join(__dirname, 'CoffeeMigrator/Migrations');
function schemaMismatch() {
  return Object.assign(new Error('Existing migration schema differs from the expected definition'), { code: 'MIGRATION_SCHEMA_MISMATCH' });
}
async function v005AdditionExists(conn, sql) {
  let match = /^ALTER TABLE (\w+) ADD COLUMN (\w+) INT DEFAULT NULL$/i.exec(sql);
  if (match) {
    const [rows] = await conn.query(`SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable
      FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?`, [match[1],match[2]]);
    if (!rows.length) return false;
    if (!/^int(?:\(\d+\))?$/i.test(rows[0].type) || rows[0].nullable !== 'YES') throw schemaMismatch();
    return true;
  }
  match = /^ALTER TABLE (\w+) ADD KEY (\w+) \(([^)]+)\)$/i.exec(sql);
  if (match) {
    const [rows] = await conn.query(`SELECT COLUMN_NAME AS name, NON_UNIQUE AS non_unique
      FROM information_schema.statistics WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? ORDER BY SEQ_IN_INDEX`, [match[1],match[2]]);
    if (!rows.length) return false;
    const columns = match[3].split(',').map(s=>s.trim());
    if (rows.length !== columns.length || rows.some((row,i)=>row.name !== columns[i] || Number(row.non_unique) !== 1)) throw schemaMismatch();
    return true;
  }
  match = /^ALTER TABLE (\w+) ADD CONSTRAINT (\w+) FOREIGN KEY \((\w+)\) REFERENCES (\w+)\((\w+)\)$/i.exec(sql);
  if (match) {
    const [rows] = await conn.query(`SELECT COLUMN_NAME AS name, REFERENCED_TABLE_NAME AS parent_table,
      REFERENCED_COLUMN_NAME AS parent_column, REFERENCED_TABLE_SCHEMA=DATABASE() AS same_schema
      FROM information_schema.key_column_usage WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME=?`, [match[1],match[2]]);
    if (!rows.length) return false;
    if (rows.length !== 1 || rows[0].name !== match[3] || rows[0].parent_table.toLowerCase() !== match[4].toLowerCase() ||
        rows[0].parent_column !== match[5] || !rows[0].same_schema) throw schemaMismatch();
    return true;
  }
  return false;
}
async function v007AdditionExists(conn, sql) {
  if (/^ALTER TABLE brews ADD COLUMN display_number INT DEFAULT NULL$/i.test(sql)) return v005AdditionExists(conn, sql);
  if (/^ALTER TABLE users ADD COLUMN next_brew_number INT NOT NULL DEFAULT 1$/i.test(sql)) {
    const [rows] = await conn.query(`SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS initial_value
      FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='next_brew_number'`);
    if (!rows.length) return false;
    if (!/^int(?:\(\d+\))?$/i.test(rows[0].type) || rows[0].nullable !== 'NO' || String(rows[0].initial_value) !== '1') throw schemaMismatch();
    return true;
  }
  if (/^ALTER TABLE brews ADD UNIQUE KEY uq_brews_owner_number \(owner_id, display_number\)$/i.test(sql)) {
    const [rows] = await conn.query(`SELECT COLUMN_NAME AS name, NON_UNIQUE AS non_unique
      FROM information_schema.statistics WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='brews' AND INDEX_NAME='uq_brews_owner_number' ORDER BY SEQ_IN_INDEX`);
    if (!rows.length) return false;
    if (rows.length !== 2 || rows.some((row, index) => row.name !== ['owner_id', 'display_number'][index] || Number(row.non_unique) !== 0)) throw schemaMismatch();
    return true;
  }
  return false;
}
async function v008Exists(conn, sql) {
  const match = /^ALTER TABLE (\w+) (?:ADD COLUMN |CHANGE COLUMN grind )(\w+) (\S+)/i.exec(sql);
  if (!match) return false;
  const [,table,column,type] = match;
  const [rows] = await conn.query('SELECT COLUMN_TYPE AS kind, IS_NULLABLE AS nullable FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table,column]);
  if (!rows.length) return false;
  if (rows[0].kind.toLowerCase() !== type.toLowerCase() || rows[0].nullable !== 'YES') throw schemaMismatch();
  return true;
}
function migrations() {
  return fs.readdirSync(directory).filter(name => /^V\d+__.+\.sql$/.test(name)).sort().map(name => ({
    version: name.split('__')[0], description: name.split('__')[1].replace(/\.sql$/, '').replaceAll('_', ' '),
    sql: fs.readFileSync(path.join(directory, name), 'utf8'),
  }));
}
async function migrate(conn, statusOnly = false) {
  const [[{ present }]] = await conn.query("SELECT COUNT(*) AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'schema_migrations'");
  const [applied] = present ? await conn.query('SELECT version FROM schema_migrations') : [[]];
  const pending = migrations().filter(m => !applied.some(row => row.version === m.version));
  if (statusOnly) return pending.map(m => m.version);
  await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(10) NOT NULL PRIMARY KEY, description VARCHAR(200) NOT NULL,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  for (const migration of pending) {
    // MySQL/TiDB DDL commits implicitly. Record only fully applied migrations.
    const statements = migration.sql.replace(/^\s*--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean);
    for (const [index, sql] of statements.entries()) {
      try {
        if (migration.version === 'V005' && await v005AdditionExists(conn, sql)) continue;
        if (migration.version === 'V008' && await v008Exists(conn, sql)) continue;
        if (migration.version === 'V007' && await v007AdditionExists(conn, sql)) continue;
        await conn.query(sql);
      } catch (error) {
        error.migrationStep = `${migration.version} statement ${index + 1}: ${sql.match(/^(?:ALTER TABLE|CREATE TABLE(?: IF NOT EXISTS)?|INSERT INTO)\s+\w+/i)?.[0] || 'SQL statement'}`;
        throw error;
      }
    }
    await conn.query('INSERT INTO schema_migrations (version, description) VALUES (?, ?)', [migration.version, migration.description]);
    console.log(`Applied ${migration.version}`);
  }
  return pending.map(m => m.version);
}
async function main() {
  let conn;
  try {
    conn = await mysql.createConnection(databaseConfig());
    const config = databaseConfig();
    console.log(`Target: ${config.host}:${config.port}/${config.database}`);
    const statusOnly = process.argv.includes('--status');
    const pending = await migrate(conn, statusOnly);
    console.log(statusOnly ? `Pending: ${pending.join(', ') || 'none'}` : 'Migrations complete');
  } catch (error) {
    if (error.migrationStep) console.error(`Failed at ${error.migrationStep}`);
    console.error(`Migration failed: ${error.code || 'CONFIG_ERROR'}. DDL may have partially applied; inspect before retrying.`);
    process.exitCode = 1;
  } finally { if (conn) await conn.end(); }
}
if (require.main === module) main();
module.exports = { migrate, migrations };
