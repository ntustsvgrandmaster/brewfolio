const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {randomBytes,createHash}=require('node:crypto');
const mysql=require('mysql2/promise');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {createApp}=require('../backend/app');
const {migrate}=require('../database/migrate');
const {bootstrapAdmin}=require('../scripts/bootstrap-admin');
const hash=value=>createHash('sha256').update(value).digest('hex');

test('OAuth 驗證身份決定所有 MCP 個人資料範圍',{
  skip:!process.env.AUTH_TEST_MYSQL_SOCKET && !process.env.AUTH_TEST_MYSQL_PORT,timeout:90000,
},async t=>{
  const socketPath=process.env.AUTH_TEST_MYSQL_SOCKET;
  if(socketPath) assert.match(socketPath,/^\/private\/tmp\/coffee-auth-mysql-[^/]+\/mysql\.sock$/);
  const port=Number(process.env.AUTH_TEST_MYSQL_PORT);
  if(!socketPath) assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
  const config={...(socketPath?{socketPath}:{host:'127.0.0.1',port}),user:'root',password:''};
  const root=await mysql.createConnection(config), db=`coffee_oauth_test_${randomBytes(8).toString('hex')}`;
  await root.query(`CREATE DATABASE ${db}`);
  const actualPool=mysql.createPool({...config,database:db,connectionLimit:8});
  const [[serverInfo]]=await actualPool.query('SELECT VERSION() AS version');
  const expectedSnapshot=/TiDB/i.test(serverInfo.version)?'START TRANSACTION WITH CONSISTENT SNAPSHOT'
    :'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY';
  const transactionStarts=[];
  let pourReadQueries=0;
  // Run against the configured real engine; do not spoof its version or accepted syntax.
  const pool={query:actualPool.query.bind(actualPool),end:()=>actualPool.end(),getConnection:async()=>{
    const conn=await actualPool.getConnection();
    return {beginTransaction:()=>conn.beginTransaction(),commit:()=>conn.commit(),rollback:()=>conn.rollback(),release:()=>conn.release(),
      query:async(sql,params)=>{
        const text=typeof sql==='string'?sql:sql.sql;
        if(text.includes('FROM pours')) pourReadQueries++;
        if(typeof sql==='string' && /^START TRANSACTION/.test(sql)) {
          transactionStarts.push(sql);
        }
        return conn.query(sql,params);
      },
    };
  }};
  const server=http.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  server.on('request',createApp({pool,env:{APP_ORIGIN:base,MCP_ENABLED:'true'}}));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pool.end();await root.query(`DROP DATABASE ${db}`);await root.end();});
  const conn=await pool.getConnection();await migrate(conn);
  const password='OAuth-local-test-password-123!';
  await bootstrapAdmin(conn,{username:'admin',password,displayName:'管理員'});conn.release();
  async function api(path,method='GET',data,session){
    const res=await fetch(base+path,{method,redirect:'manual',headers:{'Content-Type':'application/json','X-Requested-With':'coffee',Origin:base,
      ...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
    return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie'),headers:res.headers};
  }
  async function register(username){
    const result=await api('/api/auth/register','POST',{username,password,confirm_password:password,display_name:username});
    assert.equal(result.status,201);return {id:result.data.user.id,cookie:result.cookie.split(';')[0],csrf:result.data.csrf_token};
  }
  const alice=await register('alice'), bob=await register('bob');
  const adminLogin=await api('/api/auth/login','POST',{username:'admin',password});
  const admin={id:1,cookie:adminLogin.cookie.split(';')[0],csrf:adminLogin.data.csrf_token};
  async function seed(session,label){
    const bean=(await api('/api/beans','POST',{beans_name:label+'_BEAN'},session)).data.id;
    await api('/api/beans','POST',{beans_name:label+'_UNUSED'},session);
    // Identical names/materials across users must not turn a name filter into global access.
    const dripper=(await api('/api/drippers','POST',{name:'V60',material:'樹脂'},session)).data.id;
    const ceramic=(await api('/api/drippers','POST',{name:'V60',material:'陶瓷'},session)).data.id;
    const privateDripper=(await api('/api/drippers','POST',{name:label+'_PRIVATE_DRIPPER',material:label+'_PRIVATE_MATERIAL'},session)).data.id;
    const first=await api('/api/brews','POST',{brew:{H_I:'I',bean_id:bean,dripper_id:dripper,notes:label+'_NOTES',aroma:4},pours:[{pour_order:0,volume_ml:40,duration_s:10}]},session);
    const second=await api('/api/brews','POST',{brew:{H_I:'I',bean_id:bean,dripper_id:ceramic,source_brew_id:first.data.id,notes:label+'_SECOND',aroma:5},pours:[{pour_order:0,volume_ml:70,duration_s:20}]},session);
    assert.equal(first.status,200);assert.equal(second.status,200);return {bean,dripper,ceramic,privateDripper,first:first.data.id,second:second.data.id};
  }
  const a=await seed(alice,'ALICE'),b=await seed(bob,'BOB'),ad=await seed(admin,'ADMIN');
  await pool.query("INSERT INTO brews(H_I,notes,owner_id) VALUES ('H','UNCLAIMED_PRIVATE',NULL)");
  const registration=await api('/register','POST',{client_name:'MCP test client',redirect_uris:['http://127.0.0.1:9999/callback'],
    grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none',scope:'coffee:read'});
  assert.equal(registration.status,201);
  const client=registration.data;
  async function tokenRequest(data){
    const res=await fetch(base+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data)});
    return {status:res.status,data:await res.json()};
  }
  async function begin(session,overrides={},oauthClient=client){
    const verifier=randomBytes(32).toString('base64url');
    const params={response_type:'code',client_id:oauthClient.client_id,redirect_uri:oauthClient.redirect_uris[0],scope:'coffee:read',state:'bound-state',
      resource:base+'/mcp',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',...overrides};
    const response=await fetch(base+'/authorize?'+new URLSearchParams(params),{redirect:'manual',headers:session?{Cookie:session.cookie}:{}});
    return {response,verifier,params,client:oauthClient};
  }
  async function approve(start,session,decision='allow',extra={}){
    assert.equal(start.response.status,302);
    const consent=new URL(start.response.headers.get('location'),base);
    assert.equal(consent.pathname,'/oauth/consent');
    const res=await fetch(consent,{headers:{Cookie:session.cookie}});
    assert.equal(res.status,200);
    // Real browser forms with no-referrer send Origin: null and fail strict CSRF checks.
    assert.equal(res.headers.get('referrer-policy'),'same-origin');
    const page=await res.text();assert.ok(page.includes('唯讀'));assert.ok(page.includes('不能讀取其他人'));
    const csrf=page.match(/name="csrf" value="([^"]+)"/)[1];
    const approved=await fetch(base+'/oauth/consent',{method:'POST',redirect:'manual',
      headers:{Cookie:session.cookie,Origin:base,'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({request:consent.searchParams.get('request'),csrf,decision,...extra})});
    assert.equal(approved.status,303);
    const callback=new URL(approved.headers.get('location'));
    assert.equal(callback.searchParams.get('state'),'bound-state');assert.equal(callback.searchParams.get('iss'),base+'/');
    return {callback,request:consent.searchParams.get('request')};
  }
  async function authorize(session,oauthClient=client,extra={}){
    const start=await begin(session,{},oauthClient),{callback}=await approve(start,session,'allow',extra);
    const result=await tokenRequest({grant_type:'authorization_code',code:callback.searchParams.get('code'),code_verifier:start.verifier,
      client_id:oauthClient.client_id,redirect_uri:oauthClient.redirect_uris[0],resource:base+'/mcp',...(oauthClient.client_secret?{client_secret:oauthClient.client_secret}:{})});
    assert.equal(result.status,200,JSON.stringify(result.data));return result.data;
  }
  async function mcp(tokens,extraHeaders={}){
    const connection=new Client({name:'owner-isolation-test',version:'1.0.0'});
    t.after(()=>connection.close());
    await connection.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+tokens.access_token,...extraHeaders}}}));
    return connection;
  }
  const call=(connection,name,args)=>connection.callTool({name,arguments:args});
  async function status(token){
    const res=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});await res.text();return res.status;
  }
  let aliceTokens,bobTokens,aliceMcp,bobMcp;
  await t.test('OAuth discovery、PKCE、登入及明確同意後才發 token',async()=>{
    const prm=await (await fetch(base+'/.well-known/oauth-protected-resource/mcp')).json();
    assert.equal(prm.resource,base+'/mcp');assert.deepEqual(prm.scopes_supported,['coffee:read']);
    const metadata=await (await fetch(base+'/.well-known/oauth-authorization-server')).json();
    assert.deepEqual(metadata.code_challenge_methods_supported,['S256']);
    const missing=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(missing.status,401);assert.ok(missing.headers.get('www-authenticate').includes('resource_metadata='));
    const loggedOut=await begin(null);assert.ok(loggedOut.response.headers.get('location').startsWith('/?return_to='));
    aliceTokens=await authorize(alice,client,{user_id:String(bob.id),owner_id:String(bob.id)});bobTokens=await authorize(bob);
    assert.notEqual(aliceTokens.access_token,bobTokens.access_token);
    const [[stored]]=await pool.query('SELECT token_hash FROM oauth_tokens WHERE token_hash=?',[hash(aliceTokens.access_token)]);
    assert.equal(stored.token_hash,hash(aliceTokens.access_token));assert.notEqual(stored.token_hash,aliceTokens.access_token);
    aliceMcp=await mcp(aliceTokens,{'X-User-Id':String(bob.id),'X-Owner-Id':String(bob.id)});bobMcp=await mcp(bobTokens);
  });
  await t.test('個人顯示編號經 OAuth 隔離，來源同時回傳內部 ID 與顯示編號', async () => {
    for (const [connection, records] of [[aliceMcp,a],[bobMcp,b]]) {
      const result = await call(connection,'search_brews',{display_number:1,include_summary:true,include_pours:true});
      assert.notEqual(result.isError,true);
      assert.equal(result.structuredContent.total_matching_brews,1);
      assert.equal(result.structuredContent.brews[0].id,records.first);
      assert.equal(result.structuredContent.brews[0].display_number,1);
      const child = await call(connection,'get_brew',{brew_id:records.second});
      assert.equal(child.structuredContent.brew.display_number,2);
      assert.equal(child.structuredContent.brew.source_brew_id,records.first);
      assert.equal(child.structuredContent.brew.source_display_number,1);
      const missing = await call(connection,'search_brews',{display_number:999999});
      assert.equal(missing.structuredContent.total_matching_brews,0);
    }
  });
  await t.test('並行搜尋、豆款摘要、總數及分頁只含自己，admin 也沒有全域讀取',async()=>{
    const [ar,br]=await Promise.all([call(aliceMcp,'search_brews',{}),call(bobMcp,'search_brews',{})]);
    for(const [result,own,other] of [[ar,a,'BOB'],[br,b,'ALICE']]){
      assert.notEqual(result.isError,true);assert.equal(result.structuredContent.total_matching_brews,2);
      assert.deepEqual(result.structuredContent.brews.map(row=>row.id).sort((a,b)=>a-b),[own.first,own.second]);
      assert.equal(result.structuredContent.beans.length,2);assert.ok(!JSON.stringify(result).includes(other));
      assert.ok(!JSON.stringify(result).includes('UNCLAIMED_PRIVATE'));
    }
    const adminMcp=await mcp(await authorize(admin));
    const adminResult=await call(adminMcp,'search_brews',{});assert.equal(adminResult.structuredContent.total_matching_brews,2);
    assert.ok(transactionStarts.length>0);
    assert.ok(transactionStarts.every(sql=>sql===expectedSnapshot));
    assert.ok(adminResult.structuredContent.brews.every(row=>[ad.first,ad.second].includes(row.id)));
    const filtered=await call(aliceMcp,'search_brews',{bean_id:b.bean});assert.equal(filtered.structuredContent.total_matching_brews,0);assert.deepEqual(filtered.structuredContent.beans,[]);
    const first=await call(aliceMcp,'search_brews',{limit:1});assert.equal(first.structuredContent.total_matching_brews,2);assert.equal(first.structuredContent.has_more,true);
    const next=await call(aliceMcp,'search_brews',{limit:1,offset:1});assert.notEqual(first.structuredContent.brews[0].id,next.structuredContent.brews[0].id);
  });
  await t.test('單筆、注水及比較拒絕他人 ID，工具參數無法指定身份',async()=>{
    const own=await call(aliceMcp,'get_brew',{brew_id:a.first});assert.equal(own.structuredContent.brew.pours[0].volume_ml,40);
    assert.match(own.structuredContent.brew.brewed_at_local,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const compare=await call(aliceMcp,'compare_brews',{left_brew_id:a.first,right_brew_id:a.second});assert.notEqual(compare.isError,true);
    for(const [tool,args] of [
      ['get_brew',{brew_id:b.first}],['get_brew',{brew_id:2147483647}],
      ['compare_brews',{left_brew_id:a.first,right_brew_id:b.first}],['compare_brews',{left_brew_id:b.first,right_brew_id:a.first}],
      ['compare_brews',{left_brew_id:b.first,right_brew_id:b.second}],
      ['search_brews',{owner_id:bob.id}],['get_brew',{brew_id:b.first,user_id:bob.id}],
      ['compare_brews',{left_brew_id:a.first,right_brew_id:b.first,owner_id:bob.id}],
    ]){
      const result=await call(aliceMcp,tool,args);assert.equal(result.isError,true,tool);
      assert.ok(!JSON.stringify(result).includes('BOB_NOTES'));assert.ok(!result.structuredContent?.left);
    }
    await pool.query('UPDATE brews SET bean_id=?,source_brew_id=? WHERE id=?',[b.bean,b.first,a.first]);
    const broken=await call(aliceMcp,'get_brew',{brew_id:a.first});
    assert.equal(broken.structuredContent.brew.bean.id,null);assert.equal(broken.structuredContent.brew.source_brew_id,null);
    assert.ok(!JSON.stringify(broken).includes('BOB_BEAN'));
    await pool.query('UPDATE brews SET bean_id=?,source_brew_id=NULL WHERE id=?',[a.bean,a.first]);
    const {tools}=await aliceMcp.listTools();for(const tool of tools){assert.ok(!tool.inputSchema.properties.owner_id);assert.ok(!tool.inputSchema.properties.user_id);}
  });
  await t.test('濾杯資訊、名稱／材質／ID 篩選及統計只使用已授權帳號資料',async()=>{
    const own=await call(aliceMcp,'get_brew',{brew_id:a.first});
    assert.deepEqual(own.structuredContent.brew.dripper,{id:a.dripper,name:'V60',material:'樹脂'});
    for(const filters of [{dripper_id:a.dripper},{dripper_name:'v60',dripper_material:'樹脂'}]){
      const response=await call(aliceMcp,'search_brews',filters);assert.notEqual(response.isError,true,JSON.stringify(response));
      const result=response.structuredContent;
      assert.equal(result.total_matching_brews,1);assert.deepEqual(result.brews.map(row=>row.id),[a.first]);
      assert.deepEqual(result.brews[0].dripper,own.structuredContent.brew.dripper);
      assert.equal(result.beans.find(bean=>bean.id===a.bean).evidence.brew_count,1);
      assert.equal(result.beans.find(bean=>bean.id===a.bean).evidence.aroma_average,4);
    }
    const refined=(await call(aliceMcp,'search_brews',{bean_id:a.bean,dripper_id:a.dripper,min_aroma:5})).structuredContent;
    assert.equal(refined.total_matching_brews,0);assert.equal(refined.beans[0].evidence.brew_count,1);
    assert.equal(refined.beans[0].evidence.aroma_average,4);assert.equal(refined.beans[0].evidence.matching_count,0);
    const page=(await call(aliceMcp,'search_brews',{dripper_name:'V60',limit:1})).structuredContent;
    assert.equal(page.total_matching_brews,2);assert.equal(page.has_more,true);
    for(const filters of [{dripper_id:b.dripper},{dripper_id:a.dripper,dripper_material:'陶瓷'},{dripper_name:'V%_'},{dripper_material:"樹脂%' OR 1=1 --"}]){
      assert.equal((await call(aliceMcp,'search_brews',filters)).structuredContent.total_matching_brews,0);
    }
    const comparison=(await call(aliceMcp,'compare_brews',{left_brew_id:a.first,right_brew_id:a.second})).structuredContent;
    assert.equal(comparison.comparison.same_saved_dripper,false);assert.equal(comparison.right.dripper.material,'陶瓷');
    await pool.query('UPDATE brews SET dripper_id=NULL WHERE id=?',[a.first]);
    assert.equal((await call(aliceMcp,'get_brew',{brew_id:a.first})).structuredContent.brew.dripper,null);
    assert.equal((await call(aliceMcp,'compare_brews',{left_brew_id:a.first,right_brew_id:a.second})).structuredContent.comparison.same_saved_dripper,null);
    await pool.query('UPDATE brews SET dripper_id=? WHERE id=?',[b.privateDripper,a.first]);
    const malformed=(await call(aliceMcp,'get_brew',{brew_id:a.first})).structuredContent.brew;
    assert.equal(malformed.dripper,null);assert.ok(!JSON.stringify(malformed).includes('BOB_PRIVATE'));
    for(const filters of [{dripper_id:b.privateDripper},{dripper_name:'BOB_PRIVATE_DRIPPER'},{dripper_material:'BOB_PRIVATE_MATERIAL'}]){
      assert.equal((await call(aliceMcp,'search_brews',filters)).structuredContent.total_matching_brews,0);
    }
    await pool.query('UPDATE brews SET dripper_id=? WHERE id=?',[a.dripper,a.first]);
    assert.equal((await api(`/api/drippers/${a.dripper}`,'PUT',{name:'V60',material:null},alice)).status,200);
    assert.deepEqual((await call(aliceMcp,'get_brew',{brew_id:a.first})).structuredContent.brew.dripper,{id:a.dripper,name:'V60',material:null});
    assert.equal((await api(`/api/drippers/${a.dripper}`,'PUT',{name:'V60',material:'樹脂'},alice)).status,200);
  });
  await t.test('別名展開、焙度處理法與奶咖備註經真實 SQL 執行且維持 OAuth 隔離',async()=>{
    const [savedBeans]=await pool.query('SELECT id,beans_name,process,roast_level FROM myBeans WHERE id IN (?,?,?)',[a.bean,b.bean,ad.bean]);
    const [savedDrippers]=await pool.query('SELECT id,name,material FROM drippers WHERE id IN (?,?)',[a.dripper,a.ceramic]);
    const [savedBrews]=await pool.query('SELECT id,H_I,notes FROM brews WHERE id IN (?,?)',[a.first,a.second]);
    try {
      for(const item of [a,b,ad]) await pool.query("UPDATE myBeans SET beans_name='巴拿馬 藝伎 Geisha',process='Washed',roast_level='Light Roast' WHERE id=?",[item.bean]);
      await pool.query("UPDATE drippers SET name='Hario Switch',material='Resin' WHERE id=?",[a.dripper]);
      await pool.query("UPDATE drippers SET name='MUGEN x SWITCH' WHERE id=?",[a.ceramic]);
      await pool.query("UPDATE brews SET notes='冰奶咖，蜂蜜風味' WHERE id=?",[a.first]);
      await pool.query("UPDATE brews SET H_I='H',notes='熱奶咖' WHERE id=?",[a.second]);
      const search=async filters=>{
        const response=await call(aliceMcp,'search_brews',filters);
        assert.notEqual(response.isError,true,JSON.stringify(response));return response.structuredContent;
      };
      const result=await search({bean_name:'瑰夏',process:'水洗',roast_level:'淺焙',limit:1});
      assert.equal(result.total_matching_brews,2);assert.equal(result.has_more,true);
      assert.deepEqual(result.beans.map(bean=>bean.id),[a.bean]);
      assert.equal(result.beans[0].evidence.brew_count,2);
      assert.ok(result.brews.every(row=>[a.first,a.second].includes(row.id)));
      assert.deepEqual(result.applied_expansions.map(e=>e.matched),['variety.geisha','process.washed','roast.light']);
      const next=await search({bean_name:'Gesha',limit:1,offset:1});
      assert.equal(next.total_matching_brews,2);assert.notEqual(next.brews[0].id,result.brews[0].id);
      assert.equal((await search({bean_name:'瑰夏',alias_mode:'literal'})).total_matching_brews,0);
      for(const args of [{bean_name:'瑰夏',bean_id:b.bean},{bean_name:"藝伎%' OR 1=1 --"},
        {bean_name:'瑰夏',dripper_id:b.dripper},{bean_name:'Geisha',process:'日曬'}]) {
        assert.equal((await search(args)).total_matching_brews,0);
      }
      const dripper=await search({dripper_name:'Switch',dripper_material:'樹脂'});
      assert.deepEqual(dripper.brews.map(row=>row.id),[a.first]);
      assert.equal(dripper.beans.find(bean=>bean.id===a.bean).evidence.brew_count,1);
      const milk=await search({notes_query:'冰奶咖',notes_category:'drink_form'});
      assert.deepEqual(milk.brews.map(row=>row.id),[a.first]);
      assert.equal(milk.effective_filters.drink_type,'I');
      assert.deepEqual(milk.applied_expansions.map(e=>e.matched),['drink.iced','drink_form.milk']);
      assert.equal(milk.beans.find(bean=>bean.id===a.bean).evidence.brew_count,1);
      assert.equal((await search({notes_query:'冰奶咖',notes_category:'drink_form',drink_type:'H'})).query_executed,false);
      const honey=await search({notes_query:'Honey',notes_category:'auto'});
      assert.equal(honey.query_executed,false);assert.equal(honey.total_matching_brews,null);
      assert.deepEqual(honey.ambiguous_terms[0].candidates.map(e=>e.id),['process.honey','sensory.honey']);
      assert.deepEqual((await search({notes_query:'Honey',notes_category:'sensory'})).brews.map(row=>row.id),[a.first]);
      assert.equal((await search({roast_level:'Light Medium Roast'})).search_status,'needs_clarification');
      const unknown=await search({bean_name:'我自訂的未知豆名'});
      assert.equal(unknown.total_matching_brews,0);assert.equal(unknown.unknown_terms[0].action,'literal_search');
      await pool.query("UPDATE drippers SET name='Kalita Wave' WHERE id=?",[a.dripper]);
      await pool.query("UPDATE drippers SET name='Kalita   Wave' WHERE id=?",[a.ceramic]);
      assert.deepEqual((await search({dripper_name:'Kalita   Wave'})).brews.map(row=>row.id),[a.first]);
      assert.deepEqual((await search({dripper_name:'Kalita   Wave',alias_mode:'literal'})).brews.map(row=>row.id),[a.second]);
      await pool.query("UPDATE myBeans SET beans_name='Catuaí' WHERE id=?",[a.bean]);
      assert.equal((await search({bean_name:'Catuai'})).total_matching_brews,2);
      await pool.query("UPDATE myBeans SET beans_name='Tarrazú' WHERE id=?",[a.bean]);
      assert.equal((await search({bean_name:'Tarrazu'})).total_matching_brews,2);
    } finally {
      for(const row of savedBeans) await pool.query('UPDATE myBeans SET beans_name=?,process=?,roast_level=? WHERE id=?',[row.beans_name,row.process,row.roast_level,row.id]);
      for(const row of savedDrippers) await pool.query('UPDATE drippers SET name=?,material=? WHERE id=?',[row.name,row.material,row.id]);
      for(const row of savedBrews) await pool.query('UPDATE brews SET H_I=?,notes=? WHERE id=?',[row.H_I,row.notes,row.id]);
    }
  });
  await t.test('批次注水、列舉 OR、比例、中位數與缺值排除經真實 DB 且不洩漏其他帳號',async()=>{
    const [savedBeans]=await pool.query('SELECT id,process,roast_level FROM myBeans WHERE id IN (?,?)',[a.bean,b.bean]);
    const [savedBrews]=await pool.query('SELECT id,H_I,bean_weight,water_vol,ice_vol,water_temp,aroma,notes FROM brews WHERE id IN (?,?)',[a.first,a.second]);
    const extraBeans=[],extraBrews=[];
    const search=async args=>{
      const response=await call(aliceMcp,'search_brews',args);
      assert.notEqual(response.isError,true,JSON.stringify(response));return response.structuredContent;
    };
    async function addBean(label,process,roast_level){
      const response=await api('/api/beans','POST',{beans_name:label,process,roast_level},alice);
      assert.equal(response.status,200);extraBeans.push(response.data.id);return response.data.id;
    }
    async function addBrew(bean_id,overrides={},pours=[]){
      const response=await api('/api/brews','POST',{brew:{H_I:'I',bean_id,bean_weight:15,water_vol:150,
        ice_vol:75,water_temp:92,aroma:4,notes:'SEARCH_FEATURE',...overrides},pours},alice);
      assert.equal(response.status,200);extraBrews.push(response.data.id);return response.data.id;
    }
    try {
      for(const item of [a,b]) await pool.query("UPDATE myBeans SET process='Washed',roast_level='Light Roast' WHERE id=?",[item.bean]);
      await pool.query("UPDATE brews SET H_I='I',bean_weight=15,water_vol=150,ice_vol=75,water_temp=90,aroma=4,notes='SEARCH_FEATURE' WHERE id=?",[a.first]);
      await pool.query("UPDATE brews SET H_I='I',bean_weight=15,water_vol=180,ice_vol=0,water_temp=94,aroma=5,notes='SEARCH_FEATURE' WHERE id=?",[a.second]);
      const ultra=await addBean('Ultra feature','水洗','極淺焙');
      const mid=await addBean('Middle feature','水洗','中淺焙');
      const missing=await addBean('Missing feature',null,null);
      const noProcess=await addBean('No process feature',null,'淺焙');
      const ultraBrew=await addBrew(ultra,{bean_weight:null,water_vol:100,ice_vol:null,water_temp:null},[
        {pour_order:2,volume_ml:80,duration_s:10,wait_s:null},{pour_order:0,volume_ml:20,duration_s:null,wait_s:0},
      ]);
      await addBrew(mid);const missingBrew=await addBrew(missing);await addBrew(noProcess);
      const orphan=await addBrew(null);
      // Legacy snapshots do not fill missing master metadata for the filter.
      await pool.query("UPDATE brews SET process='Washed',roast_level='Light Roast' WHERE id=?",[orphan]);
      const common={drink_type:'I',roast_levels:['roast.light','roast.ultra_light'],processes:['process.washed'],min_aroma:4};
      const before=pourReadQueries;
      const result=await search({...common,include_pours:true,include_summary:true,limit:2});
      assert.equal(pourReadQueries-before,1,'one batch pours read, regardless of returned brew count');
      assert.equal(result.total_matching_brews,3);assert.equal(result.returned_brew_count,2);assert.equal(result.has_more,true);
      assert.equal(result.excluded_missing_metadata,3,'union of missing fields, same owner and other filters');
      assert.deepEqual(result.resolved_terms.map(term=>term.id),['process.washed','roast.light','roast.ultra_light']);
      assert.ok(result.brews.every(row=>[a.first,a.second,ultraBrew].includes(row.id)));
      assert.deepEqual(result.brews.find(row=>row.id===ultraBrew).pours.map(p=>p.pour_order),[0,2]);
      assert.equal(result.brews.find(row=>row.id===ultraBrew).pours[0].wait_s,0);
      assert.equal(result.brews.find(row=>row.id===ultraBrew).match_basis.find(item=>item.field==='roast_level').resolved_ids[0],'roast.ultra_light');
      const metrics=result.summary.metrics;
      assert.equal(result.summary.brew_count,3);
      assert.deepEqual(metrics.water_temperature_c,{valid_count:2,missing_or_invalid_count:1,min:90,max:94,median:92});
      assert.deepEqual(metrics.water_to_coffee_ratio,{valid_count:2,missing_or_invalid_count:1,min:10,max:12,median:11});
      assert.equal(metrics.ice_fraction.valid_count,2);assert.equal(metrics.ice_fraction.missing_or_invalid_count,1);
      assert.ok(Math.abs(metrics.ice_fraction.median-1/6)<1e-12);
      const page=await search({...common,include_summary:true,limit:1,offset:2});
      assert.deepEqual(page.summary,result.summary);assert.equal(page.excluded_missing_metadata,3);
      const bounded=await search({...common,water_to_coffee_ratio:{min:9,max:13}});
      assert.deepEqual(new Set(bounded.brews.map(row=>row.id)),new Set([a.first,a.second]));
      assert.equal(bounded.excluded_missing_metadata,3);
      assert.deepEqual((await search({...common,ice_fraction:{min:0,max:0}})).brews.map(row=>row.id),[a.second]);
      assert.deepEqual((await search({...common,ice_fraction:{min:1/3,max:1/3}})).brews.map(row=>row.id),[a.first]);
      assert.equal((await search({...common,notes_query:'does-not-exist'})).excluded_missing_metadata,0);
      const unchanged=pourReadQueries;
      assert.ok((await search(common)).brews.every(row=>!Object.hasOwn(row,'pours')));
      assert.equal(pourReadQueries,unchanged);
      const empty=await search({...common,bean_id:b.bean,include_pours:true,include_summary:true});
      assert.equal(empty.total_matching_brews,0);assert.equal(empty.excluded_missing_metadata,0);
      assert.equal(pourReadQueries,unchanged,'empty pages do not issue a pours query');
      for(const metric of Object.values(empty.summary.metrics)) assert.deepEqual(metric,{valid_count:0,missing_or_invalid_count:0,min:null,max:null,median:null});
      assert.deepEqual((await search({bean_id:missing,include_pours:true})).brews.find(row=>row.id===missingBrew).pours,[]);
      const ambiguous=await search({roast_levels:['Light Medium Roast'],include_summary:true});
      assert.equal(ambiguous.query_executed,false);assert.equal(ambiguous.excluded_missing_metadata,null);assert.equal(ambiguous.summary,null);
      await pool.query('UPDATE brews SET bean_weight=20,water_vol=200,ice_vol=100,water_temp=92 WHERE id=?',[ultraBrew]);
      const odd=await search({...common,include_summary:true});
      assert.equal(odd.summary.metrics.water_to_coffee_ratio.median,10);assert.equal(odd.summary.metrics.water_temperature_c.median,92);
      assert.ok(Math.abs(odd.summary.metrics.ice_fraction.median-1/3)<1e-12);
    } finally {
      if(extraBrews.length){
        await pool.query('DELETE FROM pours WHERE brew_id IN (?)',[extraBrews]);
        await pool.query('DELETE FROM brews WHERE id IN (?)',[extraBrews]);
      }
      if(extraBeans.length) await pool.query('DELETE FROM myBeans WHERE id IN (?)',[extraBeans]);
      for(const row of savedBeans) await pool.query('UPDATE myBeans SET process=?,roast_level=? WHERE id=?',[row.process,row.roast_level,row.id]);
      for(const row of savedBrews) await pool.query('UPDATE brews SET H_I=?,bean_weight=?,water_vol=?,ice_vol=?,water_temp=?,aroma=?,notes=? WHERE id=?',
        [row.H_I,row.bean_weight,row.water_vol,row.ice_vol,row.water_temp,row.aroma,row.notes,row.id]);
    }
  });
  await t.test('拒絕錯誤 audience、scope、過期、共用 token 與跨 client 交換',async()=>{
    for(const value of [undefined,'test-only-shared-token',randomBytes(32).toString('hex')]) assert.equal(await status(value),401);
    const badResource=await begin(alice,{resource:'https://elsewhere.example/mcp'});assert.ok(new URL(badResource.response.headers.get('location')).searchParams.get('error'));
    const badRedirect=await begin(alice,{redirect_uri:'https://evil.example/callback'});assert.equal(badRedirect.response.status,400);
    const wrongScope=await begin(alice,{scope:'admin:all'});assert.equal(new URL(wrongScope.response.headers.get('location')).searchParams.get('error'),'invalid_scope');
    const plain=await begin(alice,{code_challenge_method:'plain'});assert.ok(new URL(plain.response.headers.get('location')).searchParams.get('error'));
    const start=await begin(alice),{callback}=await approve(start,alice);
    const body={grant_type:'authorization_code',client_id:client.client_id,code:callback.searchParams.get('code'),redirect_uri:client.redirect_uris[0],resource:base+'/mcp'};
    assert.equal((await tokenRequest({...body,code_verifier:randomBytes(32).toString('base64url')})).status,400);
    assert.equal((await tokenRequest({...body,code_verifier:start.verifier,resource:'https://evil.example/mcp'})).status,400);
    const valid=await tokenRequest({...body,code_verifier:start.verifier});assert.equal(valid.status,200);
    assert.equal((await tokenRequest({...body,code_verifier:start.verifier})).status,400);
    const [[grant]]=await pool.query('SELECT grant_id FROM oauth_tokens WHERE token_hash=?',[hash(valid.data.access_token)]);
    await pool.query("UPDATE oauth_grants SET resource='https://evil.example/mcp' WHERE id=?",[grant.grant_id]);assert.equal(await status(valid.data.access_token),401);
    await pool.query("UPDATE oauth_grants SET resource=?,scope='admin:all' WHERE id=?",[base+'/mcp',grant.grant_id]);assert.equal(await status(valid.data.access_token),401);
    await pool.query("UPDATE oauth_grants SET scope='coffee:read' WHERE id=?",[grant.grant_id]);
    await pool.query('UPDATE oauth_tokens SET expires_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE) WHERE token_hash=?',[hash(valid.data.access_token)]);assert.equal(await status(valid.data.access_token),401);
    const denied=await approve(await begin(alice),alice,'deny');assert.equal(denied.callback.searchParams.get('error'),'access_denied');assert.equal(denied.callback.searchParams.get('code'),null);
  });
  await t.test('同意請求綁定登入者與 CSRF，不接受另一帳號接手',async()=>{
    const start=await begin(alice),url=new URL(start.response.headers.get('location'),base);
    assert.equal((await fetch(url,{headers:{Cookie:bob.cookie}})).status,404);
    const body={request:url.searchParams.get('request'),decision:'allow',csrf:alice.csrf};
    const response=await fetch(base+'/oauth/consent',{method:'POST',headers:{Cookie:alice.cookie,Origin:'https://evil.example','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
    assert.equal(response.status,403);
    const wrong=await fetch(base+'/oauth/consent',{method:'POST',headers:{Cookie:alice.cookie,Origin:base,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...body,csrf:'wrong'})});assert.equal(wrong.status,403);
    for(const headers of [
      {Cookie:alice.cookie,Origin:'null','Sec-Fetch-Site':'same-origin'},
      {Cookie:alice.cookie,Origin:base,'Sec-Fetch-Site':'cross-site'},
      {Origin:base},
    ]){
      const rejected=await fetch(base+'/oauth/consent',{method:'POST',headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
      assert.equal(rejected.status,403);
    }
    // Rejected submissions do not consume or approve the request; the genuine form still works.
    const allowed=await approve(start,alice);assert.ok(allowed.callback.searchParams.get('code'));
  });
  await t.test('Refresh 輪替及重放、client 撤銷、使用者撤銷只影響自己的授權',async()=>{
    const original=await authorize(alice);
    const refresh={grant_type:'refresh_token',client_id:client.client_id,resource:base+'/mcp',refresh_token:original.refresh_token};
    const rotated=await tokenRequest(refresh);assert.equal(rotated.status,200);assert.notEqual(rotated.data.refresh_token,original.refresh_token);
    assert.equal((await tokenRequest(refresh)).status,400);assert.equal(await status(rotated.data.access_token),401);
    const revocable=await authorize(alice);
    const revoked=await fetch(base+'/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:client.client_id,token:revocable.access_token})});assert.equal(revoked.status,200);assert.equal(await status(revocable.access_token),401);
    assert.equal((await api('/api/auth/mcp/revoke-all','POST',{},alice)).status,200);
    assert.equal(await status(aliceTokens.access_token),401);assert.equal(await status(bobTokens.access_token),200);
  });
  await t.test('機密 client 的 secret 只存雜湊，不能省略或用另一 client 交換 code',async()=>{
    const created=await api('/register','POST',{client_name:'confidential',redirect_uris:['https://client.example/callback'],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'client_secret_post'});
    assert.equal(created.status,201);const confidential=created.data;
    const [[stored]]=await pool.query('SELECT metadata,secret_hash FROM oauth_clients WHERE client_id=?',[confidential.client_id]);
    assert.equal(stored.secret_hash,hash(confidential.client_secret));assert.ok(!JSON.stringify(stored.metadata).includes(confidential.client_secret));
    const start=await begin(bob,{},confidential),{callback}=await approve(start,bob);
    const body={grant_type:'authorization_code',client_id:confidential.client_id,code:callback.searchParams.get('code'),code_verifier:start.verifier,redirect_uri:confidential.redirect_uris[0],resource:base+'/mcp'};
    assert.equal((await tokenRequest(body)).status,401);
    assert.equal((await tokenRequest({...body,client_id:client.client_id})).status,400);
    assert.equal((await tokenRequest({...body,client_secret:confidential.client_secret})).status,200);
  });
  await t.test('網站登出、變更密碼與停用帳號撤銷 OAuth，不會在重新啟用後復活',async()=>{
    const grant=await authorize(alice);
    assert.equal((await api('/api/auth/logout','POST',{},alice)).status,200);assert.equal(await status(grant.access_token),401);
    const bobGrant=await authorize(bob);
    assert.equal((await api('/api/auth/password','POST',{current_password:password,new_password:'Changed-OAuth-password-456!',confirm_password:'Changed-OAuth-password-456!'},bob)).status,200);
    assert.equal(await status(bobGrant.access_token),401);
    const login=await api('/api/auth/login','POST',{username:'bob',password:'Changed-OAuth-password-456!'});
    const session={cookie:login.cookie.split(';')[0],csrf:login.data.csrf_token};const finalGrant=await authorize(session);
    assert.equal((await api(`/api/admin/users/${bob.id}`,'PATCH',{active:false},admin)).status,200);assert.equal(await status(finalGrant.access_token),401);
    assert.equal((await api(`/api/admin/users/${bob.id}`,'PATCH',{active:true},admin)).status,200);assert.equal(await status(finalGrant.access_token),401);
  });
});
