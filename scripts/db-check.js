const mysql = require('mysql2/promise');
const { databaseConfig } = require('../backend/db-config');

async function main() {
  let connection;
  try {
    const config = databaseConfig();
    connection = await mysql.createConnection(config);
    // Only fixed SELECTs and metadata identifiers quoted with escapeId reach this local helper.
    const select = async (sql, params = []) =>
      (await connection.query({ sql, timeout: 10000 }, params))[0]; // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
    const [status] = await select('SELECT 1 AS connected, DATABASE() AS database_name, VERSION() AS server_version');
    const socket = connection.connection.stream;
    if (config.ssl && (!socket.encrypted || !socket.authorized)) {
      throw Object.assign(new Error('TLS certificate verification failed'), { code: 'TLS_NOT_VERIFIED' });
    }
    console.log(JSON.stringify({ connection: status, tls: {
      encrypted: Boolean(socket.encrypted),
      authorized: Boolean(socket.authorized),
      protocol: socket.getProtocol?.() || null,
      cipher: socket.getCipher?.().name || null,
    } }));
    const tables = await select(
      "SELECT TABLE_NAME AS table_name FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME"
    );
    const names = new Set(tables.map(table => table.table_name));
    for (const table of tables) {
      // Quote metadata identifiers; never print the contents of a database row.
      const identifier = connection.escapeId(table.table_name);
      try {
        const rows = await select(`SELECT * FROM ${identifier} LIMIT 1`);
        console.log(JSON.stringify({ table: table.table_name, readable: true, sample_rows: rows.length }));
      } catch (error) {
        console.error(JSON.stringify({ table: table.table_name, readable: false, code: error.code || 'QUERY_FAILED' }));
        process.exitCode = 1;
      }
    }
    for (const name of ['brews', 'myBeans', 'pours', 'drippers']) {
      if (!names.has(name)) {
        console.error(JSON.stringify({ missing_table: name }));
        process.exitCode = 1;
      }
    }
    const [numbers] = await select('SELECT COUNT(*) AS invalid_count FROM brews WHERE display_number IS NULL OR display_number < 1');
    const [counters] = await select(`SELECT COUNT(*) AS invalid_count FROM users u LEFT JOIN (
      SELECT COALESCE(owner_id, 1) AS owner_id, MAX(display_number) AS last_number FROM brews GROUP BY COALESCE(owner_id, 1)
    ) numbered ON numbered.owner_id = u.id
    WHERE u.next_brew_number < 1 OR u.next_brew_number <= COALESCE(numbered.last_number, 0)`);
    if (Number(numbers.invalid_count) || Number(counters.invalid_count)) {
      console.error(JSON.stringify({ brew_number_integrity: false, invalid_brews: Number(numbers.invalid_count), invalid_counters: Number(counters.invalid_count) }));
      process.exitCode = 1;
    }
    console.log(JSON.stringify({ tables_checked: tables.length, read_only_check: true, ok: !process.exitCode }));
  } catch (error) {
    // Avoid logging driver errors/config objects that may contain credentials.
    console.error(JSON.stringify({ connection_failed: true, code: error.code || 'CONFIG_ERROR' }));
    process.exitCode = 1;
  } finally {
    if (connection) await connection.end();
  }
}

main();
