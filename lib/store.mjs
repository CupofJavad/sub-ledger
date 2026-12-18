// Atomic JSON ledger storage, safe mutations, and CSV / Markdown exporters.
// Zero external dependencies.

import fs from 'node:fs';
import path from 'node:path';
import {
  VALID_STATUSES,
  clamp,
  evaluateLedger,
  formatPT,
  round2,
} from './valuation.mjs';

export function loadLedger(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

export function saveLedger(filePath, ledger) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  ledger.meta = ledger.meta || {};
  ledger.meta.last_updated_pt = formatPT();
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function appendAudit(ledger, action, targetId, summary) {
  ledger.audit_log = ledger.audit_log || [];
  ledger.audit_log.push({
    timestamp_pt: formatPT(),
    action,
    target_id: targetId,
    summary,
  });
  if (ledger.audit_log.length > 250) {
    ledger.audit_log = ledger.audit_log.slice(-250);
  }
}

export function updateItemInLedger(ledger, itemId, patch) {
  const idx = (ledger.items || []).findIndex((it) => it.id === itemId);
  if (idx === -1) {
    throw new Error(`Item not found: ${itemId}`);
  }
  const item = ledger.items[idx];
  const changes = [];

  if (patch.status !== undefined) {
    if (!VALID_STATUSES.includes(patch.status)) {
      throw new Error(`Invalid status '${patch.status}'. Allowed: ${VALID_STATUSES.join(', ')}`);
    }
    if (item.status !== patch.status) {
      changes.push(`status ${item.status}->${patch.status}`);
      item.status = patch.status;
    }
    if (patch.status === 'not_started' || patch.status === 'not_applicable') {
      item.utilization_pct = 0;
      if (patch.used_amount === undefined) item.used_amount = 0;
    } else if (patch.status === 'maxed') {
      item.utilization_pct = 100;
      if (patch.used_amount === undefined && Number(item.quota_amount) > 0) {
        item.used_amount = Number(item.quota_amount);
      }
    } else if (
      (patch.status === 'activated' || patch.status === 'active') &&
      patch.utilization_pct === undefined &&
      patch.used_amount === undefined &&
      Number(item.utilization_pct || 0) === 0
    ) {
      item.utilization_pct = patch.status === 'activated' ? 25 : 60;
    }
  }

  if (patch.used_amount !== undefined && patch.used_amount !== null && patch.used_amount !== '') {
    const used = Math.max(0, Number(patch.used_amount));
    if (!Number.isFinite(used)) throw new Error('used_amount must be a finite number');
    item.used_amount = round2(used);
    if (patch.utilization_pct === undefined && Number(item.quota_amount) > 0) {
      item.utilization_pct = round2(clamp((used / Number(item.quota_amount)) * 100, 0, 100));
      if (item.utilization_pct === 0 && item.status !== 'not_applicable') {
        item.status = 'not_started';
      } else if (item.utilization_pct >= 100) {
        item.status = 'maxed';
      } else if (item.status === 'not_started' || item.status === 'maxed') {
        item.status = 'active';
      }
    }
    changes.push(`used=${item.used_amount} ${item.unit || ''}`.trim());
  }

  if (patch.utilization_pct !== undefined && patch.utilization_pct !== null && patch.utilization_pct !== '') {
    const pct = round2(clamp(Number(patch.utilization_pct), 0, 100));
    item.utilization_pct = pct;
    if (patch.status === undefined && item.status !== 'not_applicable' && item.status !== 'deprecated') {
      if (pct === 0) item.status = 'not_started';
      else if (pct >= 100) item.status = 'maxed';
      else if (item.status === 'not_started' || item.status === 'maxed') item.status = 'active';
    }
    changes.push(`util=${pct}%`);
  }

  if (patch.custom_smrv_override !== undefined) {
    if (patch.custom_smrv_override === null || patch.custom_smrv_override === '') {
      delete item.custom_smrv_override;
      changes.push('smrv=default');
    } else {
      const val = Math.max(0, Number(patch.custom_smrv_override));
      if (!Number.isFinite(val)) throw new Error('custom_smrv_override must be numeric');
      item.custom_smrv_override = round2(val);
      changes.push(`smrv=$${item.custom_smrv_override}/mo`);
    }
  }

  if (patch.one_time_promo_usd !== undefined && patch.one_time_promo_usd !== '') {
    const val = Math.max(0, Number(patch.one_time_promo_usd));
    if (!Number.isFinite(val)) throw new Error('one_time_promo_usd must be numeric');
    item.one_time_promo_usd = round2(val);
    changes.push(`promo=$${item.one_time_promo_usd}`);
  }

  if (patch.one_time_claimed_usd !== undefined && patch.one_time_claimed_usd !== '') {
    const val = clamp(Number(patch.one_time_claimed_usd), 0, Number(item.one_time_promo_usd || 0));
    item.one_time_claimed_usd = round2(val);
    changes.push(`claimed=$${item.one_time_claimed_usd}`);
  }

  if (patch.notes !== undefined) {
    const nextNotes = String(patch.notes).slice(0, 600);
    if (nextNotes !== item.notes) {
      item.notes = nextNotes;
      changes.push('notes updated');
    }
  }

  item.last_updated_pt = formatPT();
  if (changes.length > 0) {
    appendAudit(ledger, 'update_item', item.id, `${item.name}: ${changes.join(', ')}`);
  }
  return item;
}

export function updateSubscriptionPlan(ledger, subId, patch) {
  const sub = (ledger.subscriptions || []).find((s) => s.id === subId);
  if (!sub) throw new Error(`Subscription not found: ${subId}`);
  const changes = [];

  if (patch.active_tier !== undefined) {
    if (!sub.tiers?.[patch.active_tier]) {
      throw new Error(
        `Invalid tier '${patch.active_tier}' for ${subId}. Allowed: ${Object.keys(sub.tiers || {}).join(', ')}`
      );
    }
    if (sub.active_tier !== patch.active_tier) {
      changes.push(`tier ${sub.active_tier}->${patch.active_tier}`);
      sub.active_tier = patch.active_tier;
    }
  }

  if (patch.billing_cycle !== undefined) {
    const allowed = ['annual', 'flexible', 'monthly'];
    if (!allowed.includes(patch.billing_cycle)) {
      throw new Error(`Invalid billing_cycle '${patch.billing_cycle}'`);
    }
    if (sub.billing_cycle !== patch.billing_cycle) {
      changes.push(`billing ${sub.billing_cycle}->${patch.billing_cycle}`);
      sub.billing_cycle = patch.billing_cycle;
    }
  }

  if (patch.seats !== undefined) {
    const seats = Math.max(1, Math.min(300, Math.floor(Number(patch.seats))));
    if (!Number.isFinite(seats)) throw new Error('seats must be a valid integer');
    if ((sub.seats || 1) !== seats) {
      changes.push(`seats ${sub.seats || 1}->${seats}`);
      sub.seats = seats;
    }
  }

  if (changes.length > 0) {
    appendAudit(ledger, 'update_plan', sub.id, `${sub.name}: ${changes.join(', ')}`);
  }
  return sub;
}

export function addCustomItem(ledger, input) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Item name is required');

  const subscriptionId = String(input.subscription_id || 'custom_external').trim();
  const sub = (ledger.subscriptions || []).find((s) => s.id === subscriptionId);
  if (!sub) throw new Error(`Unknown subscription_id: ${subscriptionId}`);

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  let id = `custom-${slug || 'tool'}`;
  let suffix = 2;
  while ((ledger.items || []).some((it) => it.id === id)) {
    id = `custom-${slug || 'tool'}-${suffix++}`;
  }

  const smrv = Math.max(0, Number(input.standalone_monthly_usd || 0));
  const itemCost = Math.max(0, Number(input.item_monthly_cost_usd || 0));
  const promo = Math.max(0, Number(input.one_time_promo_usd || 0));
  const utilPct = clamp(Number(input.utilization_pct ?? 0), 0, 100);
  const status = VALID_STATUSES.includes(input.status)
    ? input.status
    : utilPct >= 100
    ? 'maxed'
    : utilPct > 0
    ? 'active'
    : 'not_started';
  const tier = ['S', 'A', 'B', 'C'].includes(input.value_tier) ? input.value_tier : 'B';

  const newItem = {
    id,
    name,
    subscription_id: subscriptionId,
    tier_min: Object.keys(sub.tiers || {})[0] || 'custom',
    category: String(input.category || 'Custom Tools & SaaS').trim(),
    value_tier: tier,
    standalone_monthly_usd: round2(smrv),
    item_monthly_cost_usd: round2(itemCost),
    smrv_basis: String(input.smrv_basis || 'User-defined standalone market replacement valuation.').trim(),
    one_time_promo_usd: round2(promo),
    one_time_claimed_usd: 0,
    conditional_promo: Boolean(input.conditional_promo),
    urgency: ['critical', 'high', 'medium', 'low'].includes(input.urgency) ? input.urgency : 'medium',
    status,
    utilization_pct: round2(utilPct),
    used_amount: round2(Number(input.used_amount || 0)),
    quota_amount: round2(Number(input.quota_amount || 100)),
    unit: String(input.unit || '% use').trim(),
    quota_label: String(input.quota_label || 'User-added tool / subscription').trim(),
    family_shareable: Boolean(input.family_shareable),
    privacy_note: String(input.privacy_note || '').trim(),
    activation_url: String(input.activation_url || '').trim(),
    first_action: String(input.first_action || 'Configure and log monthly utilization.').trim(),
    notes: String(input.notes || '').trim(),
    last_updated_pt: formatPT(),
  };

  ledger.items.push(newItem);
  appendAudit(
    ledger,
    'add_item',
    newItem.id,
    `Added ${newItem.name} (SMRV $${newItem.standalone_monthly_usd}/mo, cost $${newItem.item_monthly_cost_usd}/mo)`
  );
  return newItem;
}

export function deleteCustomItem(ledger, itemId) {
  if (!String(itemId || '').startsWith('custom-')) {
    throw new Error('Only user-added custom-* items can be deleted; set built-in items to not_applicable instead.');
  }
  const idx = (ledger.items || []).findIndex((it) => it.id === itemId);
  if (idx === -1) throw new Error(`Item not found: ${itemId}`);
  const [removed] = ledger.items.splice(idx, 1);
  appendAudit(ledger, 'delete_item', removed.id, `Removed custom item ${removed.name}`);
  return removed;
}

function csvEscape(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportCsv(ledger) {
  const view = evaluateLedger(ledger);
  const headers = [
    'id',
    'subscription',
    'name',
    'category',
    'tier',
    'status',
    'utilization_pct',
    'smrv_monthly_usd',
    'captured_monthly_usd',
    'wasted_monthly_usd',
    'one_time_promo_usd',
    'one_time_claimed_usd',
    'one_time_unclaimed_usd',
    'opportunity_score',
    'quota_label',
    'family_shareable',
    'activation_url',
    'notes',
  ];
  const lines = [headers.join(',')];
  for (const it of view.items) {
    lines.push(
      [
        it.id,
        it.subscription_name,
        it.name,
        it.category,
        it.value_tier,
        it.effective_status,
        it.effective_utilization_pct,
        it.effective_smrv_usd.toFixed(2),
        it.captured_monthly_usd.toFixed(2),
        it.wasted_monthly_usd.toFixed(2),
        it.one_time_total_usd.toFixed(2),
        it.one_time_claimed_usd.toFixed(2),
        it.one_time_unclaimed_usd.toFixed(2),
        it.opportunity_score.toFixed(1),
        it.quota_label,
        it.family_shareable ? 'yes' : 'no',
        it.activation_url,
        it.notes,
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return lines.join('\n') + '\n';
}

export function exportMarkdown(ledger) {
  const view = evaluateLedger(ledger);
  const t = view.totals;
  const lines = [
    '# Google Subscriptions Valuation & Utilization Snapshot',
    '',
    `- **Generated:** ${formatPT()}`,
    `- **Total Monthly Cost:** $${t.monthly_cost_usd.toFixed(2)}/mo ($${t.annual_cost_usd.toFixed(2)}/yr)`,
    `- **Active Bundled Market Value (SMRV):** $${t.bundled_smrv_usd.toFixed(2)}/mo ($${t.annual_bundled_smrv_usd.toFixed(2)}/yr)`,
    `- **Captured Value:** $${t.captured_monthly_usd.toFixed(2)}/mo (${t.weighted_utilization_pct.toFixed(1)}% weighted utilization | **${t.effective_roi_multiple.toFixed(2)}x ROI** | ${t.breakeven_pct.toFixed(1)}% payback coverage)`,
    `- **Actionable Monthly Left on Table:** $${t.wasted_monthly_usd.toFixed(2)}/mo ($${t.annual_wasted_usd.toFixed(2)}/yr)`,
    `- **Unclaimed Guaranteed One-Time Credits:** $${t.guaranteed_one_time_unclaimed_usd.toFixed(2)} (plus $${t.conditional_one_time_unclaimed_usd.toFixed(2)} conditional startup grant)`,
    '',
    '## Subscription Rollup',
    '',
    '| Subscription | Active Plan | Monthly Cost | Bundled SMRV | Captured/mo | Left on Table/mo | ROI | Unclaimed Credits |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
  ];

  for (const s of view.subscriptions) {
    const roi = s.effective_roi_multiple === null ? 'Free/Promo' : `${s.effective_roi_multiple.toFixed(2)}x`;
    const credits = `$${s.guaranteed_one_time_unclaimed_usd.toFixed(0)}${
      s.conditional_one_time_unclaimed_usd > 0
        ? ` (+$${s.conditional_one_time_unclaimed_usd.toFixed(0)} cond.)`
        : ''
    }`;
    lines.push(
      `| ${s.name} | ${s.active_tier_label} | $${s.monthly_cost_usd.toFixed(2)} | $${s.bundled_smrv_usd.toFixed(2)} | $${s.captured_monthly_usd.toFixed(2)} | $${s.wasted_monthly_usd.toFixed(2)} | ${roi} | ${credits} |`
    );
  }

  lines.push('', '## Top Lucrative Quick Wins', '', '| Rank | Service | Subscription | Score | Unclaimed/mo | One-Time Credit | Next Action |', '|---:|---|---|---:|---:|---:|---|');
  view.top_quick_wins.forEach((it, i) => {
    lines.push(
      `| ${i + 1} | ${it.name} | ${it.subscription_name} | ${it.opportunity_score.toFixed(1)} | $${it.wasted_monthly_usd.toFixed(2)} | $${it.one_time_unclaimed_usd.toFixed(0)} | ${it.first_action} |`
    );
  });

  lines.push('', '## Full Itemized Service Ledger', '', '| Service | Subscription | Tier | Status | Util % | SMRV/mo | Captured/mo | Unclaimed/mo | One-Time |', '|---|---|---|---|---:|---:|---:|---:|---:|');
  for (const it of view.items) {
    lines.push(
      `| ${it.name} | ${it.subscription_name} | ${it.value_tier} | ${it.effective_status} | ${it.effective_utilization_pct.toFixed(0)}% | $${it.effective_smrv_usd.toFixed(2)} | $${it.captured_monthly_usd.toFixed(2)} | $${it.wasted_monthly_usd.toFixed(2)} | $${it.one_time_unclaimed_usd.toFixed(0)} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}
