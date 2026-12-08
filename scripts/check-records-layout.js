// Dependency-free geometry checks against the real HTML/CSS and frontend code.
// Uses synthetic in-memory records; never starts the app or connects to a DB.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function findBrowser() {
  if (process.env.RECORDS_TEST_BROWSER) return process.env.RECORDS_TEST_BROWSER;
  for (const cache of [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')]) {
    if (!fs.existsSync(cache)) continue;
    for (const version of fs.readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()) {
      for (const binary of ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell']) {
        const candidate = path.join(cache, version, binary);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('No cached Chromium headless shell found. Set RECORDS_TEST_BROWSER to a local Chromium executable.');
}

function main() {
  const root = path.join(__dirname, '..');
  const browser = findBrowser();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-layout-check-'));
  try {
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    let html = read('frontend/index.html')
      .replace(/<script[^>]*src="[^"]+"[^>]*><\/script>/g, '')
      .replace(/<link[^>]*>/g, '');
    html = html.replace('</head>', () => `<style>${read('frontend/styles/tokens.css')}\n${read('frontend/auth.css')}</style></head>`);
    const stub = 'window.coffeeAuth={start(){},closePanel(){},fetch(){throw new Error("No network in layout fixture")}};';
    html = html.replace('</body>', () => `<script>${stub}</script><script>${read('frontend/journal.js')}</script><script>${read('tests/helpers/records-layout.browser.js')}</script></body>`);
    const fixture = path.join(directory, 'fixture.html');
    fs.writeFileSync(fixture, html);
    const result = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(directory, 'browser-profile')}`, '--window-size=1800,1400', '--dump-dom', '--virtual-time-budget=10000', require('node:url').pathToFileURL(fixture).href], {
      encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Browser failed to start or complete (${result.error?.code || result.signal || result.status}).\n${result.stderr || ''}`);
    }
    const match = /<pre id="breakpoint-report">([\s\S]*?)<\/pre>/.exec(result.stdout);
    if (!match) throw new Error('Browser did not produce a layout report; this is not a passing result.');
    const text = match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const report = JSON.parse(text);
    console.log(JSON.stringify(report, null, 2));
    if (report.error || !Array.isArray(report.errors) || report.errors.length) process.exitCode = 1;
    else console.log('PASS: container breakpoints, fixed control geometry, no overflow/overlap, shared table columns, and max-width.');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
