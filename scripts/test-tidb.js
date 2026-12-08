const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const { waitForTestDatabase } = require('./helpers/wait-for-test-database');

async function main() {
  // Intentionally ignore all production DB_* settings and .env.
  const port=Number(process.env.AUTH_TEST_MYSQL_PORT);
  if (!Number.isInteger(port) || port<1024 || port>65535 || process.env.AUTH_TEST_MYSQL_SOCKET) {
    throw new Error('Set AUTH_TEST_MYSQL_PORT to a disposable TiDB on 127.0.0.1; sockets are not used by this runner');
  }
  const { conn, server } = await waitForTestDatabase(async () => {
    let connection;
    try {
      connection = await mysql.createConnection({host:'127.0.0.1',port,user:'root',password:'',connectTimeout:1000});
      const [[server]] = await connection.query({sql: `SELECT VERSION() AS version, @@tidb_txn_mode AS transaction_mode,
        @@tidb_enable_noop_functions AS noop_functions, @@foreign_key_checks AS foreign_keys`, timeout: 2000});
      return { conn: connection, server };
    } catch (error) {
      if (connection) connection.destroy();
      throw error;
    }
  });
  try {
    if (!/TiDB/i.test(server.version) || server.transaction_mode!=='pessimistic' || server.noop_functions!=='OFF' || server.foreign_keys!==1) {
      throw new Error('Tests require TiDB with pessimistic transactions, foreign keys ON and no-op functions OFF');
    }
    console.log(`Testing real ${server.version}; foreign keys ON, no-op functions OFF`);
  } finally { await conn.end(); }
  const root=path.resolve(__dirname,'..'), directory=path.join(root,'.security','sql-audit','tidb');
  fs.rmSync(directory,{recursive:true,force:true});
  const tests=fs.readdirSync(path.join(root,'tests')).filter(name=>name.endsWith('.test.js')).sort().map(name=>path.join(root,'tests',name));
  const child=spawn(process.execPath,['--require',path.join(root,'tests/helpers/sql-audit.cjs'),'--test',...tests],{
    cwd:root,stdio:'inherit',env:{...process.env,AUTH_TEST_DB_KIND:'tidb',DB_SQL_AUDIT_DIR:directory},
  });
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code ?? 1));});
  const unique=new Map();
  if (fs.existsSync(directory)) {
    for (const file of fs.readdirSync(directory).filter(name=>/^\d+\.json$/.test(name))) {
      for (const entry of JSON.parse(fs.readFileSync(path.join(directory,file),'utf8'))) {
        unique.set(`${entry.source.file}:${entry.source.line}:${entry.sql}`,entry);
      }
    }
  }
  const entries=[...unique.values()].sort((a,b)=>a.source.file.localeCompare(b.source.file)||a.source.line-b.source.line||a.sql.localeCompare(b.sql));
  fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(directory,'manifest.json'),JSON.stringify(entries,null,2));
  console.log(`SQL audit: ${entries.length} executed statement templates; synthetic parameters only, no credentials or tokens retained`);
  const seen=new Set(entries.map(entry=>`${entry.source.file}:${entry.source.line}`));
  const sites=[];
  for(const folder of ['backend','mcp','scripts','database']) {
    for(const name of fs.readdirSync(path.join(root,folder),{recursive:true})) {
      const file=path.join(folder,name);
      // The test runner's own metadata preflight ran before the child-process capture.
      if(!file.endsWith('.js') || file==='scripts/test-tidb.js' || /(?:^|[/\\])(bin|obj)(?:[/\\]|$)/.test(file)) continue;
      const source=fs.readFileSync(path.join(root,file),'utf8');
      source.split('\n').forEach((line,index)=>{
        if(/\.(?:query|execute)\(/.test(line)) sites.push(`${file}:${index+1}`);
      });
    }
  }
  const missing=sites.filter(site=>!seen.has(site));
  fs.writeFileSync(path.join(directory,'coverage.json'),JSON.stringify({query_sites:sites.length,observed:sites.length-missing.length,missing},null,2));
  console.log(`SQL call sites: ${sites.length-missing.length}/${sites.length} observed`);
  if(missing.length) console.error(`Unexercised database calls: ${missing.join(', ')}`);
  process.exitCode=code || (missing.length?1:0);
}
main().catch(error=>{console.error(error.code || error.message);process.exitCode=1;});
