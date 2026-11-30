const express = require('express');
const mysql = require('mysql2/promise');
const { databaseConfig } = require('../backend/db-config');
const { rateLimit } = require('express-rate-limit');
const { randomBytes, randomUUID, createHash, timingSafeEqual } = require('node:crypto');
const { mcpAuthRouter } = require('@modelcontextprotocol/sdk/server/auth/router.js');
const { InvalidClientError, InvalidClientMetadataError, InvalidGrantError, InvalidTokenError, InvalidScopeError, InvalidTargetError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const { createMysqlRepository } = require('../backend/coffee/repository');
const { createHttpApp } = require('./http');
const { verifiedOAuthIdentity } = require('./identity');

const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const opaque = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const SCOPE = 'coffee:read';

function createOAuthProvider(pool, env) {
  const issuer = new URL(env.APP_ORIGIN);
  const resource = new URL('/mcp', issuer);
  if (issuer.origin !== env.APP_ORIGIN || (issuer.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(issuer.hostname))) throw new Error('OAuth requires a canonical HTTPS APP_ORIGIN');
  const name = env.NODE_ENV === 'production' || env.SESSION_COOKIE_SECURE === 'true' ? '__Host-coffee_session' : 'coffee_session';
  // OAuth metadata needs writes; record queries can use a separate SELECT-only database account.
  const readPool = env.MCP_DB_USER ? mysql.createPool({...databaseConfig(env),user:env.MCP_DB_USER,
    password:env.MCP_DB_PASSWORD ?? '',connectionLimit:4,waitForConnections:true,queueLimit:20}) : pool;
  async function webSession(req) {
    const token = (req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(`${name}=`))?.slice(name.length+1);
    if (!opaque(token)) return null;
    const [[session]] = await pool.query(`SELECT u.id, u.display_name, s.token_hash, s.csrf_token
      FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP() AND u.active=TRUE`, [hash(token)]);
    return session || null;
  }
  async function clientRow(id) {
    if (typeof id !== 'string' || id.length > 64) return null;
    const [[row]] = await pool.query('SELECT client_id,metadata,secret_hash FROM oauth_clients WHERE client_id=?',[id]);
    return row || null;
  }
  const clientsStore = {
    async getClient(id) { const row=await clientRow(id); return row ? decode(row.metadata) : undefined; },
    async registerClient(client) {
      if (!client.redirect_uris?.length || client.redirect_uris.length>10 || (client.client_name?.length || 0)>100 ||
          !['none','client_secret_post',undefined].includes(client.token_endpoint_auth_method) ||
          (client.grant_types || []).some(type=>!['authorization_code','refresh_token'].includes(type)) ||
          (client.response_types || []).some(type=>type!=='code') || (client.scope && client.scope!==SCOPE)) {
        throw new InvalidClientMetadataError('Only authorization_code with PKCE and coffee:read is supported');
      }
      for (const uri of client.redirect_uris) {
        const url=new URL(uri);
        if (uri.length>2048 || url.username || url.password || url.hash ||
            (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
          throw new InvalidClientMetadataError('Redirect URIs require HTTPS or a loopback HTTP callback');
        }
      }
      const {client_secret, ...metadata} = client;
      const registered={...metadata,client_id:client.client_id || randomUUID(),client_id_issued_at:Math.floor(Date.now()/1000),scope:SCOPE};
      await pool.query('INSERT INTO oauth_clients(client_id,metadata,secret_hash) VALUES (?,?,?)',
        [registered.client_id,JSON.stringify(registered),client_secret ? hash(client_secret) : null]);
      return {...registered,...(client_secret ? {client_secret} : {})};
    },
  };
  function checkTarget(target) {
    if (!target || target.href!==resource.href) throw new InvalidTargetError('Resource must match this MCP server');
  }
  const provider = {
    issuer, resource, resourceMetadataUrl:new URL('/.well-known/oauth-protected-resource/mcp',issuer).href,
    clientsStore, webSession,
    async authorize(client, params, res) {
      checkTarget(params.resource);
      if (params.scopes.length && (params.scopes.length!==1 || params.scopes[0]!==SCOPE)) throw new InvalidScopeError('Only coffee:read is supported');
      if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge) || (params.state?.length || 0)>2048) throw new InvalidGrantError('Invalid authorization parameters');
      const session=res.locals.oauthSession;
      if (!session) throw new InvalidGrantError('A website session is required');
      const request=random();
      await pool.query(`INSERT INTO oauth_authorizations(request_hash,user_id,session_hash,client_id,params,expires_at)
        VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))`,
        [hash(request),session.id,session.token_hash,client.client_id,JSON.stringify({...params,resource:params.resource.href})]);
      res.redirect(`/oauth/consent?request=${request}`);
    },
    async challengeForAuthorizationCode(client, code) {
      if (!opaque(code)) throw new InvalidGrantError('Invalid authorization code');
      const [[row]]=await pool.query(`SELECT a.params FROM oauth_authorizations a
        JOIN sessions s ON s.token_hash=a.session_hash JOIN users u ON u.id=a.user_id
        WHERE a.code_hash=? AND a.client_id=? AND a.approved_at IS NOT NULL AND a.used_at IS NULL
        AND a.expires_at>UTC_TIMESTAMP() AND s.expires_at>UTC_TIMESTAMP() AND s.user_id=u.id AND u.active=TRUE`,[hash(code),client.client_id]);
      if (!row) throw new InvalidGrantError('Invalid authorization code');
      return decode(row.params).codeChallenge;
    },
    async exchangeAuthorizationCode(client, code, verifier, redirectUri, target) {
      checkTarget(target);
      if (!opaque(code)) throw new InvalidGrantError('Invalid authorization code');
      return transaction(async conn=>{
        const [[row]]=await conn.query(`SELECT a.* FROM oauth_authorizations a JOIN sessions s ON s.token_hash=a.session_hash
          JOIN users u ON u.id=a.user_id JOIN oauth_grants g ON g.id=a.grant_id
          WHERE a.code_hash=? AND a.client_id=? AND a.approved_at IS NOT NULL AND a.used_at IS NULL
          AND a.expires_at>UTC_TIMESTAMP() AND s.expires_at>UTC_TIMESTAMP() AND s.user_id=u.id
          AND g.revoked=FALSE AND u.active=TRUE FOR UPDATE`,[hash(code),client.client_id]);
        if (!row || decode(row.params).redirectUri!==redirectUri) throw new InvalidGrantError('Invalid code or redirect_uri');
        await conn.query('UPDATE oauth_authorizations SET used_at=UTC_TIMESTAMP() WHERE request_hash=?',[row.request_hash]);
        return mintTokens(conn,row.grant_id);
      });
    },
    async exchangeRefreshToken(client, token, scopes, target) {
      checkTarget(target);
      if (!opaque(token) || (scopes && (scopes.length!==1 || scopes[0]!==SCOPE))) throw new InvalidGrantError('Invalid refresh grant');
      // Reuse revokes the whole grant, including tokens produced by a concurrent refresh.
      const result=await transaction(async conn=>{
        const [[row]]=await conn.query(`SELECT t.used_at,g.id FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
          JOIN sessions s ON s.token_hash=g.session_hash JOIN users u ON u.id=g.user_id
          WHERE t.token_hash=? AND t.kind='refresh' AND g.client_id=? AND g.resource=? AND g.scope=?
          AND t.expires_at>UTC_TIMESTAMP() AND g.expires_at>UTC_TIMESTAMP() AND s.expires_at>UTC_TIMESTAMP()
          AND s.user_id=u.id AND g.revoked=FALSE AND u.active=TRUE FOR UPDATE`,[hash(token),client.client_id,resource.href,SCOPE]);
        if (!row) throw new InvalidGrantError('Invalid refresh grant');
        if (row.used_at) { await conn.query('UPDATE oauth_grants SET revoked=TRUE WHERE id=?',[row.id]); return null; }
        await conn.query('UPDATE oauth_tokens SET used_at=UTC_TIMESTAMP() WHERE token_hash=?',[hash(token)]);
        return mintTokens(conn,row.id);
      });
      if (!result) throw new InvalidGrantError('Refresh token already used');
      return result;
    },
    async verifyAccessToken(token) {
      if (!opaque(token)) throw new InvalidTokenError('Invalid access token');
      const [[row]]=await pool.query(`SELECT g.user_id,g.client_id,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),LEAST(t.expires_at,g.expires_at,s.expires_at)) AS remaining
        FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id JOIN sessions s ON s.token_hash=g.session_hash
        JOIN users u ON u.id=g.user_id WHERE t.token_hash=? AND t.kind='access' AND t.used_at IS NULL
        AND t.expires_at>UTC_TIMESTAMP() AND g.expires_at>UTC_TIMESTAMP() AND s.expires_at>UTC_TIMESTAMP()
        AND s.user_id=u.id AND g.resource=? AND g.scope=? AND g.revoked=FALSE AND u.active=TRUE`,[hash(token),resource.href,SCOPE]);
      if (!row) throw new InvalidTokenError('Invalid or expired access token');
      return {token,clientId:row.client_id,scopes:[SCOPE],resource,expiresAt:Math.floor(Date.now()/1000)+Number(row.remaining),
        extra:{identity:verifiedOAuthIdentity(Number(row.user_id))}};
    },
    async revokeToken(client, request) {
      if (!opaque(request.token)) return;
      await pool.query(`UPDATE oauth_grants g JOIN oauth_tokens t ON t.grant_id=g.id SET g.revoked=TRUE
        WHERE t.token_hash=? AND g.client_id=?`,[hash(request.token),client.client_id]);
    },
  };
  async function transaction(callback) {
    const conn=await pool.getConnection();
    try { await conn.beginTransaction(); const result=await callback(conn); await conn.commit(); return result; }
    catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
  }
  async function mintTokens(conn, grantId) {
    const access=random(),refresh=random();
    await conn.query(`INSERT INTO oauth_tokens(token_hash,grant_id,kind,expires_at)
      SELECT ?,id,'access',LEAST(expires_at,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)) FROM oauth_grants WHERE id=?`,[hash(access),grantId]);
    await conn.query(`INSERT INTO oauth_tokens(token_hash,grant_id,kind,expires_at)
      SELECT ?,id,'refresh',expires_at FROM oauth_grants WHERE id=?`,[hash(refresh),grantId]);
    const [[row]]=await conn.query('SELECT TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),LEAST(expires_at,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE))) AS remaining FROM oauth_grants WHERE id=?',[grantId]);
    return {access_token:access,token_type:'Bearer',expires_in:Number(row.remaining),refresh_token:refresh,scope:SCOPE};
  }
  async function pending(req, session) {
    const request=req.method==='POST' ? req.body.request : req.query.request;
    if (!opaque(request) || !session) return null;
    const [[row]]=await pool.query(`SELECT a.*,c.metadata FROM oauth_authorizations a JOIN oauth_clients c ON c.client_id=a.client_id
      WHERE a.request_hash=? AND a.session_hash=? AND a.user_id=? AND a.approved_at IS NULL AND a.expires_at>UTC_TIMESTAMP()`,[hash(request),session.token_hash,session.id]);
    return row ? {...row,request,params:decode(row.params),metadata:decode(row.metadata)} : null;
  }
  provider.install = app => {
    const safe=handler=>async(req,res,next)=>{try {await handler(req,res,next);} catch {res.status(503).json({error:'OAuth 暫時無法使用，請稍後重試'});}};
    app.use(['/authorize','/oauth/consent'],(req,res,next)=>{
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'}); next();
    });
    app.use('/authorize',safe(async(req,res,next)=>{
      if (req.method!=='GET') return res.status(405).set('Allow','GET').json({error:'Use GET for authorization'});
      if (req.originalUrl.length>8192) return res.status(400).json({error:'Invalid authorization request'});
      const session=await webSession(req);
      if (!session) return res.redirect(`/?return_to=${encodeURIComponent(req.originalUrl)}`);
      res.locals.oauthSession=session; next();
    }));
    // Confidential client secrets are compared as hashes; the SDK never receives stored plaintext secrets.
    app.use(['/token','/revoke'],rateLimit({windowMs:15*60*1000,limit:100,standardHeaders:true,legacyHeaders:false}),
      express.urlencoded({extended:false,limit:'8kb'}),safe(async(req,res,next)=>{
      if (req.method!=='POST') return next();
      const row=await clientRow(req.body?.client_id);
      if (!row || (row.secret_hash && (typeof req.body.client_secret!=='string' || !equal(hash(req.body.client_secret),row.secret_hash) ||
          (decode(row.metadata).client_secret_expires_at && decode(row.metadata).client_secret_expires_at<Date.now()/1000)))) {
        return res.status(401).json({error:'invalid_client'});
      }
      if (req.body.grant_type==='authorization_code' && !/^[A-Za-z0-9._~-]{43,128}$/.test(req.body.code_verifier || '')) {
        return res.status(400).json({error:'invalid_grant'});
      }
      next();
    }));
    app.get('/oauth/consent',safe(async(req,res)=>{
      const session=await webSession(req),row=await pending(req,session);
      if (!row) return res.status(404).send('授權請求已失效，請從 MCP 用戶端重新連線。');
      const callbackOrigin=new URL(row.params.redirectUri).origin;
      // no-referrer makes native form POSTs send Origin: null in browsers. Keep same-origin
      // submissions verifiable, while still suppressing referrers to external callbacks.
      res.set({'Referrer-Policy':'same-origin',
        'Content-Security-Policy':`default-src 'none'; style-src 'self'; form-action 'self' ${callbackOrigin}; base-uri 'none'; frame-ancestors 'none'`});
      res.type('html').send(`<!doctype html><html lang="zh-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>授權讀取咖啡日誌</title><link rel="stylesheet" href="/auth.css"><link rel="stylesheet" href="/oauth.css"></head><body><main class="auth-screen"><form class="auth-card" method="post" action="/oauth/consent"><p class="auth-eyebrow">BREWFOLIO · MCP</p><h1>允許讀取你的咖啡日誌？</h1><p class="auth-copy">${html(row.metadata.client_name || 'MCP 用戶端')} 希望以「${html(session.display_name)}」的身份，唯讀查看你的豆款、沖煮與注水紀錄，包括備註。不能修改資料，也不能讀取其他人的紀錄。</p><p class="auth-hint">授權返回位置：${html(row.params.redirectUri)}</p><input type="hidden" name="request" value="${html(row.request)}"><input type="hidden" name="csrf" value="${html(session.csrf_token)}"><button class="auth-primary" name="decision" value="allow">允許唯讀存取</button><button class="auth-secondary auth-wide" name="decision" value="deny">取消</button></form></main></body></html>`);
    }));
    app.post('/oauth/consent',express.urlencoded({extended:false,limit:'8kb'}),safe(async(req,res)=>{
      const session=await webSession(req);
      if (!session || !equal(req.body.csrf,session.csrf_token) || (req.get('origin') && req.get('origin')!==issuer.origin) || req.get('sec-fetch-site')==='cross-site') {
        return res.status(403).send('授權驗證失敗，請重新開始。');
      }
      const row=await pending(req,session);
      if (!row || !['allow','deny'].includes(req.body.decision)) return res.status(404).send('授權請求已失效。');
      const callback=new URL(row.params.redirectUri);
      callback.searchParams.set('iss',issuer.href);
      if (row.params.state!==undefined) callback.searchParams.set('state',row.params.state);
      if (req.body.decision==='deny') {
        await pool.query('DELETE FROM oauth_authorizations WHERE request_hash=? AND session_hash=? AND approved_at IS NULL',[row.request_hash,session.token_hash]);
        callback.searchParams.set('error','access_denied');
      } else {
        const code=random(),grantId=random();
        await transaction(async conn=>{
          const [[current]]=await conn.query(`SELECT a.request_hash FROM oauth_authorizations a JOIN sessions s ON s.token_hash=a.session_hash
            JOIN users u ON u.id=s.user_id WHERE a.request_hash=? AND a.session_hash=? AND a.approved_at IS NULL
            AND a.expires_at>UTC_TIMESTAMP() AND s.expires_at>UTC_TIMESTAMP() AND u.active=TRUE FOR UPDATE`,[row.request_hash,session.token_hash]);
          if (!current) throw new InvalidGrantError('Authorization no longer valid');
          await conn.query(`INSERT INTO oauth_grants(id,user_id,session_hash,client_id,resource,scope,expires_at)
            SELECT ?,user_id,token_hash,?,?,?,expires_at FROM sessions WHERE token_hash=?`,[grantId,row.client_id,resource.href,SCOPE,session.token_hash]);
          await conn.query(`UPDATE oauth_authorizations SET code_hash=?,grant_id=?,approved_at=UTC_TIMESTAMP(),expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE)
            WHERE request_hash=?`,[hash(code),grantId,row.request_hash]);
        });
        callback.searchParams.set('code',code);
      }
      // The SDK checked this exact registered redirect_uri before it was saved in the request.
      res.redirect(303,callback.href);
    }));
    app.use(mcpAuthRouter({provider,issuerUrl:issuer,resourceServerUrl:resource,scopesSupported:[SCOPE],resourceName:'Brewfolio personal coffee records'}));
    // installAuth has already authenticated this website API and validated its CSRF token.
    app.post('/api/auth/mcp/revoke-all',safe(async(req,res)=>{
      const [result]=await pool.query('UPDATE oauth_grants SET revoked=TRUE WHERE user_id=? AND revoked=FALSE',[req.user.id]);
      res.json({revoked:result.affectedRows});
    }));
    app.use(createHttpApp({mode:'mysql',forIdentity:identity=>createMysqlRepository(env,readPool,identity)},
      {oauth:provider,allowedHosts:[issuer.hostname],allowedOrigins:[issuer.origin,...(env.MCP_ALLOWED_ORIGINS || '').split(',').map(s=>s.trim()).filter(Boolean)]}));
  };
  return provider;
}
module.exports = { createOAuthProvider };
