const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assessAudit, runAudit } = require('../scripts/dependency-audit');

function response(counts = {}, status = 0) {
  const vulnerabilities = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, ...counts };
  vulnerabilities.total = Object.values(vulnerabilities).reduce((sum, count) => sum + count, 0);
  return {
    status, stdout: JSON.stringify({ auditReportVersion: 2,
      vulnerabilities: Object.fromEntries(Array.from({ length: vulnerabilities.total }, (_, i) => [`package-${i}`, {}])),
      metadata: { vulnerabilities } }),
  };
}

test('dependency audit only accepts a complete clean report with a successful exit', () => {
  assert.equal(assessAudit(response()).code, 0);
  assert.equal(assessAudit(response({}, 1)).code, 2);
  assert.equal(assessAudit(response({}, 2)).code, 2);
  assert.equal(assessAudit({ ...response(), signal: 'SIGTERM' }).code, 2);
  assert.equal(assessAudit({ error: new Error('ENOENT') }).code, 2);
});

test('dependency audit blocks every vulnerability severity, even when npm exits zero', () => {
  for (const severity of ['info', 'low', 'moderate', 'high', 'critical']) {
    for (const status of [0, 1]) assert.equal(assessAudit(response({ [severity]: 1 }, status)).code, 1);
  }
});

test('dependency audit rejects registry errors, invalid JSON and incomplete reports', () => {
  for (const stdout of ['', 'not JSON', '{}', 'null', JSON.stringify({ error: { code: 'ENOAUDIT' } })]) {
    assert.equal(assessAudit({ status: 0, stdout }).code, 2);
  }
  for (const mutate of [
    r => { delete r.metadata.vulnerabilities.low; },
    r => { r.metadata.vulnerabilities.total = 1; },
    r => { r.metadata.vulnerabilities.low = -1; },
    r => { r.vulnerabilities.fake = {}; },
    r => { r.error = { code: 'EAI_AGAIN' }; },
    r => { r.auditReportVersion = 3; },
  ]) {
    const parsed = JSON.parse(response().stdout);
    mutate(parsed);
    assert.equal(assessAudit({ status: 0, stdout: JSON.stringify(parsed) }).code, 2);
  }
});

test('dependency audit includes all dependency groups and overwrites stale reports on failure', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-dependency-audit-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let calls = 0;
  const spawn = (_command, args, options) => {
    assert.ok(args.includes('--include=dev'));
    assert.ok(args.includes('--include=optional'));
    assert.ok(args.includes('--include=peer'));
    assert.ok(args.includes('--audit-level=low'));
    assert.ok(!options.shell);
    return calls++ === 0 ? response() : { status: 1, stdout: '{"error":{"code":"ENOTFOUND"}}', stderr: 'network unavailable' };
  };
  assert.equal(runAudit({ directory, spawn }).code, 0);
  assert.equal(runAudit({ directory, spawn }).code, 2);
  const report = path.join(directory, 'npm-audit.json');
  assert.equal(JSON.parse(fs.readFileSync(report, 'utf8')).error.code, 'ENOTFOUND');
  assert.equal(fs.statSync(report).mode & 0o777, 0o600);
});
