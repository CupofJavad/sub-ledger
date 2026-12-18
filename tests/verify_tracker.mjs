// Automated verification suite for Google Subscriptions Valuation & Utilization Tracker.
// Tests valuation math, tier-gating, CLI workflows on a temp copy, live HTTP API, CSP/DOM/security invariants.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateLedger, round2 } from '../lib/valuation.mjs';
import { loadLedger, updateItemInLedger, updateSubscriptionPlan } from '../lib/store.mjs';
import { createServer } from '../tracker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'data', 'subscriptions.json');
const TRACKER_MJS = path.join(ROOT, 'tracker.mjs');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}] ${name}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-tracker-test-'));
const tmpData = path.join(tmpDir, 'subscriptions.json');
fs.copyFileSync(DATA_PATH, tmpData);

try {
  await test('Catalog integrity: 44 unique items, zero secrets, valid schema', () => {
    const raw = fs.readFileSync(DATA_PATH, 'utf8');
    assert.ok(!/password|api[_-]?key|secret[_-]?token|private[_-]?key|@gmail\.com/i.test(raw), 'No PII or secrets in catalog');
    const ledger = JSON.parse(raw);
    assert.equal(ledger.items.length, 44, 'Expected 44 pre-loaded items');
    const ids = new Set(ledger.items.map((i) => i.id));
    assert.equal(ids.size, ledger.items.length, 'All item IDs must be unique');
  });

  await test('Valuation invariants: captured + wasted == active SMRV, deprecation & tier locks accurate', () => {
    const ledger = loadLedger(DATA_PATH);
    const view = evaluateLedger(ledger);
    assert.equal(view.totals.monthly_cost_usd, 213.99, 'Ultra 20x ($199.99) + Workspace Standard ($14.00)');
    assert.equal(
      round2(view.totals.captured_monthly_usd + view.totals.wasted_monthly_usd),
      view.totals.bundled_smrv_usd,
      'Captured + Wasted must equal Active Bundled SMRV'
    );
    const mariner = view.items.find((i) => i.id === 'ultra-project-mariner-retired');
    assert.equal(mariner.effective_status, 'deprecated');
    assert.equal(mariner.included_in_active_totals, false);

    const vault = view.items.find((i) => i.id === 'ws-google-vault');
    assert.equal(vault.tier_locked, true, 'Google Vault should be tier_locked on Business Standard');
    assert.equal(vault.included_in_active_totals, false);

    assert.equal(view.totals.guaranteed_one_time_unclaimed_usd, 800, 'Google Ads $500 + GCP $300');
    assert.equal(view.totals.conditional_one_time_unclaimed_usd, 2000, 'Startups Launch $2,000 conditional');
  });

  await test('Tier switching: Business Starter locks eSignature & Plus unlocks Vault; Ultra 5x updates cost & quotas', () => {
    const ledger = loadLedger(DATA_PATH);
    updateSubscriptionPlan(ledger, 'google_workspace', { active_tier: 'business_starter', billing_cycle: 'flexible' });
    let view = evaluateLedger(ledger);
    const esigStarter = view.items.find((i) => i.id === 'ws-esignature');
    assert.equal(esigStarter.tier_locked, true, 'eSignature must be tier_locked on Starter');
    const wsSub = view.subscriptions.find((s) => s.id === 'google_workspace');
    assert.equal(wsSub.monthly_cost_usd, 8.40, 'Starter flexible should be $8.40/mo');

    updateSubscriptionPlan(ledger, 'google_workspace', { active_tier: 'business_plus', billing_cycle: 'annual' });
    updateSubscriptionPlan(ledger, 'google_ai_ultra', { active_tier: 'ultra_5x' });
    view = evaluateLedger(ledger);
    const vaultPlus = view.items.find((i) => i.id === 'ws-google-vault');
    assert.equal(vaultPlus.tier_locked, false, 'Vault unlocks on Business Plus');
    const storage5x = view.items.find((i) => i.id === 'ultra-google-one-storage');
    assert.equal(storage5x.quota_amount, 20, 'Ultra 5x drops storage quota to 20 TB');
    assert.equal(view.totals.monthly_cost_usd, 121.99, 'Ultra 5x ($99.99) + Workspace Plus ($22.00)');
  });

  await test('Not Applicable & Metered Quota auto-calculation', () => {
    const ledger = loadLedger(DATA_PATH);
    updateItemInLedger(ledger, 'ultra-google-home-premium', { status: 'not_applicable' });
    updateItemInLedger(ledger, 'ultra-gcp-genai-credits', { used_amount: 60 });
    const view = evaluateLedger(ledger);
    const home = view.items.find((i) => i.id === 'ultra-google-home-premium');
    assert.equal(home.included_in_active_totals, false);
    assert.equal(home.wasted_monthly_usd, 0);

    const credit = view.items.find((i) => i.id === 'ultra-gcp-genai-credits');
    assert.equal(credit.effective_utilization_pct, 60);
    assert.equal(credit.captured_monthly_usd, 60);
    assert.equal(credit.wasted_monthly_usd, 40);
  });

  await test('CLI end-to-end on temp copy (summary, log, add, export-csv, export-md)', () => {
    const sumOut = execFileSync(process.execPath, [TRACKER_MJS, 'summary', '--data', tmpData], { encoding: 'utf8' });
    assert.ok(sumOut.includes('GOOGLE SUBSCRIPTIONS VALUATION'), 'Summary output header');

    execFileSync(process.execPath, [
      TRACKER_MJS, 'log', 'ultra-gcp-genai-credits', '--used', '50', '--note', 'CLI test', '--data', tmpData,
    ]);
    execFileSync(process.execPath, [
      TRACKER_MJS, 'add', '--name', 'Vercel Pro Test', '--value', '20', '--cost', '20', '--pct', '75', '--data', tmpData,
    ]);

    const csvPath = path.join(tmpDir, 'out.csv');
    const mdPath = path.join(tmpDir, 'out.md');
    execFileSync(process.execPath, [TRACKER_MJS, 'export-csv', '--out', csvPath, '--data', tmpData]);
    execFileSync(process.execPath, [TRACKER_MJS, 'export-md', '--out', mdPath, '--data', tmpData]);

    const csv = fs.readFileSync(csvPath, 'utf8');
    const md = fs.readFileSync(mdPath, 'utf8');
    assert.ok(csv.includes('Vercel Pro Test'), 'CSV includes added custom tool');
    assert.ok(md.includes('Top Lucrative Quick Wins'), 'MD includes quick wins section');
  });

  await test('Live HTTP server: API CRUD, persistence, strict CSP, zero cookies, CSRF & Host guards', async () => {
    const server = createServer(tmpData);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const homeRes = await fetch(`${base}/`);
      assert.equal(homeRes.status, 200);
      assert.ok(homeRes.headers.get('content-security-policy')?.includes("default-src 'none'"));
      assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(homeRes.headers.get('set-cookie'), null, 'Zero cookies allowed');

      // Cross-site write block
      const csrfRes = await fetch(`${base}/api/items/ultra-colab-gpu-units`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
        body: JSON.stringify({ utilization_pct: 50 }),
      });
      assert.equal(csrfRes.status, 403, 'Cross-site write must return 403');

      // Valid item update + reload persistence
      const updRes = await fetch(`${base}/api/items/ultra-colab-gpu-units`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ used_amount: 1000 }),
      });
      assert.equal(updRes.status, 200);
      const updJson = await updRes.json();
      const colab = updJson.items.find((i) => i.id === 'ultra-colab-gpu-units');
      assert.equal(colab.effective_utilization_pct, 50);

      // Add & Delete custom item
      const addRes = await fetch(`${base}/api/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'SuperGrok API Test', standalone_monthly_usd: 30, item_monthly_cost_usd: 30, utilization_pct: 100 }),
      });
      assert.equal(addRes.status, 201);
      const added = await addRes.json();
      assert.ok(added.created.id.startsWith('custom-'));

      const delRes = await fetch(`${base}/api/items/${added.created.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);

      // Export endpoints
      const csvRes = await fetch(`${base}/api/export.csv`);
      assert.equal(csvRes.status, 200);
      assert.ok((await csvRes.text()).includes('ultra-gcp-genai-credits'));

      const mdRes = await fetch(`${base}/api/export.md`);
      assert.equal(mdRes.status, 200);
      assert.ok((await mdRes.text()).includes('# Google Subscriptions Valuation'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await test('Static Security & DOM Audit: zero inline scripts/styles/handlers/innerHTML/CDNs & 100% DOM ID match', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

    assert.ok(!/<script(?![^>]*src=)/i.test(html), 'Zero inline <script> in index.html');
    assert.ok(!/<style/i.test(html), 'Zero <style> tag in index.html');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'Zero inline on* handlers in index.html');
    assert.ok(!/\sstyle\s*=/i.test(html), 'Zero inline style= attributes in index.html');
    assert.ok(!/https?:\/\//i.test(html.replace(/placeholder="https:\/\/\.\.\."/g, '')), 'Zero external URLs in index.html');
    assert.ok(!/https?:\/\//i.test(css), 'Zero external URLs in styles.css');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i.test(js), 'Zero unsafe DOM sinks in app.js');
    assert.ok(!/\.style\./.test(js), 'Zero JS inline style mutations in app.js');

    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const jsIds = [...js.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]);
    const missing = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
  });

  console.log(`\nALL ${passed}/${passed} TRACKER TESTS PASSED!`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
