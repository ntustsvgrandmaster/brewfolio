const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const audit = process.argv.includes('--audit');
const directory = path.join(root, '.security');
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const report = path.join(directory, audit ? 'semgrep-audit.json' : 'semgrep.json');
const env = {
  ...process.env,
  SEMGREP_ENABLE_VERSION_CHECK: '0',
  SEMGREP_LOG_FILE: path.join(directory, 'semgrep.log'),
  SEMGREP_SETTINGS_FILE: path.join(directory, 'settings.yml'),
  SEMGREP_VERSION_CACHE_PATH: path.join(directory, 'version-cache'),
};
// Homebrew's OCaml launcher needs a readable CA file in restricted macOS sessions.
if (process.platform === 'darwin' && !env.SSL_CERT_FILE && fs.existsSync('/etc/ssl/cert.pem')) env.SSL_CERT_FILE = '/etc/ssl/cert.pem';
const args = [
  'scan', '--config', 'p/default', '--config', 'p/secrets', '--config', '.semgrep-rules/security.yml',
  '--metrics=off', '--disable-version-check', '--strict', '--error', '--json', '--output', report,
  ...(audit ? ['--disable-nosem'] : []), '.',
];
const result = spawnSync('semgrep', args, { cwd: root, env, stdio: 'inherit' });
if (result.error) {
  console.error('Cannot run Semgrep. Install it first and ensure semgrep is on PATH.');
  process.exit(2);
}
console.log(`Semgrep report: ${report}`);
process.exit(result.status ?? 2);
