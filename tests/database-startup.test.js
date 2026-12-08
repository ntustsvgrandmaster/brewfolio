const { test } = require('node:test');
const assert = require('node:assert/strict');
const { waitForTestDatabase } = require('../scripts/helpers/wait-for-test-database');

test('測試 DB 啟動時可重試 Docker 握手斷線及暫時拒絕連線', async () => {
  const errors = ['PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'ECONNREFUSED'];
  let calls = 0, elapsed = 0;
  const ready = { version: 'real-fixture-result' };
  const result = await waitForTestDatabase(async () => {
    const code = errors[calls++];
    if (code) throw Object.assign(new Error('Starting'), { code });
    return ready;
  }, { now: () => elapsed, wait: async ms => { elapsed += ms; } });
  assert.equal(result, ready); assert.equal(calls, 4); assert.equal(elapsed, 1500);
});

test('啟動等待有期限，保留最後錯誤；認證及 SQL 錯誤不重試', async () => {
  let elapsed = 0, calls = 0;
  await assert.rejects(waitForTestDatabase(async () => {
    calls++; throw Object.assign(new Error('Disconnected'), { code: 'PROTOCOL_CONNECTION_LOST' });
  }, { timeoutMs: 1000, now: () => elapsed, wait: async ms => { elapsed += ms; } }), { code: 'PROTOCOL_CONNECTION_LOST' });
  assert.equal(calls, 3);
  for (const code of ['ER_ACCESS_DENIED_ERROR', 'ER_PARSE_ERROR', 'ER_UNKNOWN_SYSTEM_VARIABLE']) {
    calls = 0;
    await assert.rejects(waitForTestDatabase(async () => {
      calls++; throw Object.assign(new Error('Not transient'), { code });
    }, { wait: async () => assert.fail('must not retry') }), { code });
    assert.equal(calls, 1);
  }
});
