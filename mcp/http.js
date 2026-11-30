const { createMcpExpressApp } = require('@modelcontextprotocol/sdk/server/express.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { rateLimit } = require('express-rate-limit');
const { createMcpServer } = require('./server');
const { ownerForIdentity } = require('./identity');

function createHttpApp(repository, { allowedHosts = [], allowedOrigins = [], oauth, token, logger = console.error } = {}) {
  if (token) throw new Error('MCP_HTTP_TOKEN is no longer supported; real data requires per-user OAuth');
  if (repository.mode !== 'demo' && (!oauth || !(oauth.resource instanceof URL) ||
      typeof oauth.resourceMetadataUrl !== 'string' || typeof oauth.verifyAccessToken !== 'function' ||
      typeof repository.forIdentity !== 'function')) {
    throw new Error('Real MCP data requires OAuth and a per-user repository factory');
  }
  const app = createMcpExpressApp({ host: '127.0.0.1', ...(allowedHosts.length ? { allowedHosts: ['localhost', '127.0.0.1', '[::1]', ...allowedHosts] } : {}) });
  const origins = new Set(['http://localhost:6274', 'http://127.0.0.1:6274', ...allowedOrigins]);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && !origins.has(origin)) return res.status(403).json({ error: 'Origin not allowed' });
    next();
  });
  app.get('/health', (req, res) => res.json({ ok: true, service: 'brewfolio-mcp', data_source: repository.mode, fictional_demo_data: repository.mode === 'demo' }));
  app.use('/mcp', rateLimit({windowMs:60000,limit:120,standardHeaders:true,legacyHeaders:false}));
  if (repository.mode !== 'demo') {
    app.use('/mcp', requireBearerAuth({ verifier: oauth, requiredScopes: ['coffee:read'],
      expectedResource: oauth.resource, resourceMetadataUrl: oauth.resourceMetadataUrl }));
    app.use('/mcp', (req, res, next) => {
      try { ownerForIdentity(req.auth?.extra?.identity); next(); }
      catch { res.status(401).json({ error: 'invalid_token' }); }
    });
  }
  app.post('/mcp', async (req, res) => {
    let server;
    try {
      // Never mutate a shared repository's owner. Each request gets an immutable identity-bound view.
      const scoped = repository.mode === 'demo' ? repository : repository.forIdentity(req.auth.extra.identity);
      server = createMcpServer(scoped, { logger });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { server.close().catch(() => {}); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger(`[brewfolio] HTTP failed: ${error.code || error.name || 'Error'}`);
      await server?.close().catch(() => {});
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  });
  app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Stateless MCP endpoint accepts POST only.' }, id: null }));
  return app;
}
module.exports = { createHttpApp };
