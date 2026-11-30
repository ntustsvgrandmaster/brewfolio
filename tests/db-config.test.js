const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { databaseConfig } = require('../backend/db-config');

test('TiDB Cloud 拒絕未開啟 TLS 或拼錯的 TLS 設定', () => {
  const cloud = { DB_HOST: 'gateway01.ap-northeast-1.prod.aws.tidbcloud.com' };
  for (const DB_SSL of [undefined, '', 'false', 'treu', '0']) {
    assert.throws(() => databaseConfig({ ...cloud, DB_SSL }), /DB_SSL/);
  }
  const config = databaseConfig({ ...cloud, DB_SSL: 'true' });
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.ssl.verifyIdentity, true);
  assert.equal(config.ssl.minVersion, 'TLSv1.2');
});

test('CA 路徑無效時直接失敗，不退回未驗證連線', () => {
  const DB_SSL_CA = path.join(__dirname, 'missing-ca.pem');
  assert.throws(() => databaseConfig({ DB_SSL: 'true', DB_SSL_CA }), { code: 'ENOENT' });
  for (const DB_SSL of [undefined, 'false']) {
    assert.throws(() => databaseConfig({ DB_SSL, DB_SSL_CA }), /DB_SSL_CA requires DB_SSL=true/);
  }
});

test('本地 MySQL 保留預設連線方式，TLS 不接受 private key 或關閉驗證的環境變數', () => {
  assert.equal(databaseConfig({}).ssl, undefined);
  const { ssl } = databaseConfig({
    DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false', DB_PRIVATE_KEY: 'unused-test-value',
  });
  assert.equal(ssl.rejectUnauthorized, true);
  assert.equal(ssl.verifyIdentity, true);
  assert.equal(ssl.key, undefined);
});
