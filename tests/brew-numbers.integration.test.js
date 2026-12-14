const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const mysql = require('mysql2/promise');
const { createApp } = require('../backend/app');
const { migrations, migrate } = require('../database/migrate');
const { bootstrapAdmin } = require('../scripts/bootstrap-admin');

test('真實 DB 個人編號：舊資料補號、重跑、並行、刪除、回滾與擁有者隔離', {
  skip: !process.env.AUTH_TEST_MYSQL_SOCKET && !process.env.AUTH_TEST_MYSQL_PORT, timeout: 90000,
}, async t => {
  const socketPath = process.env.AUTH_TEST_MYSQL_SOCKET, port = Number(process.env.AUTH_TEST_MYSQL_PORT);
  if (socketPath) assert.match(socketPath, /^\/private\/tmp\/coffee-auth-mysql-[^/]+\/mysql\.sock$/);
  else assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const config = { ...(socketPath ? { socketPath } : { host: '127.0.0.1', port }), user: 'root', password: '' };
  const root = await mysql.createConnection(config), name = `coffee_numbers_test_${randomBytes(8).toString('hex')}`;
  await root.query(`CREATE DATABASE ${name}`);
  const pool = mysql.createPool({ ...config, database: name, connectionLimit: 12 });
  let server, failNextPour = false;
  t.after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await pool.end(); await root.query(`DROP DATABASE ${name}`); await root.end();
  });
  await pool.query('CREATE TABLE schema_migrations (version VARCHAR(10) PRIMARY KEY, description VARCHAR(200), applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  for (const migration of migrations().filter(item => item.version < 'V007')) {
    for (const sql of migration.sql.replace(/^\s*--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean)) await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (version, description) VALUES (?, ?)', [migration.version, migration.description]);
  }
  const password = 'Disposable-number-test-123!';
  const connection = await pool.getConnection();
  try { await bootstrapAdmin(connection, { username: 'admin', displayName: '管理員', password }); }
  finally { connection.release(); }
  await pool.query("INSERT INTO users(username,display_name,password_hash) SELECT 'member','成員',password_hash FROM users WHERE id=1");
  const [[member]] = await pool.query("SELECT id FROM users WHERE username='member'");
  await pool.query("INSERT INTO brews(id,H_I,owner_id) VALUES (44,'H',?),(90046,'H',1),(90047,'I',1),(90048,'H',NULL)", [member.id]);
  const wrapped = { query: pool.query.bind(pool), getConnection: async () => {
    const conn = await pool.getConnection();
    return { beginTransaction: () => conn.beginTransaction(), commit: () => conn.commit(), rollback: () => conn.rollback(), release: () => conn.release(),
      query: (sql, params) => {
        if (failNextPour && sql.startsWith('INSERT INTO pours')) {
          failNextPour = false; throw Object.assign(new Error('Synthetic insert failure'), { code: 'TEST_INSERT_FAILURE' });
        }
        return conn.query(sql, params);
      } };
  } };
  server = createApp({ pool: wrapped, env: { MCP_ENABLED: 'false' }, logger() {} }).listen(0, '127.0.0.1');
  await once(server, 'listening'); const base = `http://127.0.0.1:${server.address().port}/api`;
  async function call(method, url, body, session, expected = 200) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'coffee',
      ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json(); assert.equal(response.status, expected, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0], csrf: data.csrf_token };
  }
  const admin = await call('POST', '/auth/login', { username: 'admin', password });
  const other = await call('POST', '/auth/login', { username: 'member', password });
  await t.test('缺少 V007 時拒絕新增，不寫入半筆資料', async () => {
    await call('POST', '/brews', { brew: { H_I: 'H' } }, admin, 503);
    const [[row]] = await pool.query('SELECT COUNT(*) AS count FROM brews'); assert.equal(row.count, 4);
  });
  await t.test('V007 中斷後可重跑，按每位擁有者原始 ID 補號，舊無主資料保留給管理員', async () => {
    const interrupted = { query: async (sql, params) => {
      if (sql.startsWith('ALTER TABLE brews ADD UNIQUE KEY')) throw Object.assign(new Error('Simulated interruption'), { code: 'TEST_INTERRUPTION' });
      return pool.query(sql, params);
    } };
    await assert.rejects(migrate(interrupted), { code: 'TEST_INTERRUPTION' });
    assert.deepEqual(await migrate(pool), ['V007','V008']);
    assert.deepEqual(await migrate(pool), []);
    const [rows] = await pool.query('SELECT id,display_number FROM brews ORDER BY id');
    assert.deepEqual(rows.map(r => [r.id, r.display_number]), [[44,1],[90046,1],[90047,2],[90048,3]]);
    await pool.query('UPDATE brews SET owner_id=1 WHERE owner_id IS NULL');
    const [[row]] = await pool.query('SELECT next_brew_number FROM users WHERE id=1'); assert.equal(row.next_brew_number, 4);
  });
  const create = async (session = admin, extra = {}) => (await call('POST', '/brews', { brew: { H_I: 'H', ...extra }, pours: [] }, session)).data;
  let concurrent;
  await t.test('同帳號並行建立不重號、不同帳號獨立遞增且不能偽造編號', async () => {
    concurrent = await Promise.all(Array.from({ length: 8 }, () => create(admin, { display_number: 999, owner_id: member.id })));
    assert.deepEqual(concurrent.map(r => r.display_number).sort((a,b) => a-b), [4,5,6,7,8,9,10,11]);
    assert.equal(new Set(concurrent.map(r => r.id)).size, 8);
    assert.equal((await create(other)).display_number, 2);
    await call('GET', `/brews/${concurrent[0].id}`, undefined, other, 404);
    await assert.rejects(pool.query("INSERT INTO brews(H_I,owner_id,display_number) VALUES ('H',1,1)"), { code: 'ER_DUP_ENTRY' });
  });
  await t.test('刪除最大編號不重用，編輯與再煮一杯分別保留／取得新編號', async () => {
    const last = concurrent.find(r => r.display_number === 11);
    await call('DELETE', `/brews/${last.id}`, {}, admin);
    assert.equal((await create()).display_number, 12);
    const parent = concurrent.find(row => row.display_number === 4), child = await create(admin, { source_brew_id: parent.id });
    assert.equal(child.display_number, 13);
    const detail = (await call('GET', `/brews/${child.id}`, undefined, admin)).data;
    assert.equal(detail.source_brew_id, parent.id); assert.equal(detail.source_display_number, parent.display_number);
    const edited = (await call('PUT', `/brews/${parent.id}`, { brew: { H_I: 'I' }, pours: [] }, admin)).data;
    assert.equal(edited.id, parent.id); assert.equal(edited.display_number, parent.display_number);
  });
  await t.test('注水寫入失敗回滾編號與紀錄，不留下缺號或半筆紀錄', async () => {
    failNextPour = true;
    await call('POST', '/brews', { brew: { H_I: 'H' }, pours: [{ pour_order: 0, volume_ml: 13 }] }, admin, 500);
    const next = await create(); assert.equal(next.display_number, 14);
    const list = (await call('GET', '/brews', undefined, admin)).data;
    assert.equal(list.filter(r => r.display_number === 14).length, 1);
    assert.ok(list.every(r => Number.isInteger(r.display_number)));
  });
});
