const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sample}=require('./helpers/sql-audit.cjs');

test('SQL audit 只保留可用於計畫查驗的合成參數，不保存原始憑證或個人資料',()=>{
  const secret='private-password-and-token-123!';
  const params=[secret,JSON.stringify({client_secret:secret}),[secret,123],new Date('2026-11-30T00:00:00Z'),null,true];
  const examples=params.map(sample);
  assert.ok(!JSON.stringify(examples).includes(secret));
  assert.deepEqual(examples,['x'.repeat(secret.length),'{}',['x'.repeat(secret.length),1],'2000-01-01 00:00:00',null,false]);
  assert.equal(sample('admin'),'admin');assert.equal(sample('I'),'I');
  assert.equal(sample('2026-11-30 19:00:00'),'2000-01-01 00:00:00');
});
