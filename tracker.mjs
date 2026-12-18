#!/usr/bin/env node
// Google Subscriptions Valuation & Utilization Tracker (CLI + Loopback Web Dashboard)
// Zero external dependencies. Loopback-only (127.0.0.1), strict CSP, zero cookies, zero secrets.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateLedger } from './lib/valuation.mjs';
import {
  addCustomItem,
  deleteCustomItem,
  exportCsv,
  exportMarkdown,
  loadLedger,
  saveLedger,
  updateItemInLedger,
  updateSubscriptionPlan,
} from './lib/store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_PATH = path.join(__dirname, 'data', 'subscriptions.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const EXPORTS_DIR = path.join(__dirname, 'exports');

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(tok);
    }
  }
  return { pos, flags };
}

function money(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function printSummary(ledger) {
  const view = evaluateLedger(ledger);
  const t = view.totals;
  console.log('========================================================================');
  console.log(' GOOGLE SUBSCRIPTIONS VALUATION & UTILIZATION TRACKER');
  console.log('========================================================================');
  console.log(` Last Updated (PT) : ${view.meta.last_updated_pt}`);
  console.log(` Total Spend       : ${money(t.monthly_cost_usd)}/mo (${money(t.annual_cost_usd)}/yr)`);
  console.log(` Active Bundled Val: ${money(t.bundled_smrv_usd)}/mo (${money(t.annual_bundled_smrv_usd)}/yr | max ${t.max_roi_multiple.toFixed(2)}x)`);
  console.log(` Value Captured    : ${money(t.captured_monthly_usd)}/mo (${t.weighted_utilization_pct.toFixed(1)}% weighted | ${t.effective_roi_multiple.toFixed(2)}x ROI | ${t.breakeven_pct.toFixed(1)}% payback)`);
  console.log(` Left on Table     : ${money(t.wasted_monthly_usd)}/mo (${money(t.annual_wasted_usd)}/yr actionable gap)`);
  console.log(` One-Time Credits  : ${money(t.guaranteed_one_time_unclaimed_usd)} guaranteed unclaimed (+${money(t.conditional_one_time_unclaimed_usd)} conditional startup grant) | ${money(t.one_time_claimed_usd)} claimed`);
  console.log(` Tracked Services  : ${t.active_items_count} active (${t.not_started_count} not started) / ${t.total_items_count} total`);
  console.log('------------------------------------------------------------------------');
  console.log(' SUBSCRIPTION BREAKDOWN');
  for (const s of view.subscriptions) {
    const roi = s.effective_roi_multiple === null ? 'Free/Promo' : `${s.effective_roi_multiple.toFixed(2)}x`;
    console.log(
      `  - ${s.name} [${s.active_tier_label}]\n` +
        `      Cost: ${money(s.monthly_cost_usd)}/mo | SMRV: ${money(s.bundled_smrv_usd)}/mo | Captured: ${money(s.captured_monthly_usd)}/mo | Waste: ${money(s.wasted_monthly_usd)}/mo | ROI: ${roi}`
    );
  }
  console.log('------------------------------------------------------------------------');
  console.log(' TOP 6 LUCRATIVE QUICK WINS');
  view.top_quick_wins.slice(0, 6).forEach((it, idx) => {
    const promo = it.one_time_unclaimed_usd > 0 ? ` + ${money(it.one_time_unclaimed_usd)} 1x` : '';
    console.log(
      `  ${idx + 1}. [Score ${it.opportunity_score.toFixed(1)} | Tier ${it.value_tier}] ${it.name}`
    );
    console.log(
      `       ID: ${it.id} | Gap: ${money(it.wasted_monthly_usd)}/mo${promo} | Status: ${it.effective_status}`
    );
  });
  console.log('========================================================================');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > 262144) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function isLocalHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const host = hostHeader.split(':')[0].toLowerCase();
  return host === '127.0.0.1' || host === 'localhost';
}

export function createServer(dataPath = DEFAULT_DATA_PATH) {
  return http.createServer(async (req, res) => {
    try {
      if (!isLocalHostHeader(req.headers.host)) {
        sendJson(res, 403, { error: 'Forbidden Host header (loopback only)' });
        return;
      }

      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsed.pathname;

      // Cross-site write protection
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const fetchSite = req.headers['sec-fetch-site'];
        if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
          sendJson(res, 403, { error: 'Cross-site write blocked' });
          return;
        }
      }

      // API routes
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, loopback_only: true });
        return;
      }

      if (pathname === '/api/dashboard' && req.method === 'GET') {
        const ledger = loadLedger(dataPath);
        sendJson(res, 200, evaluateLedger(ledger));
        return;
      }

      if (pathname === '/api/export.csv' && req.method === 'GET') {
        const ledger = loadLedger(dataPath);
        const csv = exportCsv(ledger);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="google-subscriptions-utilization.csv"',
          'Content-Length': Buffer.byteLength(csv),
        });
        res.end(csv);
        return;
      }

      if (pathname === '/api/export.md' && req.method === 'GET') {
        const ledger = loadLedger(dataPath);
        const md = exportMarkdown(ledger);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="google-subscriptions-utilization.md"',
          'Content-Length': Buffer.byteLength(md),
        });
        res.end(md);
        return;
      }

      if (pathname === '/api/plans' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ledger = loadLedger(dataPath);
        updateSubscriptionPlan(ledger, body.subscription_id, body);
        saveLedger(dataPath, ledger);
        sendJson(res, 200, evaluateLedger(ledger));
        return;
      }

      if (pathname === '/api/items' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ledger = loadLedger(dataPath);
        const created = addCustomItem(ledger, body);
        saveLedger(dataPath, ledger);
        sendJson(res, 201, { created, dashboard: evaluateLedger(ledger) });
        return;
      }

      const itemMatch = pathname.match(/^\/api\/items\/([a-zA-Z0-9_-]+)$/);
      if (itemMatch && req.method === 'POST') {
        const itemId = itemMatch[1];
        const body = await readJsonBody(req);
        const ledger = loadLedger(dataPath);
        updateItemInLedger(ledger, itemId, body);
        saveLedger(dataPath, ledger);
        sendJson(res, 200, evaluateLedger(ledger));
        return;
      }

      if (itemMatch && req.method === 'DELETE') {
        const itemId = itemMatch[1];
        const ledger = loadLedger(dataPath);
        deleteCustomItem(ledger, itemId);
        saveLedger(dataPath, ledger);
        sendJson(res, 200, evaluateLedger(ledger));
        return;
      }

      // Static files (whitelist only)
      const staticMap = {
        '/': 'index.html',
        '/index.html': 'index.html',
        '/styles.css': 'styles.css',
        '/app.js': 'app.js',
      };
      const fileName = staticMap[pathname];
      if (fileName && (req.method === 'GET' || req.method === 'HEAD')) {
        const fullPath = path.join(PUBLIC_DIR, fileName);
        const ext = path.extname(fullPath);
        const content = fs.readFileSync(fullPath);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': content.length,
        });
        res.end(req.method === 'HEAD' ? undefined : content);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Bad request' });
    }
  });
}

function printHelp() {
  console.log(`Usage: node tracker.mjs <command> [options]

Commands:
  summary                                Show executive KPI & ROI summary
  top-waste [--limit 10]                 List top unclaimed monthly/promo opportunities
  list [--sub <id>] [--status <st>]      List all tracked items with IDs
  log <item-id> [options]                Update an item's utilization/status/notes
      --status <not_started|activated|active|maxed|not_applicable>
      --pct <0..100>                     Direct utilization percentage
      --used <number>                    Metered quota used (auto-calculates %)
      --smrv <usd|default>               Override standalone monthly value
      --promo <usd>                      Update one-time promo credit value
      --claimed <usd>                    Log claimed one-time credit dollars
      --note "text"                      Update item note
  set-plan [options]                     Switch active tiers/billing/seats
      --ultra <ultra_20x|ultra_5x>
      --workspace <business_starter|business_standard|business_plus>
      --billing <annual|flexible>
      --seats <1..300>
  add --name "Tool" --value <usd/mo>     Add any custom tool or subscription
      [--cost <usd/mo>] [--promo <usd>] [--sub custom_external] [--category "..."]
      [--tier S|A|B|C] [--pct <0..100>] [--url "https://..."] [--note "..."]
  export-csv [--out <path>]              Export ledger snapshot to CSV
  export-md [--out <path>]               Export valuation report snapshot to Markdown
  serve [--port 8765]                    Start local 127.0.0.1 interactive dashboard

Global Options:
  --data <path>                          Use alternate JSON ledger file`);
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] || 'summary';
  const dataPath = flags.data ? path.resolve(String(flags.data)) : DEFAULT_DATA_PATH;

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'summary') {
    printSummary(loadLedger(dataPath));
    return;
  }

  if (cmd === 'top-waste') {
    const limit = Math.max(1, Number(flags.limit || 10));
    const view = evaluateLedger(loadLedger(dataPath));
    console.log(`TOP ${limit} LUCRATIVE OPPORTUNITIES (Ranked by Opportunity Score)`);
    view.top_quick_wins.slice(0, limit).forEach((it, i) => {
      console.log(
        `${String(i + 1).padStart(2, ' ')}. [${it.opportunity_score.toFixed(1)}] ${it.name} (${it.id})\n` +
          `    Unclaimed: ${money(it.wasted_monthly_usd)}/mo | 1x Credit: ${money(it.one_time_unclaimed_usd)} | Action: ${it.first_action}`
      );
    });
    return;
  }

  if (cmd === 'list') {
    const view = evaluateLedger(loadLedger(dataPath));
    const filtered = view.items.filter((it) => {
      if (flags.sub && it.subscription_id !== flags.sub) return false;
      if (flags.status && it.effective_status !== flags.status) return false;
      return true;
    });
    for (const it of filtered) {
      console.log(
        `${it.id.padEnd(36)} | ${it.effective_status.padEnd(14)} | ${String(it.effective_utilization_pct + '%').padStart(5)} | SMRV ${money(it.effective_smrv_usd).padStart(7)} | Cap ${money(it.captured_monthly_usd).padStart(7)} | ${it.name}`
      );
    }
    console.log(`Total listed: ${filtered.length}`);
    return;
  }

  if (cmd === 'log') {
    const itemId = pos[1];
    if (!itemId) throw new Error('Usage: node tracker.mjs log <item-id> [--status ...] [--pct ...]');
    const ledger = loadLedger(dataPath);
    const patch = {};
    if (flags.status !== undefined) patch.status = String(flags.status);
    if (flags.pct !== undefined) patch.utilization_pct = Number(flags.pct);
    if (flags.used !== undefined) patch.used_amount = Number(flags.used);
    if (flags.smrv !== undefined) {
      patch.custom_smrv_override = flags.smrv === 'default' ? null : Number(flags.smrv);
    }
    if (flags.promo !== undefined) patch.one_time_promo_usd = Number(flags.promo);
    if (flags.claimed !== undefined) patch.one_time_claimed_usd = Number(flags.claimed);
    if (flags.note !== undefined) patch.notes = String(flags.note);
    const updated = updateItemInLedger(ledger, itemId, patch);
    saveLedger(dataPath, ledger);
    console.log(`Updated ${updated.id}: status=${updated.status}, util=${updated.utilization_pct}%, used=${updated.used_amount}`);
    return;
  }

  if (cmd === 'set-plan') {
    const ledger = loadLedger(dataPath);
    if (flags.ultra) {
      updateSubscriptionPlan(ledger, 'google_ai_ultra', { active_tier: String(flags.ultra) });
    }
    if (flags.workspace || flags.billing || flags.seats) {
      const wsPatch = {};
      if (flags.workspace) wsPatch.active_tier = String(flags.workspace);
      if (flags.billing) wsPatch.billing_cycle = String(flags.billing);
      if (flags.seats) wsPatch.seats = Number(flags.seats);
      updateSubscriptionPlan(ledger, 'google_workspace', wsPatch);
    }
    saveLedger(dataPath, ledger);
    printSummary(ledger);
    return;
  }

  if (cmd === 'add') {
    const ledger = loadLedger(dataPath);
    const item = addCustomItem(ledger, {
      name: flags.name,
      subscription_id: flags.sub || 'custom_external',
      standalone_monthly_usd: flags.value !== undefined ? Number(flags.value) : 0,
      item_monthly_cost_usd: flags.cost !== undefined ? Number(flags.cost) : 0,
      one_time_promo_usd: flags.promo !== undefined ? Number(flags.promo) : 0,
      category: flags.category || 'Custom Tools & SaaS',
      value_tier: flags.tier || 'B',
      utilization_pct: flags.pct !== undefined ? Number(flags.pct) : 0,
      activation_url: flags.url || '',
      notes: flags.note || '',
    });
    saveLedger(dataPath, ledger);
    console.log(`Added custom item: ${item.id} (${item.name})`);
    return;
  }

  if (cmd === 'export-csv') {
    const ledger = loadLedger(dataPath);
    const outPath = flags.out
      ? path.resolve(String(flags.out))
      : path.join(EXPORTS_DIR, 'utilization_snapshot.csv');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, exportCsv(ledger), 'utf8');
    console.log(`Wrote CSV snapshot -> ${outPath}`);
    return;
  }

  if (cmd === 'export-md') {
    const ledger = loadLedger(dataPath);
    const outPath = flags.out
      ? path.resolve(String(flags.out))
      : path.join(EXPORTS_DIR, 'utilization_report.md');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, exportMarkdown(ledger), 'utf8');
    console.log(`Wrote Markdown snapshot -> ${outPath}`);
    return;
  }

  if (cmd === 'serve') {
    const port = Math.max(1024, Math.min(65535, Number(flags.port || 8765)));
    const server = createServer(dataPath);
    server.listen(port, '127.0.0.1', () => {
      console.log(`Google Subscriptions Valuation Dashboard listening at http://127.0.0.1:${port}`);
      console.log(`Ledger: ${dataPath}`);
      console.log('Loopback-only (127.0.0.1) | Strict CSP | Zero cookies | Press Ctrl+C to stop.');
    });
    return;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'node tracker.mjs help'.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  });
}
