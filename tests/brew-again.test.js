const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function frontend() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, {
        attributes: {}, setAttribute(name, value) { this.attributes[name] = String(value); }, getAttribute(name) { return this.attributes[name]; },
        value: '', hidden: false, textContent: '', disabled: false, isConnected: true, children: [], style: {}, focus() {},
        replaceChildren() { this.children = []; }, appendChild(node) { this.children.push(node); },
        classList: {
          remove(name) { classes.delete(name); },
          add(name) { classes.add(name); },
          contains(name) { return classes.has(name); },
          toggle(name, active = !classes.has(name)) {
            if (active) classes.add(name);
            else classes.delete(name);
            return active;
          },
        },
        set innerHTML(html) {
          this.html = html;
          for (const match of html.matchAll(/id="([^"]+)"/g)) get(match[1]).value = '';
        }, get innerHTML() { return this.html || ''; },
      });
    }
    return nodes.get(id);
  };
  const context = vm.createContext({ console, window: { location: { hostname: 'localhost' }, coffeeAuth: { fetch: (...args) => context.fetch(...args), start() {}, closePanel() {} } },
    document: { getElementById: get, querySelectorAll: () => [], createElement: tagName => Object.assign(get(`node-${nodes.size}`), {tagName}), createTextNode: textContent => ({tagName:'#text',textContent}) },
    cancelAnimationFrame() {}, setTimeout() {},
    fetch: async url => ({
      ok: true,
      json: async () => url.endsWith('/drippers')
        ? [{ id: 8, name: 'Hario Switch', material: '陶瓷' }, { id: 9, name: 'V60', material: '樹脂' }]
        : [{ id: 3, beans_name: 'Test bean' }],
    }),
  });
  const script = fs.readFileSync(path.join(__dirname, '../frontend/journal.js'), 'utf8');
  vm.runInContext(script, context);
  return { context, get, run: code => vm.runInContext(code, context) };
}

test('再煮一杯複製參數與注水量，重置結果，儲存來源且一般新增不沿用來源', async () => {
  const f = frontend();
  f.run(`currentBrew = { id: 42, bean_id: 3, dripper_id: 8, bean_weight: 15, grind: 2, H_I: 'I', water_vol: 200, water_temp: 90, ice_vol: 0, sour: 5, notes: 'old', pours: [{pour_order:0,volume_ml:40,duration_s:10,wait_s:30},{pour_order:1,volume_ml:160,duration_s:40,wait_s:20}] }; tRunning=true; tLaps=[{}];`);
  await f.run('brewAgain()');
  assert.equal(f.get('f-bean-weight').value, 15);
  assert.equal(f.get('f-beans').value, '3');
  assert.equal(f.get('f-dripper').value, '8');
  assert.match(f.get('f-dripper').innerHTML, /Hario Switch（陶瓷）/);
  assert.equal(f.get('f-ice-vol').value, 0);
  assert.equal(f.get('pour-1-vol').value, 160);
  assert.equal(f.get('pour-0-dur').value, '');
  assert.equal(f.get('pour-1-wait').value, '');
  assert.equal(f.get('f-notes').value, '');
  assert.equal(f.run('scoreValues.sour'), 0);
  assert.equal(f.run('tRunning'), false);
  assert.equal(f.run('tLaps.length'), 0);
  let payload;
  const loadOptions = f.context.fetch;
  f.context.fetch = async (_, options) => {
    payload = JSON.parse(options.body);
    return { ok: true, json: async () => ({ id: 100 }) };
  };
  f.run('showList = () => {};');
  await f.run('submitBrew()');
  assert.equal(payload.brew.source_brew_id, 42);
  assert.equal(payload.brew.dripper_id, 8);
  assert.equal(payload.brew.sour, null);
  assert.equal(payload.pours[0].duration_s, null);
  f.context.fetch = loadOptions;
  await f.run('showAdd()');
  assert.equal(f.get('f-dripper').value, '');
  assert.equal(f.run('sourceBrewId'), null);
  assert.equal(f.get('brew-source').hidden, true);
});

test('移除來源不清除配方，載入失敗不允許儲存', async () => {
  const f = frontend();
  f.run('sourceBrewId = 42');
  f.get('f-bean-weight').value = 15;
  f.run('clearBrewSource()');
  assert.equal(f.run('sourceBrewId'), null);
  assert.equal(f.get('f-bean-weight').value, 15);
  f.context.fetch = async () => { throw new Error('offline'); };
  await f.run('loadBeansIntoSelect()');
  await f.run('submitBrew()');
  assert.match(f.get('form-error').textContent, /豆款尚未載入/);
});

test('濾杯統一透過編輯紀錄補記與清除，再煮沿用更新後的值', async () => {
  const f = frontend();
  const load = f.context.fetch;
  const saved = [];
  f.run("currentBrew = { id:42, bean_id:3, H_I:'H' }; renderDetail(currentBrew); loadDetail = async () => {};");
  const html = f.get('detail-content').innerHTML;
  assert.doesNotMatch(html, /補記濾杯|更換濾杯|detail-dripper-form/);
  assert.match(html, /編輯紀錄/);
  f.context.fetch = async (url, options) => {
    if (options?.method !== 'PUT') return load(url, options);
    assert.equal(url, '/api/brews/42');
    const id = JSON.parse(options.body).brew.dripper_id;
    saved.push(id);
    f.run(`currentBrew.dripper_id = ${id}`);
    return {ok:true,json:async()=>({id:42})};
  };
  for (const id of ['8','']) {
    await f.run('editBrew()');
    f.get('f-dripper').value = id;
    await f.run('submitBrew()');
    await f.run('brewAgain()');
    assert.equal(f.get('f-dripper').value, id);
  }
  assert.deepEqual(saved,[8,null]);
});

test('配方與器具三欄順序固定，研磨設定醒目且進階資料收合', () => {
  const f = frontend();
  const render = (grind, grinding) => {
    f.context.record = {id:1,grind,grinding,bean_weight:15,water_vol:150,ice_vol:90,dripper_name:'V60'};
    f.run('renderDetail(record)');
    return f.get('detail-content').innerHTML;
  };
  const html = render('24',{source:'self',grinder:{name:'C40',unit:'格',burr:'原廠'},note:'<script>'});
  assert.deepEqual([...html.matchAll(/class="param-label">([^<]+)/g)].map(m=>m[1]),
    ['處理法','烘焙度','豆量','總注水量','粉水比','水溫','冰塊量','總粉水比','研磨設定','研磨來源','濾杯']);
  assert.match(html,/param-numeric">24<span class="param-unit"> 格/);
  assert.match(html,/C40[\s\S]*V60[\s\S]*<details class="grind-summary"><summary>研磨詳細/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(render('手沖用',{source:'shop',shop:'A店'}),/手沖用[\s\S]*商家代磨 · A店/);
  assert.match(render(null,{source:'other',degree:'中細'}),/param-numeric">中細/);
  assert.match(render(0,null),/param-numeric">0</);
  assert.doesNotMatch(render(null,null),/研磨詳細/);
});

test('從詳情列出同豆款的全部沖煮與筆數，清除後回到全部豆款', async () => {
  const f = frontend();
  const brews = [
    { id: 42, beans_display: '豆款 "A"', H_I: 'I', starred: 1, dripper_name: 'Hario Switch' },
    { id: 43, beans_display: '豆款 "A"', H_I: 'H', starred: 0, dripper_name: 'Hario Switch' },
    { id: 44, beans_display: '豆款 B', H_I: 'I', starred: 0 },
  ];
  f.context.fetch = async url => ({
    ok: true,
    json: async () => url.endsWith('/brews') ? brews : [{ roast_level: '淺焙' }],
  });
  await f.run('loadList()');
  f.run(`currentBrew = ${JSON.stringify(brews[0])}; renderDetail(currentBrew);`);
  assert.match(f.get('detail-content').innerHTML, />查看全部紀錄 \(2\)<\/button>/);
  f.get('filter-hi').value = 'I';
  f.get('filter-roast').value = '淺焙';
  f.get('filter-notes').value = '不符的備註';
  f.get('filter-starred-btn').classList.add('on');
  await f.run('showBeanBrews()');
  assert.ok(f.get('view-list').classList.contains('active'));
  assert.equal(f.get('filter-bean').value, '豆款 "A"');
  assert.match(f.get('filter-bean').innerHTML, /value="豆款 &quot;A&quot;"/);
  assert.equal(f.get('clear-bean-filter').hidden, false);
  const list = f.get('list-content');
  assert.match(list.innerHTML, /loadDetail\(42\)/);
  assert.match(list.innerHTML, /loadDetail\(43\)/);
  assert.doesNotMatch(list.innerHTML, /loadDetail\(44\)|Hario Switch/);

  f.run('clearBeanFilter()');
  assert.equal(f.get('filter-bean').value, '');
  assert.equal(f.get('clear-bean-filter').hidden, true);
  assert.match(list.innerHTML, /loadDetail\(42\)/);
  assert.match(list.innerHTML, /loadDetail\(44\)/);

  f.get('filter-bean').value = '豆款 "A"';
  f.get('filter-hi').value = 'I';
  f.run('applyFilters(); clearBeanFilter()');
  assert.equal(f.get('filter-hi').value, 'I');
  assert.doesNotMatch(list.innerHTML, /loadDetail\(43\)/);

  f.run(`currentBrew = ${JSON.stringify(brews[2])}; renderDetail(currentBrew);`);
  assert.match(f.get('detail-content').innerHTML, />查看全部紀錄 \(1\)<\/button>/);
  await f.run('showBeanBrews()');
  assert.equal(f.get('filter-bean').value, '豆款 B');
  assert.match(list.innerHTML, /loadDetail\(44\)/);
  assert.doesNotMatch(list.innerHTML, /loadDetail\((42|43)\)/);
});

test('點擊咖啡日誌會回到無篩選、日期由新到舊的首頁', async () => {
  const f = frontend();
  f.context.fetch = async url => ({
    ok: true,
    json: async () => url.endsWith('/brews') ? [
      { id: 42, beans_display: '豆款 A', H_I: 'I', starred: 1, brewed_at: '2026-11-16' },
      { id: 43, beans_display: '豆款 B', H_I: 'H', starred: 0, brewed_at: '2026-11-17' },
    ] : [{ roast_level: '淺焙' }],
  });
  const filters = { 'filter-bean': '豆款 A', 'filter-hi': 'I', 'filter-roast': '淺焙', 'filter-notes': '花香' };
  for (const [id, value] of Object.entries(filters)) f.get(id).value = value;
  f.get('filter-starred-btn').classList.add('on');
  f.run("setSort('date-asc'); showDetail()");
  assert.equal(f.get('clear-bean-filter').hidden, false);

  await f.run('showHome()');
  assert.ok(f.get('view-list').classList.contains('active'));
  for (const id of Object.keys(filters)) assert.equal(f.get(id).value, '');
  assert.ok(!f.get('filter-starred-btn').classList.contains('on'));
  assert.equal(f.get('clear-bean-filter').hidden, true);
  assert.equal(f.run('currentSort'), 'date-desc');
  assert.match(f.get('list-content').innerHTML, /aria-sort="descending"/);
  assert.match(f.get('list-content').innerHTML, /loadDetail\(43\)[\s\S]*loadDetail\(42\)/);
});

function api(sourceExists = true, { existing, failPour = false, descendants = [], failSync = false, tidb = false } = {}) {
  const routes = {}, queries = [], errors = [];
  let committed = false, rolledBack = false;
  const conn = { beginTransaction: async()=>{}, rollback: async()=>{rolledBack=true;}, release(){},
    commit: async()=>{committed=true;}, query: async(sql,params)=>{
      queries.push({sql,params});
    if (sql.startsWith('SELECT next_brew_number')) return [[{next_brew_number:1}]];
      if (tidb && /\bFOR SHARE\b|\bLOCK IN SHARE MODE\b/.test(sql)) {
        throw Object.assign(new Error('TiDB does not support shared locking reads'), {code:'ER_NOT_SUPPORTED_YET'});
      }
      if (sql.startsWith('SELECT * FROM brews')) return [[existing].filter(Boolean)];
      if (sql.includes('WHERE source_brew_id IN')) {
        return [descendants.filter(row => params[0].includes(row.source_brew_id)).map(row => ({id:row.id}))];
      }
      if (failSync && sql.includes('WHERE id IN')) throw new Error('sync failed');
      if (failPour && sql.includes('INSERT INTO pours')) throw Object.assign(new Error('SQL with private notes and credentials'), {code:'ER_DATA_TOO_LONG'});
      if (sql.startsWith('SELECT id FROM brews')) return [sourceExists ? [{id:42}] : []];
      if (sql.startsWith('SELECT id FROM drippers')) return [[{id:8}]];
      if (sql.includes('FROM myBeans')) return [[{beans_name:'Test bean',process:'Washed',roast_level:'Light'}]];
      return [{insertId:100}];
    }};
  const app = { use(){}, disable(){}, set(){}, listen(){}, get(p,h){routes['GET '+p]=h;}, post(p,h){routes['POST '+p]=h;}, patch(p,h){routes['PATCH '+p]=h;}, put(p,h){routes['PUT '+p]=h;}, delete(){} };
  const express = Object.assign(()=>app, {json(){}, static(){}});
  const context = vm.createContext({module:{exports:{}}, require: name => ({express, path, './auth':{installAuth(){}}, 'mysql2/promise':{createPool:()=>({getConnection:async()=>conn,query:async(sql,params)=>{queries.push({sql,params});return [[{id:42,source_brew_id:9}]];}})}, cors:()=>{}, 'bonjour-service':{}})[name] ?? require(path.join(__dirname, '../backend', name)), process:{env:{}}, __dirname:path.join(__dirname,'../backend'), console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../backend/app.js'),'utf8'), context);
  context.module.exports.createApp({logger: line => errors.push(line)});
  for (const key of Object.keys(routes)) { const handler = routes[key]; routes[key] = (req,res) => handler({...req,user:{id:1,role:'user'}},res); }
  return {queries, routes, errors, committed:()=>committed, rolledBack:()=>rolledBack, res:()=>({code:200,status(n){this.code=n;return this;},json(data){this.data=data;return this;}})};
}

test('TiDB 不支援共享鎖時，仍可新增、沿用及編輯有豆款與濾杯的紀錄', async () => {
  for (const mode of ['new','again','edit']) {
    const a = api(true, {tidb:true,existing:{id:42,bean_id:3}}), res = a.res();
    await a.routes[mode === 'edit' ? 'PUT /api/brews/:id' : 'POST /api/brews']({
      params:{id:'42'},body:{brew:{H_I:'H',bean_id:3,dripper_id:8,source_brew_id:mode === 'again' ? 42 : null},
        pours:[{pour_order:0,volume_ml:40}]},
    },res);
    assert.equal(res.code,200,`${mode}: ${JSON.stringify(res.data)}`);
    assert.ok(a.committed());
    assert.equal(a.errors.length,0);
    for (const query of a.queries.filter(q => /^SELECT/.test(q.sql) && /FROM (?:myBeans|drippers)/.test(q.sql))) {
      assert.match(query.sql,/owner_id = \?/);
      assert.equal(query.params.at(-1),1);
    }
  }
});

test('儲存失敗回滾，僅在伺服器記錄錯誤代碼，不洩漏 SQL 或資料', async () => {
  const a = api(true, {failPour:true}), res = a.res();
  await a.routes['POST /api/brews']({body:{brew:{H_I:'H'},pours:[{pour_order:0,volume_ml:40}]}},res);
  assert.equal(res.code,500);
  assert.ok(a.rolledBack()); assert.ok(!a.committed());
  assert.deepEqual(a.errors,['[brewfolio] save_brew failed: ER_DATA_TOO_LONG']);
  assert.equal(res.data.error,'資料操作失敗，請稍後重試');
});

test('編輯豆款保留配方與感受，更新原 ID 並保留來源、日期及星標', async () => {
  const f = frontend();
  f.run(`currentBrew = { id:42, bean_id:3, source_brew_id:9, H_I:'H', grind:0,
    ice_vol:null, aroma:4, notes:'原心得', pours:[{pour_order:0,volume_ml:0,duration_s:0,wait_s:0},
    {pour_order:4,volume_ml:null,duration_s:null,wait_s:null}] }`);
  await f.run('editBrew()');
  assert.equal(f.get('f-beans').value, '3');
  assert.equal(f.get('f-grind').value, 0);
  assert.equal(f.get('f-ice-vol').value, '');
  assert.equal(f.get('f-notes').value, '原心得');
  assert.equal(f.run('scoreValues.aroma'), 4);
  f.get('f-beans').value = '7';
  const a = api(true, { existing: { id:42, bean_id:3, source_brew_id:9 } });
  let payload;
  f.context.fetch = async (url, options) => {
    assert.equal(url, '/api/brews/42');
    assert.equal(options.method, 'PUT');
    payload = JSON.parse(options.body);
    const res = a.res();
    await a.routes['PUT /api/brews/:id']({params:{id:'42'},body:payload},res);
    return {ok:res.code===200,json:async()=>res.data};
  };
  f.run('loadList = async () => {}; loadDetail = async () => {};');
  await f.run('submitBrew()');
  assert.ok(a.committed());
  const update = a.queries.find(query => query.sql.includes('UPDATE brews SET'));
  assert.equal(update.params[0], 7);
  assert.equal(update.params.at(-2), '42');
  assert.doesNotMatch(update.sql, /source_brew_id|brewed_at|starred/);
  assert.equal(payload.brew.aroma, 4);
  assert.equal(payload.brew.notes, '原心得');
  assert.equal(payload.brew.ice_vol, null);
  assert.equal(payload.pours[0].volume_ml, 0);
  assert.equal(payload.pours[1].pour_order, 4);
  assert.equal(payload.pours[1].volume_ml, null);
  assert.ok(!a.queries.some(query => query.sql.includes('INSERT INTO brews')));
});

test('重新讀取修正後的詳情，再煮一杯沿用新豆款與原紀錄 ID', async () => {
  const f = frontend();
  const saved = {id:42,bean_id:7,H_I:'H',bean_weight:18,notes:'心得',aroma:4,pours:[]};
  f.context.fetch = async url => ({
    ok:true, json:async()=>url.endsWith('/brews/42') ? saved
      : url.endsWith('/drippers') ? [] : [{id:7,beans_name:'正確豆款'}],
  });
  await f.run('loadDetail(42);');
  await f.run('brewAgain()');
  assert.equal(f.get('f-beans').value, '7');
  assert.equal(f.run('sourceBrewId'), 42);
  assert.equal(f.run('editingBrewId'), null);
  assert.equal(f.get('f-notes').value, '');
  assert.equal(f.run('scoreValues.aroma'), 0);
});

test('編輯不存在紀錄回傳 404，注水更新失敗則回滾整筆修改', async () => {
  for (const failPour of [false, true]) {
    const a = api(true, {existing: failPour ? {id:42,bean_id:3} : undefined, failPour});
    const res = a.res();
    await a.routes['PUT /api/brews/:id']({
      params:{id:'42'}, body:{brew:{H_I:'H',bean_id:3},pours:[{pour_order:0,volume_ml:40}]},
    },res);
    assert.equal(res.code, failPour ? 500 : 404);
    assert.ok(a.rolledBack());
    assert.ok(!a.committed());
  }
});

test('修正來源會同步所有後續沿用的豆款、快照及濾杯，僅更新來源本身的配方', async () => {
  const descendants = [
    {id:39,source_brew_id:38}, {id:40,source_brew_id:38},
    {id:41,source_brew_id:39}, {id:99,source_brew_id:98},
  ];
  const a = api(true, {existing:{id:38,bean_id:7,dripper_id:8},descendants});
  const res = a.res();
  // Re-saving an already corrected source also repairs descendants from earlier edits.
  await a.routes['PUT /api/brews/:id']({
    params:{id:'38'},body:{brew:{H_I:'I',bean_id:7,dripper_id:8,grind:2,aroma:4,notes:'本杯心得'},pours:[]},
  },res);
  assert.equal(res.code, 200);
  assert.equal(res.data.synced_count, 3);
  assert.ok(a.committed());
  const updates = a.queries.filter(query => query.sql.includes('WHERE id IN'));
  assert.deepEqual(updates.flatMap(query => Array.from(query.params.at(-2))), [39,40,41]);
  for (const query of updates) {
    assert.deepEqual(Array.from(query.params).slice(0,-2), [7,'Test bean','Washed','Light',8]);
    assert.doesNotMatch(query.sql, /grind|aroma|notes|starred|source_brew_id|brewed_at/);
  }
  const pours = a.queries.find(query => query.sql.startsWith('DELETE FROM pours'));
  assert.equal(pours.params[0], 38);

  const failed = api(true, {existing:{id:38,bean_id:3},descendants,failSync:true});
  const error = failed.res();
  await failed.routes['PUT /api/brews/:id']({
    params:{id:'38'},body:{brew:{H_I:'H',bean_id:7,dripper_id:8},pours:[]},
  },error);
  assert.equal(error.code, 500);
  assert.ok(failed.rolledBack());
  assert.ok(!failed.committed());
});

test('詳情更換濾杯也向後同步，同步失敗會回滾整個修改', async () => {
  const descendants = [{id:39,source_brew_id:38},{id:40,source_brew_id:39}];
  for (const failSync of [false,true]) {
    const a = api(true, {descendants,failSync});
    const res = a.res();
    await a.routes['PATCH /api/brews/:id/dripper']({
      params:{id:'38'},body:{dripper_id:8},
    },res);
    assert.equal(res.code, failSync ? 500 : 200);
    assert.equal(a.committed(), !failSync);
    assert.equal(a.rolledBack(), failSync);
    if (!failSync) {
      assert.equal(res.data.synced_count, 2);
      for (const query of a.queries.filter(query => query.sql.includes('WHERE id IN'))) {
        assert.equal(query.params[0], 8);
        assert.doesNotMatch(query.sql, /bean_id|grind|aroma|notes/);
      }
    }
  }
});

test('新增 API 接受 nullable 來源、拒絕無效或不存在的來源', async () => {
  for (const source of [null, 42, '42', -1, 0, 2147483648]) {
    const a=api(), res=a.res();
    await a.routes['POST /api/brews']({body:{brew:{source_brew_id:source,H_I:'H'}}},res);
    if (source===null || source===42) {
      assert.equal(res.code,200);
      const insert=a.queries.find(q=>q.sql.includes('INSERT INTO brews'));
      assert.equal(insert.params.at(-2),source);
      assert.equal((insert.sql.match(/\?/g)||[]).length,insert.params.length);
      assert.equal(a.committed(),true);
    } else { assert.equal(res.code,400); assert.equal(a.queries.length,0); }
  }
  const a=api(false),res=a.res();
  await a.routes['POST /api/brews']({body:{brew:{source_brew_id:42,H_I:'H'}}},res);
  assert.equal(res.code,400);
  assert.equal(a.committed(),false);
  assert.ok(!a.queries.some(q=>q.sql.includes('INSERT')));
});

test('詳情 API 回傳 source_brew_id',async()=>{
  const a=api(),res=a.res();
  await a.routes['GET /api/brews/:id']({params:{id:'42'}},res);
  assert.equal(res.data.source_brew_id,9);
  assert.match(a.queries[0].sql,/b\.source_brew_id/);
});

test('再煮一杯後修改參數：API 寫入修改後的新紀錄與注水資料，不修改原紀錄', async () => {
  const f = frontend();
  const original = {
    id: 42, bean_id: 3, dripper_id: 8, bean_weight: 15, grind: 2, H_I: 'I',
    water_vol: 200, water_temp: 90, ice_vol: 45,
    sour: 5, notes: '原始心得',
    pours: [{pour_order:0,volume_ml:40,duration_s:10,wait_s:30},
      {pour_order:1,volume_ml:160,duration_s:40,wait_s:20}],
  };
  f.run(`currentBrew = ${JSON.stringify(original)}`);
  await f.run('brewAgain()');

  assert.equal(f.get('f-hi-iced').checked, true);
  f.run("setBrewTemperature('H')");
  assert.equal(f.get('f-hi-hot').checked, true);
  assert.equal(f.get('f-hi-iced').checked, false);
  assert.equal(f.get('f-ice-vol').value, '0');
  // 模擬使用者修改表單，而非直接替換提交 payload。
  const edits = {
    'f-beans':'7', 'f-dripper':'9', 'f-bean-weight':'18', 'f-grind':'2.5',
    'f-water-vol':'250', 'f-water-temp':'94', 'f-ice-vol':'0',
    'f-notes':'調整後比較甜',
    'pour-0-vol':'50', 'pour-0-dur':'12', 'pour-0-wait':'25',
    'pour-1-vol':'200', 'pour-1-dur':'45', 'pour-1-wait':'15',
  };
  for (const [id,value] of Object.entries(edits)) f.get(id).value = value;
  f.run("setScore('sour', 2); setScore('sweet', 4);");

  const a = api();
  let savedResponse;
  f.context.fetch = async (url, options) => {
    assert.equal(url, '/api/brews');
    assert.equal(options.method, 'POST');
    const res = a.res();
    await a.routes['POST /api/brews']({body:JSON.parse(options.body)},res);
    savedResponse = res;
    return {ok:res.code===200,json:async()=>res.data};
  };
  f.run('showList = () => {};');
  await f.run('submitBrew()');

  assert.equal(savedResponse.code,200);
  assert.equal(savedResponse.data.id,100);
  assert.notEqual(savedResponse.data.id,original.id);
  const insert = a.queries.find(q=>q.sql.includes('INSERT INTO brews'));
  const columns = insert.sql.match(/INSERT INTO brews\s*\(([^)]+)\)/)[1].split(',').map(s=>s.trim());
  const stored = Object.fromEntries(columns.map((column,i)=>[column,insert.params[i]]));
  for (const [key,value] of Object.entries({bean_id:7,dripper_id:9,bean_weight:18,grind:'2.5',H_I:'H',water_vol:250,
    water_temp:94,ice_vol:0,notes:'調整後比較甜',sour:2,sweet:4,source_brew_id:42})) {
    assert.equal(stored[key],value,`新紀錄應保存修改後的 ${key}`);
  }
  const pourInserts = a.queries.filter(q=>q.sql.includes('INSERT INTO pours'));
  assert.deepEqual(pourInserts.map(q=>Array.from(q.params)),[
    [100,0,50,12,25], [100,1,200,45,15],
  ]);
  assert.equal(a.committed(),true);
  // 新增流程只查詢來源並 INSERT，新參數不會 UPDATE／DELETE 原沖煮或注水資料。
  assert.ok(a.queries.every(q=>/^\s*(SELECT|INSERT)\b/i.test(q.sql) || q.sql === 'UPDATE users SET next_brew_number = next_brew_number + 1 WHERE id = ?'));
  assert.deepEqual(JSON.parse(f.run('JSON.stringify(currentBrew)')),original);
});


test('豆款介面標示用完狀態，保留補記選項，狀態切換送出 boolean', async () => {
  const f = frontend();
  const beans = [{ id: 3, beans_name: '花香豆', is_finished: 1 }, { id: 7, beans_name: '新豆', is_finished: 0 }];
  f.context.fetch = async () => ({ ok: true, json: async () => beans });
  await f.run('loadBeansList()');
  assert.match(f.get('beans-list').innerHTML, /花香豆（已用完）/);
  assert.match(f.get('beans-list').innerHTML, /標示仍有豆子/);
  assert.match(f.get('beans-list').innerHTML, /標示已用完/);
  const dialogs = f.get('beans-list').innerHTML.match(/<dialog[^>]*>[\s\S]*?<\/dialog>/g);
  assert.equal(dialogs.length, 2);
  for (const dialog of dialogs) {
    assert.match(dialog, /class="bean-dialog-heading">\s*<h2[^>]*>豆款詳情<\/h2>\s*<button[^>]*>標示/);
    const footer = dialog.split('class="bean-dialog-footer setup-block">')[1];
    assert.deepEqual([...footer.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]), ['刪除','取消','儲存']);
  }
  await f.run('loadBeansIntoSelect(3)');
  assert.match(f.get('f-beans').innerHTML, /花香豆（已用完）/);
  assert.equal(f.get('f-beans').value, '3');
  const requests = [];
  f.context.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => options ? {} : beans };
  };
  await f.run('toggleBeanFinished(3, false)');
  assert.equal(requests[0].url, '/api/beans/3/finished');
  assert.equal(requests[0].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[0].options.body), { is_finished: false });
});


test('豆款與錯誤訊息中的 HTML 不能進入可執行標記或事件屬性', async () => {
  const f = frontend();
  const payload = `"><img src=x onerror=alert(1)><script>alert(2)</script>'`;
  f.run(`currentBrew = {id:42,H_I:'H',beans_display:${JSON.stringify(payload)},process:${JSON.stringify(payload)},roast_level:${JSON.stringify(payload)}}; renderDetail(currentBrew);`);
  const html = f.get('detail-content').innerHTML;
  assert.ok(!html.includes('<img')); assert.ok(!html.includes('<script'));
  assert.match(html,/&lt;img/); assert.match(html,/openDeleteModal\(currentBrew.id/);
  f.context.fetch = async () => { throw new Error(payload); };
  await f.run('loadList()');
  assert.ok(!f.get('list-error').innerHTML.includes('<img'));
  assert.match(f.get('list-error').innerHTML,/&lt;img/);
});

test('備註中的引號、HTML 與 javascript URL 維持文字，HTTP 連結用 DOM 安全建立', () => {
  const f = frontend();
  const notes = 'https://example.com/" onclick="alert(1) <img src=x onerror=alert(2)> javascript:alert(3)';
  f.run(`renderNotes(document.getElementById('note-test'), ${JSON.stringify(notes)})`);
  const nodes = f.get('note-test').children;
  assert.equal(nodes.map(node=>node.textContent).join(''),notes);
  const links=nodes.filter(node=>node.tagName==='a');
  assert.equal(links.length,1); assert.equal(links[0].href,'https://example.com/');
  assert.equal(links[0].rel,'noopener noreferrer');
  assert.ok(nodes.every(node=>['a','#text'].includes(node.tagName)));
  assert.equal(links[0].onclick,undefined);
});


test('詳情由既有粉水量計算比例，含冰僅在冰量大於零時顯示', () => {
  const f = frontend();
  const render = values => {
    f.context.ratioBrew = { id: 42, bean_weight: 25, water_vol: 425, ice_vol: 0, ...values };
    f.run('renderDetail(ratioBrew)');
    return f.get('detail-content').innerHTML;
  };
  let html = render({});
  assert.match(html, /粉水比/);
  assert.match(html, />1:17<\/span>/);
  assert.doesNotMatch(html, /總粉水比/);
  html = render({ bean_weight: '15', water_vol: '200', ice_vol: '100' });
  assert.match(html, />1:13\.3<\/span>/);
  assert.match(html, /總粉水比<\/span><span class="param-value brew-ratio">1:20<\/span>/);
  for (const ice_vol of [null, undefined, '', -1, 'invalid']) {
    assert.doesNotMatch(render({ ice_vol }), /總粉水比/);
  }
  for (const invalid of [null, undefined, '', ' ', 0, -1, 'invalid', Infinity]) {
    for (const key of ['bean_weight', 'water_vol']) {
      f.context.ratioBrew = { bean_weight: 25, water_vol: 425, ice_vol: 100, [key]: invalid };
      const ratios = f.run('brewRatios(ratioBrew)');
      assert.equal(ratios.water, null);
      assert.equal(ratios.total, null);
      assert.match(render(f.context.ratioBrew), /粉水比<\/span><span class="param-value brew-ratio"><span[^>]*>—/);
    }
  }
});


test('詳情處理法與烘焙度的 HTML 維持跳脫文字，缺值顯示破折號', () => {
  const f = frontend();
  f.context.unsafeBean = { id: 42, process: '<img src=x onerror="alert(1)">', roast_level: '<svg onload="alert(2)">' };
  f.run('renderDetail(unsafeBean)');
  const html = f.get('detail-content').innerHTML;
  assert.doesNotMatch(html, /<img|<svg/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;svg/);
  f.run('renderDetail({ id: 42, process: null, roast_level: null })');
  assert.match(f.get('detail-content').innerHTML, /處理法<\/span><span class="param-value"><span[^>]*>—/);
  assert.match(f.get('detail-content').innerHTML, /烘焙度<\/span><span class="param-value"><span[^>]*>—/);
});


test('詳情標題將最後詞與收藏按鈕放在一起，長詞可換行且保留 HTML 跳脫', () => {
  const f = frontend();
  f.context.headerBrew = { id: 42, beans_display: '哥斯大黎加 音樂家系列 莫札特 葡萄乾式蜜處理 淺焙', starred: true };
  f.run('renderDetail(headerBrew)');
  let html = f.get('detail-content').innerHTML;
  assert.match(html, /<span class="detail-title-tail">淺焙<button class="detail-star-btn filled"/);
  assert.match(html, /onclick="toggleStarred\(42, this\)"/);
  f.context.headerBrew.beans_display = 'abcdefghijklmnop';
  f.run('renderDetail(headerBrew)');
  html = f.get('detail-content').innerHTML;
  assert.match(html, /abcdefghijklmno<span class="detail-title-tail">p<button/);
  f.context.headerBrew.beans_display = '<img src=x onerror="alert(1)">';
  f.run('renderDetail(headerBrew)');
  assert.doesNotMatch(f.get('detail-content').innerHTML, /<img/);
});


test('溫度分段按鈕單次切換篩選，全部包含未記錄溫度並與重設同步', () => {
  const f = frontend();
  f.run("allBrews = [{id:1,H_I:'H'},{id:2,h_i:'I'},{id:3,H_I:null}]");
  f.run("setTemperatureFilter('H')");
  assert.equal(f.get('filter-hi').value, 'H');
  assert.equal(f.get('filter-hi-hot').checked, true);
  assert.equal(f.get('filter-hi-iced').checked, false);
  assert.equal(f.get('list-count').textContent, '1 / 3 筆');
  f.run("setTemperatureFilter('I')");
  assert.equal(f.get('filter-hi-iced').checked, true);
  assert.equal(f.get('filter-hi-hot').checked, false);
  assert.equal(f.get('list-count').textContent, '1 / 3 筆');
  f.run("setTemperatureFilter('')");
  assert.equal(f.get('filter-hi-all').checked, true);
  assert.equal(f.get('list-count').textContent, '共 3 筆');
  f.run("setTemperatureFilter('H'); resetListFilters()");
  assert.equal(f.get('filter-hi').value, '');
  assert.equal(f.get('filter-hi-all').checked, true);
  assert.equal(f.get('filter-hi-hot').checked, false);
  f.run("setTemperatureFilter('invalid')");
  assert.equal(f.get('filter-hi').value, '');
});


test('表頭切換日期與豆名升降冪，保留篩選並顯示排序狀態', () => {
  const f = frontend();
  f.run("allBrews = [{id:1,beans_display:'Alpha',H_I:'H',brewed_at:'2026-12-01'},{id:2,beans_display:'Beta',H_I:'H',brewed_at:'2026-12-02'},{id:3,beans_display:'Gamma',H_I:'I',brewed_at:'2026-12-03'}]; setTemperatureFilter('H')");
  const order = () => [...f.get('list-content').innerHTML.matchAll(/loadDetail\((\d+)\)/g)].map(m => Number(m[1]));
  assert.deepEqual(order(), [2,1]);
  f.run("toggleTableSort('date')"); assert.deepEqual(order(), [1,2]);
  assert.match(f.get('list-content').innerHTML, /aria-sort="ascending"/);
  f.run("toggleTableSort('date')"); assert.deepEqual(order(), [2,1]);
  f.run("toggleTableSort('bean')"); assert.deepEqual(order(), [1,2]);
  f.run("toggleTableSort('bean')"); assert.deepEqual(order(), [2,1]);
  assert.equal(f.get('filter-hi').value, 'H');
  assert.equal(f.get('list-count').textContent, '2 / 3 筆');
});


test('排序呈現保留單一啟用欄位、雙向提示、方向語意與無障礙說明', () => {
  const f = frontend();
  f.run("allBrews = [{id:1,beans_display:'測試豆',brewed_at:'2026-12-01'}]; applyFilters()");
  const check = title => {
    const html = f.get('list-content').innerHTML;
    assert.equal((html.match(/class="is-sorted"/g) || []).length, 1);
    assert.equal((html.match(/sort-arrow--inactive/g) || []).length, 1);
    assert.match(html, /<th role="columnheader">編號<\/th>/);
    assert.ok(html.includes(title));
    assert.match(html, /⇅/);
  };
  check('依沖泡日期排序：新到舊（點擊切換為舊到新）');
  f.run("toggleTableSort('bean')");
  check('依咖啡豆排序：字典順序（點擊切換為反向字典順序）');
  assert.equal(f.run('currentSort'), 'bean-az');
  f.run("toggleTableSort('bean')");
  check('依咖啡豆排序：反向字典順序（點擊切換為字典順序）');
  f.run("toggleTableSort('date')");
  assert.equal(f.run('currentSort'), 'date-desc');
  check('依沖泡日期排序：新到舊（點擊切換為舊到新）');
});


test('標註按鈕同步 aria-pressed、篩選與重設，列表星號位於 ID 左側', () => {
  const f = frontend();
  f.run("allBrews = [{id:90046,display_number:1,starred:1,beans_display:'已標註'},{id:44,display_number:2,starred:0,beans_display:'未標註'}]; applyFilters()");
  assert.equal(f.get('filter-starred-btn').getAttribute('aria-pressed'), 'false');
  let html = f.get('list-content').innerHTML;
  assert.match(html, /<table class="brew-table" role="table">/);
  assert.match(html, /<td class="td-star" role="cell"><span class="star-icon filled" title="已標註">★<\/span><\/td>\s*<td class="td-id" role="cell"><span class="brew-id">#1/);
  assert.match(html, /<td class="td-star" role="cell"><span class="star-icon"><\/span><\/td>\s*<td class="td-id" role="cell"><span class="brew-id">#2/);
  f.run('toggleStarFilter()');
  assert.equal(f.get('filter-starred-btn').getAttribute('aria-pressed'), 'true');
  assert.equal(f.get('list-count').textContent, '1 / 2 筆');
  assert.doesNotMatch(f.get('list-content').innerHTML, /loadDetail\(44\)/);
  f.run('toggleStarFilter()');
  assert.equal(f.get('filter-starred-btn').getAttribute('aria-pressed'), 'false');
  assert.equal(f.get('list-count').textContent, '共 2 筆');
  f.run('toggleStarFilter(); resetListFilters()');
  assert.equal(f.get('filter-starred-btn').getAttribute('aria-pressed'), 'false');
});


test('窄版面板可展開收合，條件計數與桌機共用控制項且重設同步', () => {
  const f = frontend();
  f.run('applyFilters()');
  assert.equal(f.get('mobile-filter-count').textContent, '');
  f.run('toggleRecordFilters()');
  assert.equal(f.get('mobile-filter-toggle').getAttribute('aria-expanded'), 'true');
  assert.ok(f.get('record-filter-panel').classList.contains('is-open'));
  f.get('filter-bean').value = '測試豆';
  f.get('filter-roast').value = '淺焙';
  f.run("setTemperatureFilter('I'); toggleStarFilter()");
  assert.equal(f.get('mobile-filter-count').textContent, ' 4');
  f.run('toggleRecordFilters()');
  assert.equal(f.get('mobile-filter-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(f.get('filter-hi').value, 'I');
  f.run('resetListFilters()');
  assert.equal(f.get('mobile-filter-count').textContent, '');
});

test('窄版排序與表頭共用狀態，排序與外露的搜尋不計入隱藏篩選條件', () => {
  const f = frontend();
  f.get('filter-notes').value = '花香';
  f.run("setSort('bean-za')");
  assert.equal(f.get('mobile-sort').value, 'bean-za');
  assert.equal(f.get('mobile-filter-count').textContent, '');
  f.run("toggleTableSort('date')");
  assert.equal(f.get('mobile-sort').value, 'date-desc');
  f.run("setSort('date-asc')");
  assert.equal(f.run('currentSort'), 'date-asc');
  f.run("setTemperatureFilter('H')");
  assert.equal(f.get('mobile-sort').value, 'date-asc');
  assert.equal(f.get('mobile-filter-count').textContent, ' 1');
});


test('畫面與沿用提示顯示個人編號，內部載入與來源關聯仍使用 primary key', async () => {
  const f = frontend();
  f.run("allBrews = [{id:90046,display_number:3,beans_display:'測試豆'}]; applyFilters()");
  let html = f.get('list-content').innerHTML;
  assert.match(html, /loadDetail\(90046\)/);
  assert.match(html, /class="brew-id">#3/);
  assert.doesNotMatch(html, /class="brew-id">#90046/);
  f.run("currentBrew = {id:90046,display_number:3,source_brew_id:44,source_display_number:2,bean_id:3,H_I:'H'}; renderDetail(currentBrew)");
  html = f.get('detail-content').innerHTML;
  assert.match(html, /紀錄 #3/);
  assert.match(html, /loadDetail\(44\)/);
  assert.match(html, /沿用紀錄 #2/);
  await f.run('brewAgain()');
  assert.equal(f.run('sourceBrewId'),90046);
  assert.match(f.get('brew-source-label').textContent, /沿用紀錄 #3/);
  f.run('currentBrew.display_number = null');
  assert.equal(f.run('brewDisplayNumber(currentBrew)'), '—');
});

test('同豆多組代磨、原豆與其他切換，不混入前一組設定', async () => {
  const f=frontend();
  const profiles=[{source:'shop',label:'第一包',shop:'A',setting:'手沖用'},{source:'shop',shop:'B',setting:'2.1.0'},{source:'self'}];
  f.context.fetch=async url=>({ok:true,json:async()=>url.endsWith('/beans')?[{id:3,details:{profiles}}]:
    url.endsWith('/grinders')?{revision:2,items:[{id:'a',name:'家裡',direction:'unknown'}]}:[]});
  await f.run('showAdd()');
  f.get('f-beans').value='3';
  f.run('selectBeanProfile()');
  assert.equal(f.run('readGrinding().shop'),'A');
  assert.equal(f.run('readGrinding().label'),'第一包');
  assert.equal(f.get('f-grind').value,'手沖用');
  f.run('applyProfile(1)');
  assert.equal(f.run('readGrinding().shop'),'B');
  assert.equal(f.get('f-grind').value,'2.1.0');
  f.run('applyProfile(2)');
  assert.equal(f.run('readGrinding().grinder.name'),'家裡');
  assert.equal(f.get('f-grind').value,'');
  f.run("changeSource('other')");
  f.get('f-degree').value='中細';
  f.get('f-grind-note').value='朋友送的';
  assert.deepEqual(JSON.parse(f.run('JSON.stringify(readGrinding())')),{source:'other',degree:'中細',note:'朋友送的'});
});

test('再煮沿用歷史研磨快照，來源缺漏不回填原杯，舊刻度 0 不推定器材', async()=>{
  const f=frontend();
  f.run("currentBrew={id:42,bean_id:3,H_I:'H',grind:'0',grinding:{source:'self',grinder:{id:'old',name:'舊機'}}}");
  await f.run('brewAgain()');
  assert.equal(f.run('readGrinding().grinder.id'),'old');
  f.run("changeSource('shop')");
  assert.equal(f.run('currentBrew.grinding.source'),'self');
  f.run('delete currentBrew.grinding');
  await f.run('brewAgain()');
  assert.equal(f.run('readGrinding()'),null);
  assert.equal(f.get('f-grind').value,'0');
  f.run('delete currentBrew.grind');
  await f.run('brewAgain()');
  assert.equal(f.run('readGrinding().source'),'self');
  assert.equal(f.run('currentBrew.grinding'),undefined);
});

test('空清單保留新增入口，無資料、找不到單筆與載入失敗分開處理',async()=>{
  const f=frontend();
  f.context.fetch=async url=>({ok:true,json:async()=>url.endsWith('/grinders')?{revision:0,items:[]}:[]});
  await f.run('loadBeansList()');
  await f.run('loadDrippersList()');
  await f.run('showMachines()');
  await f.run('loadList()');
  for (const [id,label] of [['beans-list','尚無豆款'],['drippers-list','尚無濾杯'],['machine-list','尚無磨豆機'],['list-content','尚無沖煮紀錄']]) {
    assert.ok(f.get(id).innerHTML.includes(label),id);
  }
  assert.equal(f.get('new-machine').disabled,false);
  await f.run('showAdd()');
  assert.match(f.get('f-machine').innerHTML,/尚無磨豆機/);
  assert.match(f.get('f-beans').innerHTML,/尚無豆款/);
  f.context.fetch=async()=>({ok:false,status:404,json:async()=>({})});
  await f.run('loadDetail(1)');
  assert.match(f.get('detail-content').innerHTML,/找不到這筆紀錄/);
  await f.run('loadBeansList()');
  assert.match(f.get('beans-list').innerHTML,/無法載入豆款.*重試/);
  await f.run('showMachines()');
  assert.match(f.get('machine-list').innerHTML,/載入失敗.*重試/);
  assert.equal(f.get('new-machine').disabled,true);
});

test('V008 前保留豆款基本欄位，磨豆機顯示需升級而非空清單',async()=>{
  const f=frontend();
  f.context.fetch=async url=>url.endsWith('/grinders')?
    {ok:false,status:503,json:async()=>({code:'V008_REQUIRED'})}:
    {ok:true,json:async()=>[{id:3,beans_name:'舊豆款',details_available:false}]};
  await f.run('loadBeansList()');
  assert.match(f.get('beans-list').innerHTML,/舊豆款/);
  assert.doesNotMatch(f.get('beans-list').innerHTML,/烘焙日期/);
  await f.run('showMachines()');
  assert.match(f.get('machine-list').innerHTML,/V008/);
});

test('新增與再煮只在開啟時抽備註提示，編輯保留原文', async () => {
  const f = frontend();
  const notes = f.get('f-notes');
  f.run('Math.random = () => 0');
  await f.run('showAdd()');
  assert.equal(notes.placeholder, f.run('NOTE_HINTS[0]'));
  assert.equal(notes.value, '');
  f.run("Math.random = () => 0.999; changeSource('shop')");
  assert.equal(notes.placeholder, f.run('NOTE_HINTS[0]'));
  f.run("currentBrew = {id:42,bean_id:3,H_I:'H',notes:'原心得'}");
  await f.run('brewAgain()');
  assert.equal(notes.placeholder, f.run('NOTE_HINTS.at(-1)'));
  assert.equal(notes.value, '');
  await f.run('editBrew()');
  assert.equal(notes.placeholder, '');
  assert.equal(notes.value, '原心得');
});

test('新增時立即顯示研磨來源，磨豆機先回來只更新清單，不等濾杯或覆蓋刻度', async () => {
  const f = frontend();
  const pending = new Map();
  f.context.fetch = url => new Promise(resolve => pending.set(url, data => resolve({ok:true,json:async()=>data})));
  const opened = f.run('showAdd()');
  assert.equal(pending.size,3);
  assert.equal(f.get('grind-fields').hidden,false);
  assert.equal(f.get('g-self').checked,true);
  assert.equal(f.get('f-machine').disabled,true);
  f.get('f-grind').value='2.1.0';
  f.get('grind-fields').oninput();
  pending.get('/api/grinders')({revision:1,items:[{id:'home',name:'手磨'}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.run('readGrinding().grinder.id'),'home');
  assert.equal(f.get('f-machine').disabled,false);
  pending.get('/api/drippers')([]);
  pending.get('/api/beans')([]);
  await opened;
  assert.equal(f.get('f-grind').value,'2.1.0');
});

test('編輯立即顯示原杯研磨資料，慢回應不可覆蓋使用者切換的來源', async () => {
  const f=frontend();
  const pending = [];
  f.context.fetch = url => new Promise(resolve=>pending.push(()=>resolve({ok:true,json:async()=>
    url.endsWith('/grinders') ? {revision:1,items:[{id:'new',name:'常用'}]} :
    url.endsWith('/beans') ? [{id:3,details:{profiles:[{source:'shop',shop:'預設'}]}}] : []})));
  const opened=f.run("currentBrew={id:42,bean_id:3,H_I:'H',grind:'24',grinding:{source:'self',grinder:{id:'old',name:'原機'}}}; editBrew()");
  assert.equal(f.run('readGrinding().grinder.id'),'old');
  assert.equal(f.get('f-grind').value,'24');
  f.run("changeSource('shop')");
  f.get('f-shop').value='另一家';
  pending.reverse().forEach(resolve=>resolve());
  await opened;
  assert.equal(f.run('readGrinding().source'),'shop');
  assert.equal(f.run('readGrinding().shop'),'另一家');
});
