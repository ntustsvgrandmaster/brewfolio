const fs = require('node:fs');

function databaseConfig(env = process.env) {
  const config = {
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'coffee',
    connectTimeout: 10000,
  };
  const sslMode = env.DB_SSL?.trim().toLowerCase();
  if (sslMode && !['true', 'false'].includes(sslMode)) {
    throw new Error('DB_SSL must be true or false');
  }
  if (sslMode === 'false' && env.DB_SSL_CA) {
    throw new Error('DB_SSL_CA requires DB_SSL=true');
  }
  // TiDB Cloud connections must never silently fall back to plaintext.
  if (config.host.toLowerCase().endsWith('.tidbcloud.com') && sslMode !== 'true') {
    throw new Error('TiDB Cloud requires DB_SSL=true');
  }
  if (sslMode === 'true') {
    config.ssl = {
      rejectUnauthorized: true,
      verifyIdentity: true,
      minVersion: 'TLSv1.2',
      ...(env.DB_SSL_CA ? { ca: fs.readFileSync(env.DB_SSL_CA) } : {}),
    };
  } else if (env.DB_SSL_CA) {
    throw new Error('DB_SSL_CA requires DB_SSL=true');
  }
  return config;
}

module.exports = { databaseConfig };
