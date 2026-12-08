const transientConnectionCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_SERVER_SHUTDOWN',
]);

// Retry only startup/transport failures, never authentication, SQL or capability errors.
async function waitForTestDatabase(attempt, {
  timeoutMs = 60000, now = Date.now,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    try { return await attempt(); }
    catch (error) {
      if (!transientConnectionCodes.has(error.code) || now() >= deadline) throw error;
      await wait(Math.min(500, Math.max(0, deadline - now())));
    }
  }
}
module.exports = { waitForTestDatabase };
