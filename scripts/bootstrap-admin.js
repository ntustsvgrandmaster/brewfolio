const mysql = require('mysql2/promise');
const { databaseConfig } = require('../backend/db-config');
const { hashPassword, validUsername } = require('../backend/passwords');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');

async function bootstrapAdmin(conn, { username, password, displayName, claimLegacy = false }) {
  if (!validUsername(username) || typeof displayName !== 'string' || !displayName.trim() || displayName.length > 100) {
    throw new Error('請設定有效的 BOOTSTRAP_ADMIN_USERNAME、BOOTSTRAP_ADMIN_NAME');
  }
  const hash = await hashPassword(password);
  await conn.beginTransaction();
  try {
    const [[reserved]] = await conn.query('SELECT password_hash FROM users WHERE id = 1 FOR UPDATE');
    if (!reserved || reserved.password_hash !== '!') throw new Error('管理員已建立，不能重複初始化');
    await conn.query('UPDATE users SET username = ?, display_name = ?, password_hash = ?, active = TRUE WHERE id = 1',
      [username, displayName.trim(), hash]);
    if (claimLegacy) {
      for (const table of ['myBeans', 'drippers', 'brews']) {
        await conn.query(`UPDATE ${table} SET owner_id = 1 WHERE owner_id IS NULL`);
      }
    }
    await conn.commit();
  } catch (error) { await conn.rollback(); throw error; }
}
async function main() {
  let conn;
  try {
    const settings = {
      username: process.env.BOOTSTRAP_ADMIN_USERNAME,
      password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
      displayName: process.env.BOOTSTRAP_ADMIN_NAME,
      claimLegacy: process.env.BOOTSTRAP_CLAIM_LEGACY !== 'false',
    };
    if (process.stdin.isTTY && (!settings.username || !settings.password || !settings.displayName)) {
      let hidden = false;
      const output = new Writable({ write(chunk, encoding, done) { if (!hidden) process.stdout.write(chunk, encoding); done(); } });
      const prompt = createInterface({ input: process.stdin, output, terminal: true });
      try {
        settings.username ||= (await prompt.question('管理員帳號（3～64 個小寫英數字）：')).trim().toLowerCase();
        settings.displayName ||= (await prompt.question('顯示名稱：')).trim();
        if (!settings.password) {
          process.stdout.write('密碼（12～128 字元，輸入時不顯示）：'); hidden = true;
          settings.password = await prompt.question('');
          hidden = false; process.stdout.write('\n再次輸入密碼：'); hidden = true;
          const confirmation = await prompt.question('');
          hidden = false; process.stdout.write('\n');
          if (settings.password !== confirmation) throw new Error('兩次密碼不同，未建立管理員');
        }
      } finally { hidden = false; prompt.close(); }
    }
    conn = await mysql.createConnection(databaseConfig());
    await bootstrapAdmin(conn, settings);
    console.log('管理員已建立，可使用剛設定的帳號與密碼登入。若設定過 BOOTSTRAP_ADMIN_PASSWORD，請移除它。');
  } catch (error) {
    console.error(error.code ? `初始化失敗：${error.code}` : error.message);
    process.exitCode = 1;
  } finally { if (conn) await conn.end(); }
}
if (require.main === module) main();
module.exports = { bootstrapAdmin };
