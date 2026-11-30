// Test-only preload. Keep SQL templates and synthetic parameter shapes; never retain values.
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const root = path.resolve(__dirname, '../..');
const directory = process.env.DB_SQL_AUDIT_DIR;
const records = new Map();
const wrapped = new WeakSet();
const allowedLiterals = new Set(['admin','user','H','I','access','refresh','coffee:read','!']);

function sample(value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map(sample);
  if (typeof value === 'number') return 1;
  if (typeof value === 'boolean') return false;
  if (value instanceof Date) return '2000-01-01 00:00:00';
  if (typeof value === 'string') {
    if (allowedLiterals.has(value)) return value;
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.includes(':') ? '2000-01-01 00:00:00' : '2000-01-01';
    try { JSON.parse(value); return '{}'; } catch {}
    return 'x'.repeat(Math.max(1, Math.min(value.length, 64)));
  }
  return null;
}
function record(arg, params) {
  if (!directory) return;
  const sql = typeof arg === 'string' ? arg : arg?.sql;
  if (typeof sql !== 'string') return;
  const frames = new Error().stack.split('\n').map(line => {
    const match = line.match(/(\/[^()]+\/(?:backend|mcp|scripts|database)\/[^():]+\.js):(\d+):\d+/);
    if (!match || !match[1].startsWith(root+'/')) return null;
    return {file:path.relative(root,match[1]),line:Number(match[2])};
  }).filter(Boolean);
  if (!frames.length) return;
  const text = sql.replace(/\s+/g,' ').trim();
  const source = frames[0];
  const key = `${source.file}:${source.line}:${text}`;
  if (!records.has(key)) records.set(key,{source,sql:text,params:Array.isArray(params)?params.map(sample):[]});
}
function wrap(client) {
  if (wrapped.has(client)) return client;
  wrapped.add(client);
  for (const method of ['query','execute']) {
    if (typeof client[method] !== 'function') continue;
    const original = client[method].bind(client);
    client[method] = (arg, params) => { record(arg,params); return original(arg,params); };
  }
  for (const [method,sql] of [['beginTransaction','START TRANSACTION'],['commit','COMMIT'],['rollback','ROLLBACK']]) {
    if (typeof client[method] !== 'function') continue;
    const original=client[method].bind(client);
    client[method]=()=>{record(sql);return original();};
  }
  if (typeof client.getConnection === 'function') {
    const original=client.getConnection.bind(client);
    client.getConnection=async()=>wrap(await original());
  }
  return client;
}
const createPool=mysql.createPool.bind(mysql), createConnection=mysql.createConnection.bind(mysql);
mysql.createPool=(...args)=>wrap(createPool(...args));
mysql.createConnection=async(...args)=>wrap(await createConnection(...args));
process.on('exit',()=>{
  if (!directory || !records.size) return;
  const target=path.resolve(directory), permitted=path.join(root,'.security','sql-audit')+path.sep;
  if (!target.startsWith(permitted)) throw new Error('SQL audit output must be inside .security/sql-audit');
  fs.mkdirSync(target,{recursive:true});
  fs.writeFileSync(path.join(target,`${process.pid}.json`),JSON.stringify([...records.values()],null,2));
});
module.exports={sample};
