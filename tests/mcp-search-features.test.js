const test = require('node:test');
const assert = require('node:assert/strict');
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport} = require('@modelcontextprotocol/sdk/inMemory.js');
const {createMcpServer} = require('../mcp/server');
const {createDemoRepository} = require('../backend/coffee/repository');
const {parseSearch, sqlFilters} = require('../backend/coffee/search');
const {derivedRatios} = require('../backend/coffee/brew-metrics');

function data() {
  const beans=[
    {id:1,beans_name:'Light',process:'Washed',roast_level:'淺焙'},
    {id:2,beans_name:'Ultra',process:'水洗',roast_level:'極淺焙'},
    {id:3,beans_name:'Middle',process:'水洗',roast_level:'中淺焙'},
    {id:4,beans_name:'Missing both',process:null,roast_level:null},
    {id:5,beans_name:'Missing process',process:null,roast_level:'淺焙'},
  ].map(bean=>({...bean,is_finished:0}));
  const base={H_I:'I',bean_weight:15,water_vol:150,ice_vol:75,water_temp:92,aroma:4,starred:0,
    notes:'A',brewed_at:'2026-12-02 09:00:00'};
  const brews=[
    {id:101,bean_id:1,water_temp:90},
    {id:102,bean_id:1,water_vol:180,ice_vol:0,water_temp:94,aroma:5},
    {id:103,bean_id:2,bean_weight:null,water_vol:100,ice_vol:null,water_temp:null},
    {id:104,bean_id:3},{id:105,bean_id:4},{id:106,bean_id:5},
    {id:107,bean_id:null,process:'Washed',roast_level:'淺焙'},
    {id:108,bean_id:1,H_I:'H',ice_vol:0,water_temp:99},
    {id:109,bean_id:1,bean_weight:0,water_temp:0,ice_vol:null,aroma:null,notes:'ZERO'},
  ].map(row=>({...base,...row}));
  const pours=[
    {id:2,brew_id:101,pour_order:2,volume_ml:120,duration_s:20,wait_s:null},
    {id:1,brew_id:101,pour_order:0,volume_ml:30,duration_s:10,wait_s:0},
    {id:3,brew_id:103,pour_order:0,volume_ml:20,duration_s:null,wait_s:null},
  ];
  return {beans,brews,pours,drippers:[]};
}
const common={drink_type:'I',roast_levels:['roast.light','roast.ultra_light'],processes:['process.washed'],min_aroma:4};
async function connect(t, fixtures=data()) {
  const repository=createDemoRepository(fixtures);
  const server=createMcpServer(repository),client=new Client({name:'search-feature-test',version:'1.0.0'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close();});
  await server.connect(b);await client.connect(a);
  return {client,repository,search:async(args)=>{
    const result=await client.callTool({name:'search_brews',arguments:args});
    assert.notEqual(result.isError,true,JSON.stringify(result));return result.structuredContent;
  }};
}
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-12,`${actual} != ${expected}`);

test('search includes ordered pours in one response without calling get per brew; default omits pours',async t=>{
  const {search,repository}=await connect(t);
  repository.get=()=>{throw new Error('N+1 read is forbidden');};
  const result=await search({...common,include_pours:true});
  assert.equal(result.total_matching_brews,3);
  const first=result.brews.find(brew=>brew.id===101);
  assert.deepEqual(first.pours.map(pour=>pour.pour_order),[0,2]);
  assert.equal(first.pours[0].wait_s,0);assert.equal(first.pours[1].wait_s,null);
  assert.deepEqual(result.brews.find(brew=>brew.id===102).pours,[]);
  assert.ok((await search(common)).brews.every(brew=>!Object.hasOwn(brew,'pours')));
});
test('roast/process lists resolve IDs and aliases with OR within and AND between fields, never adjacent roast expansion',async t=>{
  const {search}=await connect(t);
  const result=await search(common);
  assert.deepEqual(result.brews.map(b=>b.id),[103,102,101]);
  assert.deepEqual(result.resolved_terms.map(term=>term.id),['process.washed','roast.light','roast.ultra_light']);
  assert.deepEqual(result.brews[0].match_basis.find(item=>item.field==='roast_level').resolved_ids,['roast.ultra_light']);
  assert.deepEqual((await search({drink_type:'I',roast_levels:['淺焙'],min_aroma:4})).brews.map(b=>b.id),[106,102,101]);
  assert.deepEqual((await search({...common,roast_levels:['淺焙','極淺焙']})).brews.map(b=>b.id),[103,102,101]);
  assert.equal((await search({...common,processes:['厭氧日曬']})).total_matching_brews,0);
  const sql=sqlFilters(parseSearch(common));
  assert.ok(sql.metadata.some(clause=>clause.includes(' OR ')&&clause.includes('AND NOT')));
  assert.ok(!sql.metadataParams.some(value=>value.includes('roast.light')||value.includes('process.washed')));
});
test('missing metadata counts each excluded brew once, respects other filters, and does not use legacy snapshots',async t=>{
  const {search}=await connect(t);
  const result=await search(common);
  assert.equal(result.excluded_missing_metadata,3);
  assert.equal((await search({...common,bean_id:1})).excluded_missing_metadata,0);
  assert.equal((await search({...common,notes_query:'unmatched'})).excluded_missing_metadata,0);
  assert.equal((await search({drink_type:'I'})).excluded_missing_metadata,0);
  assert.equal((await search({drink_type:'I',roast_levels:['淺焙'],min_aroma:4})).excluded_missing_metadata,2);
});
test('ratio filters are inclusive, missing or invalid inputs are not zero, and water ratio excludes ice',async t=>{
  const {search}=await connect(t);
  assert.deepEqual((await search({...common,water_to_coffee_ratio:{min:9,max:13}})).brews.map(b=>b.id),[102,101]);
  assert.deepEqual((await search({...common,water_to_coffee_ratio:{min:12,max:12}})).brews.map(b=>b.id),[102]);
  assert.deepEqual((await search({...common,ice_fraction:{min:0,max:0}})).brews.map(b=>b.id),[102]);
  assert.deepEqual((await search({...common,ice_fraction:{min:1/3,max:1/3}})).brews.map(b=>b.id),[101]);
  const first=(await search({...common,bean_id:1})).brews.find(b=>b.id===101);
  assert.equal(first.derived_ratios.water_to_coffee_ratio,10);close(first.derived_ratios.ice_fraction,1/3);
  assert.deepEqual(derivedRatios({water_vol:100,bean_weight:0,ice_vol:null}),{water_to_coffee_ratio:null,ice_fraction:null});
  assert.deepEqual(derivedRatios({water_vol:0,bean_weight:15,ice_vol:5}),{water_to_coffee_ratio:null,ice_fraction:null});
});
test('summary uses all matches before pagination and per-metric valid counts with correct even medians',async t=>{
  const {search}=await connect(t);
  const result=await search({...common,include_summary:true,limit:1});
  assert.equal(result.brews.length,1);assert.equal(result.summary.brew_count,3);
  const metrics=result.summary.metrics;
  assert.deepEqual(metrics.water_temperature_c,{valid_count:2,missing_or_invalid_count:1,min:90,max:94,median:92});
  assert.deepEqual(metrics.water_to_coffee_ratio,{valid_count:2,missing_or_invalid_count:1,min:10,max:12,median:11});
  assert.equal(metrics.ice_fraction.min,0);close(metrics.ice_fraction.max,1/3);close(metrics.ice_fraction.median,1/6);
  const next=await search({...common,include_summary:true,limit:1,offset:100});
  assert.deepEqual(next.summary,result.summary);assert.deepEqual(next.brews,[]);
  assert.equal((await search(common)).summary,null);
});
test('odd and empty summaries keep valid zero ice and null empty metrics',async t=>{
  const fixtures=data();Object.assign(fixtures.brews.find(b=>b.id===103),{bean_weight:20,water_vol:200,ice_vol:100,water_temp:92});
  const {search}=await connect(t,fixtures);
  const result=await search({...common,include_summary:true});
  assert.equal(result.summary.metrics.water_to_coffee_ratio.median,10);
  assert.equal(result.summary.metrics.water_temperature_c.median,92);
  close(result.summary.metrics.ice_fraction.median,1/3);
  const empty=await search({...common,bean_id:999,include_summary:true,include_pours:true});
  assert.equal(empty.summary.brew_count,0);
  for(const metric of Object.values(empty.summary.metrics)) assert.deepEqual(metric,{valid_count:0,missing_or_invalid_count:0,min:null,max:null,median:null});
});
test('ambiguous or wrong-category IDs stop lookup and do not masquerade as zero results',async t=>{
  const {search,repository}=await connect(t);repository.search=()=>{throw new Error('Must not query');};
  for(const args of [{roast_levels:['Light Medium Roast']},{processes:['roast.light']},{roast_levels:['roast.nonexistent']},
    {roast_levels:['roast.light'],alias_mode:'literal'}]) {
    const result=await search(args);
    assert.equal(result.query_executed,false);assert.equal(result.total_matching_brews,null);
    assert.equal(result.excluded_missing_metadata,null);assert.equal(result.summary,null);
  }
});
test('new input shapes reject invalid ranges, mixed singular/plural, oversized lists and unbounded pour pages',()=>{
  for(const input of [{include_pours:true,limit:21},{include_pours:true,limit:50},
    {roast_levels:[]},{processes:Array(11).fill('水洗')},{process:'水洗',processes:['水洗']},
    {roast_level:'淺焙',roast_levels:['roast.light']},{water_to_coffee_ratio:{}},
    {water_to_coffee_ratio:{min:0}},{water_to_coffee_ratio:{min:13,max:9}},
    {water_to_coffee_ratio:{min:'9'}},{ice_fraction:{min:-0.1}},{ice_fraction:{max:1.1}},
    {ice_fraction:{min:Infinity}},{ice_fraction:{min:0,unexpected:1}}]) assert.throws(()=>parseSearch(input),undefined,JSON.stringify(input));
  assert.equal(parseSearch({include_pours:true,limit:20}).include_pours,true);
  assert.equal(parseSearch({include_summary:true}).include_summary,true);
});
