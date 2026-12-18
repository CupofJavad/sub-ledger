# `sub-ledger`

> **Audit what your Google AI Ultra, Google Workspace & SaaS stack *actually* pays back — locally, with zero dependencies and zero telemetry.**

[![CI](https://github.com/CupofJavad/sub-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/CupofJavad/sub-ledger/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-22c55e?style=flat-square)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8?style=flat-square)](./LICENSE)
[![Sponsor @CupofJavad](https://img.shields.io/badge/Sponsor-%40CupofJavad-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/CupofJavad)

Most subscription trackers want your bank login, ship 400 npm packages, and phone home to an analytics backend.

**`sub-ledger`** runs strictly on `127.0.0.1` using the **Node.js standard library alone** (`"dependencies": {}`), ships with a pre-built **44-item valuation ledger** (Google AI Ultra 20x / 5x, Google Workspace Business Starter / Standard / Plus, Google Growth & Cloud promo credits, plus unlimited custom SaaS entries), and surfaces exact monthly ROI, unclaimed credits, and actionable waste in seconds.

---

## Quick Start (No `npm install` Required)

Requires **Node.js 20+**.

```bash
git clone https://github.com/CupofJavad/sub-ledger.git
cd sub-ledger

# 1. Instant terminal audit (zero network calls)
node tracker.mjs summary

# 2. Launch the local-only web dashboard on http://127.0.0.1:4319
node tracker.mjs serve

# 3. Run the 7-part valuation + security test suite
npm test
```

---

## What It Tracks & Calculates

- **Exact Standalone Market Replacement Value (SMRV):** Breaks bundled subscriptions into individual metered/per-seat benefits so you see `captured_monthly_usd` vs. `wasted_monthly_usd` (`captured + wasted === active bundled SMRV`).
- **Live Tier Simulation:** Switch between **Google AI Ultra 20x / 5x** and **Workspace Business Starter / Standard / Plus** (annual or flexible) to immediately see which perks lock/unlock and whether downgrading saves money.
- **Metered Quota Math:** Log partial usage (e.g., GCP GenAI credits, Colab GPU units, storage TB) and auto-compute utilization and payback multiples.
- **One-Time Credit Radar:** Separates **guaranteed unclaimed promo credits** from conditional startup grants so high-value credits don't quietly expire.
- **Custom SaaS Entries & Clean Exports:** Add any external subscription (`Vercel`, `GitHub`, `Proton`, etc.) via CLI or UI, and export snapshots to CSV or Markdown (`export-csv` / `export-md`).

---

## CLI Reference

```bash
node tracker.mjs summary
node tracker.mjs serve --port 4319
node tracker.mjs log <item-id> --used 60 --note "Monthly API credit run"
node tracker.mjs add --name "Fastmail" --value 5 --cost 5 --pct 100
node tracker.mjs export-csv --out ./exports/snapshot.csv
node tracker.mjs export-md  --out ./exports/report.md
```

---

## Hostile-Environment Security Guarantees

Every commit is gated in CI by `tests/verify_tracker.mjs`, which enforces:

1. **Zero npm dependencies** — `package.json` `"dependencies": {}` (pure Node.js stdlib).
2. **Loopback-only binding** — listens exclusively on `127.0.0.1`.
3. **Strict Content-Security-Policy** — `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'`.
4. **Zero unsafe DOM sinks** — static audit blocks `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, inline `<script>`/`<style>`, `on*` handlers, and external CDN URLs.
5. **Cross-site write defense** — rejects cross-site `POST`/`DELETE` (`Sec-Fetch-Site: cross-site` → HTTP `403`), enforces `X-Frame-Options: DENY`, and sets **zero cookies**.
6. **Zero telemetry / zero secrets** — your personal `data/subscriptions.json` never leaves your machine.

---

## Support Independent Zero-Tracker Software

Did `sub-ledger` catch a forgotten $20/mo subscription or unlock an unclaimed credit?

Consider buying back a slice of that savings via **[GitHub Sponsors (@CupofJavad)](https://github.com/sponsors/CupofJavad)** — it keeps tools like `sub-ledger`, [Digital Drop Spot](https://www.digitaldropspot.com), and [Reflection](https://www.digitaldropspot.com/reflection) **100% ad-free, tracker-free, and open**.
