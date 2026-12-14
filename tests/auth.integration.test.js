const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const mysql = require('mysql2/promise');
const { createApp } = require('../backend/app');
const { migrate, migrations } = require('../database/migrate');
const { bootstrapAdmin } = require('../scripts/bootstrap-admin');
const { digest } = require('../backend/auth');

test('套用 V007 編號後，尚未套用 OAuth V006 的帳號仍可建立、沿用與編輯紀錄', {
  skip: !process.env.AUTH_TEST_MYSQL_SOCKET && !process.env.AUTH_TEST_MYSQL_PORT, timeout: 30000,
}, async t => {
  const socketPath = process.env.AUTH_TEST_MYSQL_SOCKET;
  if (socketPath) assert.match(socketPath, /^\/private\/tmp\/coffee-auth-mysql-[^/]+\/mysql\.sock$/);
  const port = Number(process.env.AUTH_TEST_MYSQL_PORT);
  if (!socketPath) assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const config = { ...(socketPath ? {socketPath} : {host:'127.0.0.1',port}), user:'root', password:'' };
  const root = await mysql.createConnection(config), db = `coffee_v005_test_${randomBytes(8).toString('hex')}`;
  await root.query(`CREATE DATABASE ${db}`);
  const pool = mysql.createPool({...config,database:db});
  let server;
  t.after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await pool.end(); await root.query(`DROP DATABASE ${db}`); await root.end();
  });
  for (const migration of migrations().filter(m => m.version <= 'V005' || m.version === 'V007')) {
    for (const sql of migration.sql.replace(/^\s*--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean)) await pool.query(sql);
  }
  // Simulate the TiDB capability boundary alongside a real DB and real HTTP requests.
  const guardedPool = { ...pool, getConnection: async () => {
    const conn = await pool.getConnection(), query = conn.query.bind(conn);
    return { beginTransaction:()=>conn.beginTransaction(), commit:()=>conn.commit(), rollback:()=>conn.rollback(), release:()=>conn.release(),
      query: (sql, params) => {
        if (/\bFOR SHARE\b|\bLOCK IN SHARE MODE\b/.test(sql)) throw Object.assign(new Error('TiDB shared lock unsupported'),{code:'ER_NOT_SUPPORTED_YET'});
        return query(sql,params);
      },
    };
  }, query:pool.query.bind(pool) };
  server = createApp({pool:guardedPool,env:{MCP_ENABLED:'false'}}).listen(0,'127.0.0.1');
  await once(server,'listening'); const base=`http://127.0.0.1:${server.address().port}`;
  let cookie, csrf;
  async function call(path, body, method='POST') {
    const response=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Requested-With':'coffee',
      ...(cookie ? {Cookie:cookie,'X-CSRF-Token':csrf} : {})},body:JSON.stringify(body)});
    const data=await response.json(); assert.ok(response.ok,`${path}: ${response.status} ${JSON.stringify(data)}`);
    return {data,cookie:response.headers.get('set-cookie')};
  }
  const password='Disposable-test-password-123!';
  const registered=await call('/auth/register',{username:'new.member',display_name:'新成員',password,confirm_password:password});
  cookie=registered.cookie.split(';')[0]; csrf=registered.data.csrf_token;
  const bean=(await call('/beans',{beans_name:'自己的豆款'})).data.id;
  const legacyBeans=(await call('/beans',undefined,'GET')).data;
  assert.equal(legacyBeans[0].details_available,false);
  await call(`/beans/${bean}`,{beans_name:'更新豆款'},'PUT');
  const [legacy]=await pool.query("INSERT INTO brews (owner_id,display_number,bean_id,H_I,grind) VALUES (?,99,?,'H',0)",[registered.data.user.id,bean]);
  const before=(await call(`/brews/${legacy.insertId}`,undefined,'GET')).data;
  assert.equal(before.grinding,null);
  assert.equal(before.grind,0);
  const upgrade=migrations().find(m=>m.version==='V008');
  for(const sql of upgrade.sql.replace(/^\s*--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean)) await pool.query(sql);
  const dripper=(await call('/drippers',{name:'自己的濾杯'})).data.id;
  const brew={H_I:'H',bean_id:bean,dripper_id:dripper,bean_weight:15,water_vol:200};
  const pours=[{pour_order:0,volume_ml:40},{pour_order:1,volume_ml:160}];
  const created=(await call('/brews',{brew,pours})).data;
  await call('/brews',{brew:{...brew,source_brew_id:created.id},pours});
  await call(`/brews/${created.id}`,{brew:{...brew,notes:'更新心得'},pours},'PUT');
  await call(`/brews/${created.id}/dripper`,{dripper_id:dripper},'PATCH');
  const unused=(await call('/beans',{beans_name:'未使用的豆款'})).data.id;
  await call(`/beans/${unused}`,{},'DELETE');
  const [[stored]]=await pool.query('SELECT owner_id,notes FROM brews WHERE id=?',[created.id]);
  assert.equal(stored.owner_id,registered.data.user.id); assert.equal(stored.notes,'更新心得');
  const [[tables]]=await pool.query("SELECT COUNT(*) AS count FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'oauth_%'");
  assert.equal(tables.count,0);
});

test('真實本機資料庫：遷移、登入、Session、管理員與擁有者權限', {
  skip: !process.env.AUTH_TEST_MYSQL_SOCKET && !process.env.AUTH_TEST_MYSQL_PORT,
  timeout: 60000,
}, async t => {
  // Socket-only disposable databases; never inherit application/cloud DB settings.
  const socketPath = process.env.AUTH_TEST_MYSQL_SOCKET;
  if (socketPath) assert.match(socketPath, /^\/private\/tmp\/coffee-auth-mysql-[^/]+\/mysql\.sock$/);
  const port = Number(process.env.AUTH_TEST_MYSQL_PORT);
  if (!socketPath) assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const testConnection = socketPath ? {socketPath} : {host:'127.0.0.1',port};
  const root = await mysql.createConnection({ ...testConnection, user: 'root', password: '' });
  const db = `coffee_auth_test_${randomBytes(8).toString('hex')}`;
  await root.query(`CREATE DATABASE ${db}`);
  const pool = mysql.createPool({ ...testConnection, user: 'root', password: '', database: db, connectionLimit: 5 });
  const servers = [];
  t.after(async () => {
    for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await pool.end();
    await root.query(`DROP DATABASE ${db}`); await root.end();
  });
  const conn = await pool.getConnection();
  const password = 'Local-test-password-123!';
  const setup = { username: 'admin', password, displayName: '管理員', claimLegacy: true };
  await t.test('舊資料遷移不遺失，認領只能初始化一次', async () => {
    assert.deepEqual(await migrate(conn, true), ['V001','V002','V003','V004','V005','V006','V007','V008']);
    for (const m of migrations().slice(0,4)) {
      for (const sql of m.sql.replace(/^\s*--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean)) await conn.query(sql);
    }
    await conn.query("INSERT INTO myBeans (beans_name) VALUES ('舊豆款')");
    await conn.query("INSERT INTO drippers (name) VALUES ('舊濾杯')");
    await conn.query("INSERT INTO brews (bean_id, dripper_id, H_I, grind) VALUES (1, 1, 'H', 0)");
    await conn.query('INSERT INTO pours (brew_id, pour_order, volume_ml) VALUES (1, 0, 40)');
    // This fixture represents an installation whose earlier migrations are recorded.
    await conn.query('CREATE TABLE schema_migrations (version VARCHAR(10) PRIMARY KEY, description VARCHAR(200), applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
    for (const m of migrations().slice(0,4)) await conn.query('INSERT INTO schema_migrations (version,description) VALUES (?,?)', [m.version,m.description]);
    // Simulate a crash after adding a column but before its key. Retrying must preserve it.
    const interrupted = { query: async (sql, params) => {
      if (/^ALTER TABLE myBeans ADD KEY/.test(sql)) throw Object.assign(new Error('simulated interruption'), { code: 'TEST_INTERRUPTION' });
      if (/^ALTER TABLE/.test(sql)) assert.equal((sql.match(/\bADD (?:COLUMN|KEY|CONSTRAINT)\b/g)||[]).length,1);
      return conn.query(sql,params);
    } };
    await assert.rejects(migrate(interrupted), { code: 'TEST_INTERRUPTION' });
    assert.deepEqual(await migrate(conn), ['V005','V006','V007','V008']);
    const [[legacy]] = await conn.query('SELECT grind,legacy_grind,grinding FROM brews WHERE id=1');
    assert.deepEqual([legacy.grind,legacy.legacy_grind,legacy.grinding],['0',0,null]);
    assert.deepEqual(await migrate(conn), []);
    await bootstrapAdmin(conn, setup);
    await assert.rejects(bootstrapAdmin(conn, setup), /已建立/);
    // A retried V005 must not overwrite a real initialized administrator.
    await conn.query("DELETE FROM schema_migrations WHERE version='V005'");
    assert.deepEqual(await migrate(conn), ['V005']);
    const [[adminState]] = await conn.query('SELECT username,active FROM users WHERE id=1');
    assert.equal(adminState.username,'admin'); assert.equal(adminState.active,1);
    for (const table of ['myBeans','brews','drippers']) {
      const [[row]] = await conn.query(`SELECT owner_id FROM ${table} WHERE id=1`); assert.equal(row.owner_id,1);
    }
    const [[row]] = await conn.query('SELECT password_hash FROM users WHERE id=1');
    assert.match(row.password_hash,/^scrypt\$/); assert.ok(!row.password_hash.includes(password));
  });
  conn.release();
  async function start(env = {}) {
    const server = createApp({ pool, env }).listen(0,'127.0.0.1');
    servers.push(server); await once(server,'listening');
    return `http://127.0.0.1:${server.address().port}`;
  }
  const base = await start();
  async function call(path, method = 'GET', body, session, extra = {}, target = base) {
    const response = await fetch(`${target}/api${path}`, {
      method, headers: { 'Content-Type':'application/json', 'X-Requested-With':'coffee',
        ...(session ? { Cookie:session.cookie, 'X-CSRF-Token':session.csrf } : {}), ...extra },
      ...(body === undefined ? {} : { body:JSON.stringify(body) }),
    });
    return { status:response.status, data:await response.json(), cookie:response.headers.get('set-cookie'), headers:response.headers };
  }
  async function login(username, secret = password, target = base, extra = {}) {
    const result = await call('/auth/login','POST',{username,password:secret},null,extra,target);
    assert.equal(result.status,200,JSON.stringify(result.data));
    return { cookie: result.cookie.split(';')[0], csrf:result.data.csrf_token, fullCookie:result.cookie, user:result.data.user };
  }
  let admin, alice, bob, beanId, dripperId, brewId;
  await t.test('所有資料 API 未登入回傳 401；登入拒絕錯密碼與跨站請求', async () => {
    for (const path of ['/brews','/beans','/drippers','/admin/users','/brews/1']) assert.equal((await call(path)).status,401);
    assert.equal((await call('/beans','POST',{beans_name:'未登入'})).status,401);
    assert.equal((await call('/auth/login','POST',{username:'admin',password:'wrong'})).status,401);
    assert.equal((await call('/auth/login','POST',{username:'admin',password},null,{Origin:'https://evil.example'})).status,403);
    assert.equal((await call('/auth/login','POST',{username:'admin',password},null,{'X-Requested-With':''})).status,403);
  });
  await t.test('登入、Session 雜湊儲存與輪替', async () => {
    admin = await login('admin');
    assert.match(admin.fullCookie,/HttpOnly/); assert.match(admin.fullCookie,/SameSite=Lax/);
    assert.equal((await call('/auth/me','GET',undefined,admin)).data.user.id,1);
    const token = admin.cookie.split('=')[1];
    const [[session]] = await pool.query('SELECT token_hash FROM sessions WHERE user_id=1');
    assert.equal(session.token_hash,digest(token)); assert.notEqual(session.token_hash,token);
    const result = await call('/auth/login','POST',{username:'admin',password},admin);
    assert.equal(result.status,200);
    assert.equal((await call('/auth/me','GET',undefined,admin)).status,401);
    admin = { cookie:result.cookie.split(';')[0],csrf:result.data.csrf_token,user:result.data.user };
  });
  await t.test('管理員建立家人帳號，普通使用者不能管理帳號或指定自己的角色', async () => {
    for (const username of ['alice','bob']) {
      assert.equal((await call('/admin/users','POST',{username,password,display_name:username},admin)).status,201);
    }
    alice = await login('alice'); bob = await login('bob');
    assert.equal((await call('/admin/users','GET',undefined,alice)).status,403);
    assert.equal((await call('/admin/users','POST',{username:'intruder',password,display_name:'入侵',role:'admin'},alice)).status,403);
    assert.equal((await call('/admin/users','POST',{username:'alice',password,display_name:'重複'},admin)).status,409);
    assert.equal((await call('/admin/users/1','PATCH',{active:false},admin)).status,400);
  });
  await t.test('CSRF 驗證、個人清單與伺服器決定 owner_id', async () => {
    assert.equal((await call('/beans','POST',{beans_name:'豆'},alice,{'X-CSRF-Token':''})).status,403);
    assert.equal((await call('/beans','POST',{beans_name:'豆'},alice,{Origin:'https://evil.example'})).status,403);
    assert.deepEqual((await call('/brews','GET',undefined,alice)).data,[]);
    beanId=(await call('/beans','POST',{beans_name:'Alice 豆',owner_id:1},alice)).data.id;
    dripperId=(await call('/drippers','POST',{name:'Alice 濾杯',owner_id:1},alice)).data.id;
    const [[bean]]=await pool.query('SELECT owner_id FROM myBeans WHERE id=?',[beanId]); assert.equal(bean.owner_id,alice.user.id);
    assert.equal((await call('/brews','POST',{brew:{H_I:'H',bean_id:1}},alice)).status,400);
    assert.equal((await call('/brews','POST',{brew:{H_I:'H',dripper_id:1}},alice)).status,400);
    assert.equal((await call('/brews','POST',{brew:{H_I:'H',source_brew_id:1}},alice)).status,400);
    const created=await call('/brews','POST',{brew:{H_I:'H',bean_id:beanId,dripper_id:dripperId,owner_id:1},pours:[{pour_order:0,volume_ml:40}]},alice);
    assert.equal(created.status,200); brewId=created.data.id;
    assert.equal((await call('/brews','GET',undefined,alice)).data.length,1);
    assert.equal((await call('/brews','GET',undefined,admin)).data.length,1);
  });
  await t.test('他人 ID 不能讀寫沖煮、注水、豆款或濾杯，也不能串接他人資料', async () => {
    for (const [path,method,body] of [
      [`/brews/${brewId}`,'GET'], [`/brews/${brewId}`,'PUT',{brew:{H_I:'H'},pours:[]}],
      [`/brews/${brewId}/notes`,'PATCH',{notes:'attack'}], [`/brews/${brewId}/starred`,'PATCH',{starred:true}],
      [`/brews/${brewId}/dripper`,'PATCH',{dripper_id:null}], [`/brews/${brewId}`,'DELETE',{}],
      [`/beans/${beanId}`,'PUT',{beans_name:'attack'}], [`/beans/${beanId}/finished`,'PATCH',{is_finished:true}],
      [`/beans/${beanId}`,'DELETE',{}], [`/drippers/${dripperId}`,'PUT',{name:'attack'}], [`/drippers/${dripperId}`,'DELETE',{}],
    ]) assert.equal((await call(path,method,body,bob)).status,404,`${method} ${path}`);
    for (const ref of [{bean_id:beanId},{dripper_id:dripperId},{source_brew_id:brewId}]) {
      assert.equal((await call('/brews','POST',{brew:{H_I:'H',...ref}},bob)).status,400);
    }
    const detail=await call(`/brews/${brewId}`,'GET',undefined,alice);
    assert.equal(detail.status,200); assert.equal(detail.data.pours.length,1);
    assert.equal((await call(`/brews/${brewId}/dripper`,'PATCH',{dripper_id:1},alice)).status,400);
    assert.deepEqual((await call('/beans','GET',undefined,bob)).data,[]);
    assert.deepEqual((await call('/drippers','GET',undefined,bob)).data,[]);
  });
  await t.test('自己的資料可完成更新與刪除，來源同步維持相同擁有者', async () => {
    const child=await call('/brews','POST',{brew:{H_I:'I',source_brew_id:brewId,bean_id:beanId,dripper_id:dripperId}},alice);
    assert.equal(child.status,200);
    assert.equal((await call(`/beans/${beanId}`,'PUT',{beans_name:'改名'},alice)).status,200);
    assert.equal((await call(`/beans/${beanId}/finished`,'PATCH',{is_finished:true},alice)).status,200);
    assert.equal((await call(`/drippers/${dripperId}`,'PUT',{name:'改濾杯'},alice)).status,200);
    assert.equal((await call(`/brews/${brewId}/notes`,'PATCH',{notes:'自己的心得'},alice)).status,200);
    assert.equal((await call(`/brews/${brewId}/starred`,'PATCH',{starred:true},alice)).status,200);
    const updated=await call(`/brews/${brewId}`,'PUT',{brew:{H_I:'H',bean_id:beanId,dripper_id:null},pours:[]},alice);
    assert.equal(updated.status,200); assert.equal(updated.data.synced_count,1);
    assert.equal((await call(`/brews/${child.data.id}`,'GET',undefined,alice)).data.dripper_id,null);
    assert.equal((await call(`/brews/${brewId}`,'DELETE',{},alice)).status,200);
    assert.equal((await call(`/brews/${child.data.id}`,'DELETE',{},alice)).status,200);
    assert.equal((await call(`/beans/${beanId}`,'DELETE',{},alice)).status,200);
    assert.equal((await call(`/drippers/${dripperId}`,'DELETE',{},alice)).status,200);
  });
  await t.test('登出、過期、停用與重設密碼撤銷 Session', async () => {
    assert.equal((await call('/auth/logout','POST',{},bob)).status,200);
    assert.equal((await call('/auth/me','GET',undefined,bob)).status,401);
    bob=await login('bob');
    await pool.query('UPDATE sessions SET expires_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE) WHERE user_id=?',[bob.user.id]);
    assert.equal((await call('/auth/me','GET',undefined,bob)).status,401);
    bob=await login('bob');
    assert.equal((await call(`/admin/users/${bob.user.id}`,'PATCH',{active:false},admin)).status,200);
    assert.equal((await call('/auth/me','GET',undefined,bob)).status,401);
    assert.equal((await call('/auth/login','POST',{username:'bob',password})).status,401);
    assert.equal((await call(`/admin/users/${bob.user.id}`,'PATCH',{active:true,password:'New-test-password-456!'},admin)).status,200);
    assert.equal((await call('/auth/login','POST',{username:'bob',password})).status,401);
    bob=await login('bob','New-test-password-456!');
    const aliceSecond=await login('alice');
    assert.equal((await call('/auth/password','POST',{current_password:password,new_password:'Changed-password-789!',confirm_password:'Changed-password-789!'},alice)).status,200);
    for (const session of [alice,aliceSecond]) assert.equal((await call('/auth/me','GET',undefined,session)).status,401);
    alice=await login('alice','Changed-password-789!');
  });
  await t.test('正式環境強制 __Host Cookie、Secure、HttpOnly 與 SameSite', async () => {
    assert.throws(()=>createApp({pool,env:{NODE_ENV:'production'}}),/APP_ORIGIN/);
    const production=await start({NODE_ENV:'production',APP_ORIGIN:'https://coffee.example',SESSION_COOKIE_SECURE:'false'});
    const session=await login('admin',password,production,{Origin:'https://coffee.example'});
    assert.match(session.fullCookie,/^__Host-coffee_session=/);
    for (const flag of ['Secure','HttpOnly','SameSite=Lax','Path=/']) assert.ok(session.fullCookie.includes(flag));
    assert.ok(!session.fullCookie.includes('Domain='));
    assert.equal((await call('/auth/me','GET',undefined,session,{},production)).headers.get('cache-control'),'no-store');
  });
  await t.test('持久化登入次數限制回傳 429', async () => {
    await pool.query('INSERT INTO auth_login_attempts(bucket,attempts,resets_at) VALUES (?,21,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)) ON DUPLICATE KEY UPDATE attempts=21',[digest('user:alice')]);
    assert.equal((await call('/auth/login','POST',{username:'alice',password:'Changed-password-789!'})).status,429);
  });
  await t.test('管理員重設密碼立即撤銷現有登入', async () => {
    const previous = bob;
    assert.equal((await call(`/admin/users/${bob.user.id}`,'PATCH',{password:'Reset-again-password-456!'},admin)).status,200);
    assert.equal((await call('/auth/me','GET',undefined,previous)).status,401);
    bob=await login('bob','Reset-again-password-456!');
  });
  await t.test('不綁 email 註冊，自動登入且不能指定 admin、認領舊資料或重複帳號', async () => {
    await pool.query('DELETE FROM auth_login_attempts');
    const data={username:' New.member ',display_name:'新成員',password,confirm_password:password,role:'admin',owner_id:1};
    const created=await call('/auth/register','POST',data);
    assert.equal(created.status,201); assert.equal(created.data.user.role,'user');
    assert.equal(created.data.user.username,'new.member'); assert.match(created.cookie,/HttpOnly/);
    const member={cookie:created.cookie.split(';')[0],csrf:created.data.csrf_token};
    assert.equal((await call('/auth/me','GET',undefined,member)).status,200);
    assert.equal((await call('/admin/users','GET',undefined,member)).status,403);
    assert.deepEqual((await call('/brews','GET',undefined,member)).data,[]);
    const [[stored]]=await pool.query('SELECT password_hash,role FROM users WHERE id=?',[created.data.user.id]);
    assert.notEqual(stored.password_hash,password); assert.equal(stored.role,'user');
    assert.equal((await call('/auth/register','POST',data)).status,409);
    for (const update of [{password:'short',confirm_password:'short'},{confirm_password:'different'},{username:'bad name'},{display_name:''}]) {
      assert.equal((await call('/auth/register','POST',{...data,username:'invalid-test',...update})).status,400);
    }
    assert.equal((await call('/auth/register','POST',{...data,username:'cross-site'},null,{Origin:'https://evil.example'})).status,403);
    assert.equal((await call('/auth/register','POST',{...data,username:'no-header'},null,{'X-Requested-With':''})).status,403);
    assert.equal((await call('/auth/options')).data.registration_enabled,true);
  });
  await t.test('公開註冊可關閉，請求次數限制會阻止大量建帳', async () => {
    const closed=await start({PUBLIC_REGISTRATION:'false'});
    assert.equal((await call('/auth/options','GET',undefined,null,{},closed)).data.registration_enabled,false);
    assert.equal((await call('/auth/register','POST',{username:'closed-account',password,confirm_password:password,display_name:'不建立'},null,{},closed)).status,403);
    await pool.query('INSERT INTO auth_login_attempts(bucket,attempts,resets_at) VALUES (?,11,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)) ON DUPLICATE KEY UPDATE attempts=11',[digest('register:ip:127.0.0.1')]);
    assert.equal((await call('/auth/register','POST',{username:'rate-limited',password,confirm_password:password,display_name:'不建立'})).status,429);
    await pool.query('DELETE FROM auth_login_attempts');
  });
  await t.test('修改密碼驗證舊密碼及確認欄位；失敗保留登入，成功撤銷全部登入', async () => {
    const member=await login('new.member');
    const second=await login('new.member');
    const next='Member-changed-password-123!';
    assert.equal((await call('/auth/password','POST',{current_password:password,new_password:next},member)).status,400);
    assert.equal((await call('/auth/password','POST',{current_password:password,new_password:next,confirm_password:'wrong'},member)).status,400);
    assert.equal((await call('/auth/password','POST',{current_password:'wrong',new_password:next,confirm_password:next},member)).status,400);
    assert.equal((await call('/auth/me','GET',undefined,member)).status,200);
    assert.equal((await call('/auth/password','POST',{current_password:password,new_password:next,confirm_password:next},member)).status,200);
    for (const session of [member,second]) assert.equal((await call('/auth/me','GET',undefined,session)).status,401);
    assert.equal((await call('/auth/login','POST',{username:'new.member',password})).status,401);
    assert.equal((await login('new.member',next)).user.username,'new.member');
  });
  await t.test('兩名管理員同時停用對方，保留一名有效管理員', async () => {
    const created=await call('/admin/users','POST',{username:'secondadmin',password,display_name:'第二管理員',role:'admin'},admin);
    assert.equal(created.status,201);
    const other=await login('secondadmin');
    const results=await Promise.all([
      call(`/admin/users/${other.user.id}`,'PATCH',{active:false},admin),
      call(`/admin/users/${admin.user.id}`,'PATCH',{active:false},other),
    ]);
    assert.equal(results.filter(result=>result.status===200).length,1);
    assert.ok(results.every(result=>[200,401,403].includes(result.status)));
    const [[{count}]]=await pool.query("SELECT COUNT(*) AS count FROM users WHERE role='admin' AND active=TRUE");
    assert.equal(count,1);
  });
});
