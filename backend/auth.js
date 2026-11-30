const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { hashPassword, verifyPassword, validPassword, validUsername } = require('./passwords');

const digest = value => createHash('sha256').update(value).digest('hex');
const publicUser = row => ({ id: row.id, username: row.username, display_name: row.display_name, role: row.role });
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function installAuth(app, pool, env = process.env) {
  const production = env.NODE_ENV === 'production';
  const secure = production || env.SESSION_COOKIE_SECURE === 'true';
  const name = secure ? '__Host-coffee_session' : 'coffee_session';
  const ttl = Number(env.SESSION_TTL_HOURS || 168);
  if (env.PUBLIC_REGISTRATION && !['true','false'].includes(env.PUBLIC_REGISTRATION)) throw new Error('PUBLIC_REGISTRATION must be true or false');
  const registrationEnabled = env.PUBLIC_REGISTRATION !== 'false';
  if (!Number.isFinite(ttl) || ttl < 1 || ttl > 720) throw new Error('SESSION_TTL_HOURS must be 1–720');
  if (production && !env.APP_ORIGIN) throw new Error('APP_ORIGIN is required in production');
  if (env.APP_ORIGIN && (new URL(env.APP_ORIGIN).origin !== env.APP_ORIGIN ||
      (production && !env.APP_ORIGIN.startsWith('https://')))) throw new Error('APP_ORIGIN must be an origin (HTTPS in production)');
  if (production) app.set('trust proxy', 1);
  const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: ttl * 3600000 };
  const cookieToken = req => {
    const cookies = (req.headers.cookie || '').split(';').map(value => value.trim());
    const value = cookies.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
    return /^[a-f0-9]{64}$/.test(value || '') ? value : null;
  };
  const safe = handler => async (req, res, next) => {
    try { await handler(req, res, next); }
    catch { res.status(503).json({ error: '服務暫時無法使用，請稍後重試' }); }
  };
  async function limited(res, buckets, maximum) {
    for (const value of buckets) {
      const bucket = digest(value);
      await pool.query(`INSERT INTO auth_login_attempts (bucket, attempts, resets_at)
        VALUES (?, 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))
        ON DUPLICATE KEY UPDATE attempts = IF(resets_at <= UTC_TIMESTAMP(), 1, attempts + 1),
          resets_at = IF(resets_at <= UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE), resets_at)`, [bucket]);
      const [[limit]] = await pool.query('SELECT attempts FROM auth_login_attempts WHERE bucket = ?', [bucket]);
      if (limit.attempts > maximum) {
        res.set('Retry-After', '900');
        res.status(429).json({ error: '嘗試次數過多，請 15 分鐘後再試' });
        return true;
      }
    }
    return false;
  }
  async function newSession(conn, req, userId) {
    const token = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    const oldToken = cookieToken(req);
    if (oldToken) await conn.query('DELETE FROM sessions WHERE token_hash = ?', [digest(oldToken)]);
    await conn.query('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR))',
      [digest(token), userId, csrf, ttl]);
    return { token, csrf };
  }

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = env.APP_ORIGIN || `${req.protocol}://${req.get('host')}`;
      if ((req.get('origin') && req.get('origin') !== origin) || req.get('sec-fetch-site') === 'cross-site') {
        return res.status(403).json({ error: '不允許跨網站操作' });
      }
      if (!req.is('application/json')) return res.status(415).json({ error: '請使用 JSON 請求' });
    }
    next();
  });

  app.get('/api/auth/options', (req, res) => res.json({ registration_enabled: registrationEnabled, mcp_enabled: env.MCP_ENABLED === 'true' }));
  app.post('/api/auth/register', safe(async (req, res) => {
    if (!registrationEnabled) return res.status(403).json({ error: '目前未開放註冊，請聯絡管理員' });
    if (req.get('x-requested-with') !== 'coffee') return res.status(403).json({ error: '註冊請求無效' });
    if (await limited(res, [`register:ip:${req.ip}`], 10)) return;
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const { display_name, password, confirm_password } = req.body || {};
    if (!validUsername(username) || typeof display_name !== 'string' || !display_name.trim() || display_name.length > 100 || !validPassword(password)) {
      return res.status(400).json({ error: '請填寫有效帳號、顯示名稱與 12～128 字元密碼' });
    }
    if (password !== confirm_password) return res.status(400).json({ error: '兩次輸入的密碼不同' });
    const hash = await hashPassword(password);
    const conn = await pool.getConnection();
    let session, user;
    try {
      await conn.beginTransaction();
      // Public registration never accepts role, owner_id or active from the browser.
      const [result] = await conn.query("INSERT INTO users (username, display_name, password_hash, role, active) VALUES (?, ?, ?, 'user', TRUE)",
        [username, display_name.trim(), hash]);
      user = { id: result.insertId, username, display_name: display_name.trim(), role: 'user' };
      session = await newSession(conn, req, user.id);
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '這個帳號已被使用，請換一個' });
      throw error;
    } finally { conn.release(); }
    res.cookie(name, session.token, cookieOptions);
    res.status(201).json({ user, csrf_token: session.csrf });
  }));

  app.post('/api/auth/login', safe(async (req, res) => {
    if (req.get('x-requested-with') !== 'coffee') return res.status(403).json({ error: '登入請求無效' });
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!validUsername(username) || typeof password !== 'string' || password.length > 128) {
      return res.status(401).json({ error: '帳號或密碼不正確' });
    }
    if (await limited(res, [`user:${username}`, `ip:${req.ip}`], 20)) return;
    const [[user]] = await pool.query('SELECT * FROM users WHERE username = ?', [username]);
    const valid = await verifyPassword(password, user?.password_hash);
    if (!valid || !user?.active) return res.status(401).json({ error: '帳號或密碼不正確' });
    let session;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // Serialize against disable/password changes so an old password cannot mint a new session.
      const [[current]] = await conn.query('SELECT password_hash, active FROM users WHERE id = ? FOR UPDATE', [user.id]);
      if (!current?.active || current.password_hash !== user.password_hash) {
        await conn.rollback();
        return res.status(401).json({ error: '帳號或密碼不正確' });
      }
      session = await newSession(conn, req, user.id);
      await conn.commit();
    } catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
    res.cookie(name, session.token, cookieOptions);
    res.json({ user: publicUser(user), csrf_token: session.csrf });
  }));

  app.use('/api', safe(async (req, res, next) => {
    const token = cookieToken(req);
    if (!token) return res.status(401).json({ error: '請先登入' });
    const [[row]] = await pool.query(`SELECT u.id, u.username, u.display_name, u.role, s.csrf_token
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.active = TRUE`, [digest(token)]);
    if (!row) return res.status(401).json({ error: '登入已過期，請重新登入' });
    req.user = publicUser(row);
    req.sessionHash = digest(token);
    req.csrfToken = row.csrf_token;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !equal(req.get('x-csrf-token'), row.csrf_token)) {
      return res.status(403).json({ error: '驗證已過期，請重新整理頁面' });
    }
    next();
  }));
  app.get('/api/auth/me', (req, res) => res.json({ user: req.user, csrf_token: req.csrfToken }));
  app.post('/api/auth/logout', safe(async (req, res) => {
    await pool.query('DELETE FROM sessions WHERE token_hash = ?', [req.sessionHash]);
    res.clearCookie(name, { ...cookieOptions, maxAge: undefined });
    res.json({ ok: true });
  }));
  app.post('/api/auth/password', safe(async (req, res) => {
    if (!validPassword(req.body?.new_password) || typeof req.body?.current_password !== 'string' || req.body.current_password.length > 128) {
      return res.status(400).json({ error: '新密碼需為 12～128 字元，並提供目前密碼' });
    }
    if (req.body.confirm_password !== req.body.new_password) return res.status(400).json({ error: '兩次輸入的新密碼不同' });
    if (req.body.current_password === req.body.new_password) return res.status(400).json({ error: '新密碼需與目前密碼不同' });
    if (await limited(res, [`password:user:${req.user.id}`], 10)) return;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [[user]] = await conn.query('SELECT password_hash FROM users WHERE id = ? FOR UPDATE', [req.user.id]);
      if (!await verifyPassword(req.body.current_password, user.password_hash)) {
        await conn.rollback();
        return res.status(400).json({ error: '目前密碼不正確' });
      }
      await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(req.body.new_password), req.user.id]);
      await conn.query('DELETE FROM sessions WHERE user_id = ?', [req.user.id]);
      await conn.commit();
    } catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
    res.clearCookie(name, { ...cookieOptions, maxAge: undefined });
    res.json({ ok: true });
  }));
  app.use('/api/admin', (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: '需要管理員權限' }));
  app.get('/api/admin/users', safe(async (req, res) => {
    const [users] = await pool.query('SELECT id, username, display_name, role, active FROM users WHERE password_hash <> ? ORDER BY id', ['!']);
    res.json(users);
  }));
  app.post('/api/admin/users', safe(async (req, res) => {
    const { display_name, password, role = 'user' } = req.body || {};
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    if (!validUsername(username) || !validPassword(password) || typeof display_name !== 'string' || !display_name.trim() || display_name.length > 100 || !['user','admin'].includes(role)) {
      return res.status(400).json({ error: '請填寫有效帳號、名稱、角色與 12～128 字元密碼' });
    }
    try {
      const [result] = await pool.query('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)',
        [username, display_name.trim(), await hashPassword(password), role]);
      res.status(201).json({ id: result.insertId });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '帳號已存在' });
      throw error;
    }
  }));
  app.patch('/api/admin/users/:id', safe(async (req, res) => {
    const id = Number(req.params.id);
    const { active, password } = req.body || {};
    if (!Number.isSafeInteger(id) || id < 1 || id === req.user.id ||
        (active !== undefined && typeof active !== 'boolean') || (password !== undefined && !validPassword(password)) ||
        (active === undefined && password === undefined)) {
      return res.status(400).json({ error: '請提供有效的啟用狀態或新密碼；自己的密碼請使用變更密碼' });
    }
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // Serialize administrator status changes; concurrent disables cannot remove every admin.
      await conn.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id FOR UPDATE");
      // Re-read current state after waiting for the admin locks. TiDB's ordinary
      // repeatable-read SELECT can still see the pre-lock snapshot here.
      const [[actor]] = await conn.query('SELECT role, active FROM users WHERE id = ? FOR UPDATE', [req.user.id]);
      if (!actor?.active || actor.role !== 'admin') {
        await conn.rollback();
        return res.status(403).json({ error: '需要管理員權限' });
      }
      const [[user]] = await conn.query('SELECT id FROM users WHERE id = ? AND password_hash <> ? FOR UPDATE', [id, '!']);
      if (!user) { await conn.rollback(); return res.status(404).json({ error: '帳號不存在' }); }
      if (active !== undefined) await conn.query('UPDATE users SET active = ? WHERE id = ?', [active, id]);
      if (password !== undefined) await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), id]);
      await conn.query('DELETE FROM sessions WHERE user_id = ?', [id]);
      await conn.commit();
    } catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
    res.json({ ok: true });
  }));
}
module.exports = { installAuth, digest };
