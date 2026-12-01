const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const severities = ['info', 'low', 'moderate', 'high', 'critical'];

// Exit 1 means findings; exit 2 means the audit could not be completed.
function assessAudit(result) {
  if (result.error || result.signal || !Number.isInteger(result.status)) {
    return { code: 2, message: 'npm audit could not run to completion.' };
  }
  let report;
  try { report = JSON.parse(result.stdout); } catch {
    return { code: 2, message: 'npm audit did not return valid JSON.' };
  }
  const counts = report?.metadata?.vulnerabilities;
  if (report?.error || report?.auditReportVersion !== 2 ||
      !report.vulnerabilities || typeof report.vulnerabilities !== 'object' ||
      Array.isArray(report.vulnerabilities) || !counts ||
      ![...severities, 'total'].every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0) ||
      severities.reduce((sum, key) => sum + counts[key], 0) !== counts.total ||
      Object.keys(report.vulnerabilities).length !== counts.total) {
    return { code: 2, message: 'npm audit returned an error or an incomplete report.' };
  }
  if (![0, 1].includes(result.status) || (counts.total === 0 && result.status !== 0)) {
    return { code: 2, message: `npm audit failed (exit ${result.status}).` };
  }
  const summary = severities.map(key => `${key}: ${counts[key]}`).join(', ');
  return { code: counts.total > 0 ? 1 : 0, message: `Dependency vulnerabilities: ${counts.total} (${summary}).` };
}

function runAudit({ spawn = spawnSync, directory = path.join(root, '.security') } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Explicit includes keep development/optional/peer dependencies in scope even
  // when NODE_ENV=production or the caller has configured npm to omit them.
  const args = ['audit', '--json', '--audit-level=low', '--include=dev', '--include=optional', '--include=peer'];
  const npmCli = process.env.npm_execpath;
  const useNode = npmCli && fs.existsSync(npmCli) && /\.[cm]?js$/.test(npmCli);
  const result = spawn(useNode ? process.execPath : 'npm', useNode ? [npmCli, ...args] : args, {
    cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 10 * 1024 * 1024,
  });
  const reportPath = path.join(directory, 'npm-audit.json');
  fs.writeFileSync(reportPath, result.stdout || '', { mode: 0o600 });
  fs.chmodSync(reportPath, 0o600);
  const logPath = path.join(directory, 'npm-audit.log');
  fs.writeFileSync(logPath, result.stderr || '', { mode: 0o600 });
  fs.chmodSync(logPath, 0o600);
  const assessment = assessAudit(result);
  return { ...assessment, reportPath };
}

if (require.main === module) {
  try {
    const result = runAudit();
    console.log(result.message);
    console.log(`npm audit report (gitignored): ${result.reportPath}`);
    process.exitCode = result.code;
  } catch {
    console.error('Dependency audit could not run or save its report.');
    process.exitCode = 2;
  }
}

module.exports = { assessAudit, runAudit };
