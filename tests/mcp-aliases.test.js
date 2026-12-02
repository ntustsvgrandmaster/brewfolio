const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../mcp/server');
const { createDemoRepository } = require('../backend/coffee/repository');
const { parseSearch, sqlFilters } = require('../backend/coffee/search');

function fixtures() {
  const beans = [
    {id:1,beans_name:'巴拿馬 藝伎 Geisha',process:'水洗',roast_level:'淺焙'},
    {id:2,beans_name:'Panama Geisha',process:'Washed',roast_level:'Light Roast'},
    {id:3,beans_name:'衣索比亞 藝妓',process:'厭氧日曬',roast_level:'法式'},
    {id:4,beans_name:'Ethiopia Gesha',process:'Natural',roast_level:'French Roast'},
    {id:5,beans_name:'Catuaí',process:'去果皮日曬',roast_level:'中淺焙'},
    {id:6,beans_name:'Catuai',process:'蜜處理',roast_level:'淺中焙'},
  ].map(bean=>({...bean,is_finished:0}));
  const drippers = [
    {id:1,name:'Hario Switch',material:'Resin'}, {id:2,name:'V60 Switch',material:'陶瓷'},
    {id:3,name:'MUGEN x SWITCH',material:'陶瓷'}, {id:4,name:'V60',material:'樹脂'},
    {id:5,name:'ORIGAMI Air',material:'Resin'}, {id:6,name:'ORIGAMI',material:'Ceramic'},
  ];
  const brews = beans.map(bean=>({id:bean.id,bean_id:bean.id,dripper_id:bean.id,H_I:'I',aroma:4,starred:0,
    brewed_at:'2026-12-01 09:00:00',notes:bean.id===1?'冰奶咖，蜂蜜風味':bean.id===2?'冰黑咖啡':'原始紀錄'}));
  brews.push({...brews[0],id:7,H_I:'H',notes:'熱奶咖'});
  return {beans,drippers,brews,pours:[]};
}
async function connect(t, repository = createDemoRepository(fixtures())) {
  const server=createMcpServer(repository),client=new Client({name:'alias-test',version:'1.0.0'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close();});
  await server.connect(b);await client.connect(a);
  return async args=>{
    const response=await client.callTool({name:'search_brews',arguments:args});
    assert.notEqual(response.isError,true,JSON.stringify(response));
    return response.structuredContent;
  };
}
test('MCP bean aliases match both stored spellings, deduplicate and retain pagination/statistics',async t=>{
  const call=await connect(t);
  const result=await call({bean_name:'瑰夏',drink_type:'I',limit:2});
  assert.equal(result.total_matching_brews,4);assert.equal(result.has_more,true);
  assert.deepEqual(result.beans.map(bean=>bean.id),[1,2,3,4]);
  assert.equal(result.beans[0].evidence.brew_count,1);
  assert.equal(result.applied_expansions[0].matched,'variety.geisha');
  assert.equal(result.applied_expansions[0].input,'瑰夏');
  const page=await call({bean_name:'Gesha',drink_type:'I',limit:2,offset:2});
  assert.equal(page.total_matching_brews,4);assert.equal(page.has_more,false);
  assert.deepEqual(new Set([...result.brews,...page.brews].map(brew=>brew.id)),new Set([1,2,3,4]));
  assert.equal((await call({bean_name:'藝妓',alias_mode:'literal'})).total_matching_brews,1);
  const unknown=await call({bean_name:'巴拿馬藝妓'});
  assert.equal(unknown.total_matching_brews,0);
  assert.deepEqual(unknown.unknown_terms,[{field:'bean_name',input:'巴拿馬藝妓',action:'literal_search'}]);
});
test('MCP dripper/material expansion preserves model distinctions and AND conditions',async t=>{
  const call=await connect(t);
  assert.deepEqual((await call({dripper_name:'Switch',drink_type:'I'})).brews.map(b=>b.id),[2,1]);
  assert.deepEqual((await call({dripper_name:'V60'})).brews.map(b=>b.id),[4]);
  assert.deepEqual((await call({dripper_name:'Mugen x Switch'})).brews.map(b=>b.id),[3]);
  assert.deepEqual((await call({dripper_name:'ORIGAMI'})).brews.map(b=>b.id),[6]);
  assert.deepEqual((await call({dripper_name:'Switch',dripper_material:'樹脂',drink_type:'I'})).brews.map(b=>b.id),[1]);
});
test('MCP process/roast filters scope summaries and do not merge related processing or roast labels',async t=>{
  const call=await connect(t);
  assert.deepEqual((await call({process:'日曬'})).brews.map(b=>b.id),[4]);
  assert.deepEqual((await call({process:'去皮日曬'})).brews.map(b=>b.id),[5]);
  assert.deepEqual((await call({roast_level:'French Roast'})).brews.map(b=>b.id),[4,3]);
  assert.deepEqual((await call({roast_level:'中淺焙'})).brews.map(b=>b.id),[5]);
  const filtered=await call({bean_name:'Geisha',process:'Washed',roast_level:'淺焙',drink_type:'I',min_aroma:5});
  assert.equal(filtered.total_matching_brews,0);
  assert.deepEqual(filtered.beans.map(b=>b.id),[1,2]);
  assert.ok(filtered.beans.every(b=>b.evidence.brew_count===1 && b.evidence.matching_count===0));
});
test('query whitespace normalization keeps catalog spellings while stored text stays literal',async t=>{
  const data=fixtures();data.drippers[0].name='Kalita Wave';data.drippers[1].name='Kalita   Wave';
  const call=await connect(t,createDemoRepository(data));
  const result=await call({dripper_name:'  Kalita   Wave  ',drink_type:'I'});
  assert.deepEqual(result.brews.map(b=>b.id),[1]);
  assert.ok(result.applied_expansions[0].terms.includes('Kalita Wave'));
  assert.deepEqual((await call({dripper_name:'Kalita   Wave',alias_mode:'literal'})).brews.map(b=>b.id),[2]);
});
test('MCP returns clarification candidates without searching or misreporting zero matches',async t=>{
  const call=await connect(t,{mode:'demo',search:async()=>{throw new Error('Must not query');}});
  const result=await call({roast_level:'Light Medium Roast'});
  assert.equal(result.query_executed,false);assert.equal(result.search_status,'needs_clarification');
  assert.equal(result.total_matching_brews,null);assert.deepEqual(result.brews,[]);
  assert.deepEqual(result.applied_expansions,[]);
  assert.deepEqual(result.ambiguous_terms[0].candidates.map(e=>e.id),['roast.light_medium','roast.medium_light']);
  assert.equal((await call({bean_name:'Mocha'})).search_status,'needs_clarification');
  const honey=await call({notes_query:'Honey',notes_category:'auto'});
  assert.equal(honey.query_executed,false);
  assert.deepEqual(honey.ambiguous_terms[0].candidates.map(e=>e.id),['process.honey','sensory.honey']);
  assert.equal((await call({notes_query:'冰奶咖',notes_category:'drink_form',drink_type:'H'})).query_executed,false);
});
test('MCP explicit notes aliases preserve iced milk dimensions without pretending to classify drinks',async t=>{
  const call=await connect(t);
  const result=await call({notes_query:'冰奶咖',notes_category:'drink_form'});
  assert.deepEqual(result.brews.map(b=>b.id),[1]);assert.equal(result.effective_filters.drink_type,'I');
  assert.deepEqual(result.applied_expansions.map(e=>e.matched),['drink.iced','drink_form.milk']);
  assert.equal(result.applied_expansions[1].evidence,'literal_notes_only');
  assert.match(result.notes_evidence_caveat,/negations/);
  const literal=await call({notes_query:'Honey'});
  assert.equal(literal.total_matching_brews,0);assert.deepEqual(literal.applied_expansions,[]);
  assert.ok(literal.literal_fields.includes('notes_query'));
  assert.deepEqual((await call({notes_query:'Honey',notes_category:'sensory'})).brews.map(b=>b.id),[1]);
  assert.equal((await call({notes_query:'不喜歡冰奶咖',notes_category:'drink_form'})).total_matching_brews,0);
});
test('alias notes matching handles full-length stored notes before preview truncation',async t=>{
  const data=fixtures();data.brews[0].notes='香'.repeat(5000)+'蜂蜜風味';
  const call=await connect(t,createDemoRepository(data));
  const result=await call({notes_query:'Honey',notes_category:'sensory'});
  assert.deepEqual(result.brews.map(b=>b.id),[1]);
  assert.equal(result.brews[0].notes_truncated,true);
});
test('SQL alias alternatives and protected labels remain bound values with escaped LIKE input',()=>{
  const sql=sqlFilters(parseSearch({bean_name:'藝妓',dripper_name:'Switch',notes_query:"%' OR 1=1 --"}));
  assert.ok(sql.bean.some(value=>value.includes(' OR ')));
  assert.ok(sql.base.some(value=>value.includes('AND NOT (')));
  assert.ok(sql.beanParams.includes('%Geisha%'));assert.ok(sql.beanParams.includes('%Gesha%'));
  assert.ok(sql.matchParams.includes("%=%' OR 1==1 --%"));
  assert.ok(![...sql.bean,...sql.base,...sql.match].join(' ').includes('OR 1=1'));
  assert.throws(()=>parseSearch({notes_category:'sensory'}));
  for(const input of [{drink_form:'milk'},{owner_id:2},{user_id:2}]) assert.throws(()=>parseSearch(input));
});
