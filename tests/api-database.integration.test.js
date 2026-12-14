const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { createApp } = require('../backend/app');
const { migrate } = require('../database/migrate');
const { bootstrapAdmin } = require('../scripts/bootstrap-admin');
const execute = promisify(execFile);

test('所有已註冊 DB API 均以真實 HTTP 執行成功路徑，含重複更新、外鍵及 CLI', {
  skip:!process.env.AUTH_TEST_MYSQL_SOCKET && !process.env.AUTH_TEST_MYSQL_PORT, timeout:90000,
}, async t => {
  const socketPath=process.env.AUTH_TEST_MYSQL_SOCKET, port=Number(process.env.AUTH_TEST_MYSQL_PORT);
  if(socketPath) assert.match(socketPath,/^\/private\/tmp\/coffee-auth-mysql-[^/]+\/mysql\.sock$/);
  else assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
  const config={...(socketPath?{socketPath}:{host:'127.0.0.1',port}),user:'root',password:''};
  const root=await mysql.createConnection(config), name=`coffee_api_test_${randomBytes(8).toString('hex')}`;
  await root.query(`CREATE DATABASE ${name}`);
  const pool=mysql.createPool({...config,database:name,connectionLimit:8});
  const conn=await pool.getConnection(); await migrate(conn);
  const password='Disposable-API-password-123!';
  await bootstrapAdmin(conn,{username:'admin',password,displayName:'測試管理員'});conn.release();
  const server=require('node:http').createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`, app=createApp({pool,env:{APP_ORIGIN:base,MCP_ENABLED:'true'}});
  server.on('request',app);
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pool.end();await root.query(`DROP DATABASE ${name}`);await root.end();});
  const routes=app._router.stack.filter(layer=>layer.route && layer.route.path.startsWith('/api/'));
  const covered=new Set();
  async function call(method,url,body,session,status=200) {
    const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json','X-Requested-With':'coffee',Origin:base,
      ...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();assert.equal(response.status,status,`${method} ${url}: ${JSON.stringify(data)}`);
    if(response.ok) {
      const route=routes.find(layer=>layer.route.methods[method.toLowerCase()] && layer.regexp.test(url));
      assert.ok(route,`Unrecognized API route: ${method} ${url}`);covered.add(`${method} ${route.route.path}`);
    }
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0],csrf:data.csrf_token};
  }
  const login=async(username,secret=password)=>call('POST','/api/auth/login',{username,password:secret});
  await call('GET','/api/auth/options');
  const admin=await login('admin');
  const member=await call('POST','/api/auth/register',{username:'member',display_name:'測試成員',password,confirm_password:password},null,201);
  await call('GET','/api/auth/me',undefined,member);
  const other=await call('POST','/api/admin/users',{username:'other',display_name:'另一成員',password},admin,201);
  await call('GET','/api/admin/users',undefined,admin);
  await call('PATCH',`/api/admin/users/${other.data.id}`,{active:false},admin);
  await call('PATCH',`/api/admin/users/${other.data.id}`,{active:true,password:'Reset-API-password-456!'},admin);
  await login('other','Reset-API-password-456!');
  const items=[{id:'home',name:'手磨',direction:'unknown'}];
  await call('PUT','/api/grinders',{items,revision:0},member);
  await call('PUT','/api/grinders',{items:[],revision:0},member,409);
  assert.deepEqual((await call('GET','/api/grinders',undefined,member)).data.items,items);
  assert.deepEqual((await call('GET','/api/grinders',undefined,admin)).data.items,[]);
  const bean=(await call('POST','/api/beans',{beans_name:'測試豆',process:'水洗',roast_level:'淺焙'},member)).data.id;
  await call('GET','/api/beans',undefined,member);
  await call('PUT',`/api/beans/${bean}`,{beans_name:'測試豆',process:'水洗',roast_level:'淺焙'},member);
  const details={profiles:[{source:'shop',shop:'A',setting:'中細'},{source:'self'}],stock:'45'};
  await call('PUT',`/api/beans/${bean}`,{beans_name:'測試豆',process:'水洗',roast_level:'淺焙',details},member);
  assert.deepEqual((await call('GET','/api/beans',undefined,member)).data[0].details,details);
  await call('PATCH',`/api/beans/${bean}/finished`,{is_finished:true},member);
  await call('PATCH',`/api/beans/${bean}/finished`,{is_finished:false},member);
  const dripper=(await call('POST','/api/drippers',{name:'測試濾杯',material:'陶瓷'},member,201)).data.id;
  await call('GET','/api/drippers',undefined,member);
  await call('PUT',`/api/drippers/${dripper}`,{name:'測試濾杯',material:'陶瓷'},member);
  const brew={grind:'2.1.0',grinding:{source:'shop',shop:'A'},H_I:'H',bean_id:bean,dripper_id:dripper,bean_weight:15,water_vol:200,aroma:4};
  const pours=[{pour_order:0,volume_ml:40},{pour_order:1,volume_ml:160}];
  const parent=(await call('POST','/api/brews',{brew,pours},member)).data.id;
  const child=(await call('POST','/api/brews',{brew:{...brew,source_brew_id:parent},pours},member)).data.id;
  await call('GET','/api/brews',undefined,member);
  const detail=await call('GET',`/api/brews/${parent}`,undefined,member);assert.equal(detail.data.pours.length,2);
  assert.equal(detail.data.grind,'2.1.0');
  assert.deepEqual(detail.data.grinding,brew.grinding);
  await call('DELETE',`/api/beans/${bean}`,{},member,409);
  await call('DELETE',`/api/drippers/${dripper}`,{},member,409);
  await call('PUT',`/api/brews/${parent}`,{brew,pours},member);
  await call('PATCH',`/api/brews/${parent}/dripper`,{dripper_id:dripper},member);
  await call('PATCH',`/api/brews/${parent}/notes`,{notes:'測試心得'},member);
  await call('PATCH',`/api/brews/${parent}/notes`,{notes:'測試心得'},member);
  await call('PATCH',`/api/brews/${parent}/starred`,{starred:true},member);
  await call('PATCH',`/api/brews/${parent}/starred`,{starred:true},member);
  await call('POST','/api/auth/mcp/revoke-all',{},member);
  await call('DELETE',`/api/brews/${parent}`,{},member);
  const derived=await call('GET',`/api/brews/${child}`,undefined,member);assert.equal(derived.data.source_brew_id,null);
  await call('DELETE',`/api/brews/${child}`,{},member);
  await call('DELETE',`/api/beans/${bean}`,{},member);
  await call('DELETE',`/api/drippers/${dripper}`,{},member);
  const next='Changed-API-password-789!';
  await call('POST','/api/auth/password',{current_password:password,new_password:next,confirm_password:next},member);
  const fresh=await login('member',next);await call('POST','/api/auth/logout',{},fresh);
  const expected=routes.flatMap(layer=>Object.keys(layer.route.methods).map(method=>`${method.toUpperCase()} ${layer.route.path}`));
  assert.deepEqual(expected.filter(route=>!covered.has(route)),[],'A new API needs a successful DB integration case');
  t.diagnostic(`Verified ${covered.size}/${expected.length} API success paths`);
  if(!socketPath) {
    const env={...process.env,DB_HOST:'127.0.0.1',DB_PORT:String(port),DB_USER:'root',DB_PASSWORD:'',DB_NAME:name,DB_SSL:'false',DB_SSL_CA:''};
    const preload=process.env.DB_SQL_AUDIT_DIR?['--require',path.join(__dirname,'helpers/sql-audit.cjs')]:[];
    const checked=await execute(process.execPath,[...preload,'scripts/db-check.js'],{cwd:path.join(__dirname,'..'),env,timeout:20000});
    const summary=JSON.parse(checked.stdout.trim().split('\n').at(-1));assert.equal(summary.ok,true);assert.equal(summary.tables_checked,12);
    const status=await execute(process.execPath,[...preload,'database/migrate.js','--status'],{cwd:path.join(__dirname,'..'),env,timeout:20000});
    assert.match(status.stdout,/Pending: none/);
    await t.test('舊 .NET migration 入口使用同一 Node/TLS 流程，能全新套用及查狀態', {skip:process.env.TEST_DOTNET!=='1'}, async()=>{
      const legacy=`coffee_legacy_test_${randomBytes(8).toString('hex')}`;
      await root.query(`CREATE DATABASE ${legacy}`);
      try {
        const options={cwd:path.join(__dirname,'..'),env:{...env,DB_NAME:legacy},timeout:45000};
        const args=['run','--project','database/CoffeeMigrator','--no-launch-profile','--'];
        const migrated=await execute('dotnet',args,options);
        assert.match(migrated.stdout,/Applied V007/);
        const legacyStatus=await execute('dotnet',[...args,'--status'],options);
        assert.match(legacyStatus.stdout,/Pending: none/);
        await assert.rejects(execute('dotnet',[...args,'--status'],{
          ...options,env:{...options.env,DB_HOST:'test.tidbcloud.com',DB_SSL:'false'},
        }),error=>error.code===1 && /CONFIG_ERROR/.test(error.stderr));
      } finally { await root.query(`DROP DATABASE ${legacy}`); }
    });
  }
});
