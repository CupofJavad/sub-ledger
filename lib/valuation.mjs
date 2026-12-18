// Pure valuation, tier-resolution, ROI, and opportunity-ranking engine.
// Zero external dependencies. Deterministic math suitable for CLI, HTTP API, and unit tests.

export const VALID_STATUSES = [
  'not_started',
  'activated',
  'active',
  'maxed',
  'not_applicable',
  'deprecated',
];

const TIER_WEIGHT = { S: 100, A: 75, B: 45, C: 20 };
const URGENCY_MULTIPLIER = { critical: 1.5, high: 1.25, medium: 1.0, low: 0.85 };

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function clamp(n, min, max) {
  const num = Number(n);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function formatPT(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.dayPeriod} PT`;
}

export function getSubscriptionCost(sub) {
  const tier = sub.tiers?.[sub.active_tier];
  if (!tier) return 0;
  const seats = Math.max(1, Number(sub.seats || 1));
  const unitCost =
    sub.billing_cycle === 'flexible' && typeof tier.flex_monthly_cost_usd === 'number'
      ? tier.flex_monthly_cost_usd
      : Number(tier.monthly_cost_usd || 0);
  return round2(unitCost * seats);
}

export function resolveItemForPlan(rawItem, subMap) {
  const sub = subMap.get(rawItem.subscription_id);
  const activeTierKey = sub?.active_tier || '';
  const activeTier = sub?.tiers?.[activeTierKey];
  const minTier = sub?.tiers?.[rawItem.tier_min];

  // Apply tier-specific overrides (e.g., 5x Ultra or Business Starter/Plus variations)
  const override = rawItem.tier_overrides?.[activeTierKey] || {};
  const item = { ...rawItem, ...override };

  const tierLocked = Boolean(
    activeTier &&
      minTier &&
      typeof activeTier.rank === 'number' &&
      typeof minTier.rank === 'number' &&
      activeTier.rank < minTier.rank &&
      !rawItem.tier_overrides?.[activeTierKey]
  );

  const effectiveStatus = tierLocked ? 'tier_locked' : item.status;
  const smrv =
    item.custom_smrv_override !== undefined && item.custom_smrv_override !== null
      ? Math.max(0, Number(item.custom_smrv_override))
      : Math.max(0, Number(item.standalone_monthly_usd || 0));

  const isExcludedFromActive =
    effectiveStatus === 'deprecated' ||
    effectiveStatus === 'tier_locked' ||
    effectiveStatus === 'not_applicable';

  const utilPct =
    effectiveStatus === 'maxed'
      ? 100
      : effectiveStatus === 'not_started' || isExcludedFromActive
      ? 0
      : clamp(item.utilization_pct ?? 0, 0, 100);

  const capturedMonthly = isExcludedFromActive ? 0 : round2((smrv * utilPct) / 100);
  const wastedMonthly = isExcludedFromActive ? 0 : round2(smrv - capturedMonthly);

  const oneTimeTotal = isExcludedFromActive ? 0 : Math.max(0, Number(item.one_time_promo_usd || 0));
  const oneTimeClaimed = isExcludedFromActive
    ? 0
    : clamp(item.one_time_claimed_usd || 0, 0, oneTimeTotal);
  const oneTimeUnclaimed = round2(Math.max(0, oneTimeTotal - oneTimeClaimed));

  // Lucrative Opportunity Score (0..100): ranks actionable money left on the table
  // 55% actionable monthly waste (normalized vs $200 cap)
  // 25% urgent unclaimed one-time credits (normalized vs $500 cap, scaled by urgency; conditional grants weighted 0.45x)
  // 20% value-tier strategic weight (S/A/B/C)
  let opportunityScore = 0;
  if (!isExcludedFromActive && (wastedMonthly > 0 || oneTimeUnclaimed > 0)) {
    const monthlyComponent = Math.min(1, wastedMonthly / 200) * 55;
    const urgencyMult = URGENCY_MULTIPLIER[item.urgency] || 1.0;
    const condMult = item.conditional_promo ? 0.45 : 1.0;
    const promoComponent = Math.min(1, (oneTimeUnclaimed * urgencyMult * condMult) / 500) * 25;
    const tierComponent = ((TIER_WEIGHT[item.value_tier] || 20) / 100) * 20;
    opportunityScore = round2(Math.min(100, monthlyComponent + promoComponent + tierComponent));
  }

  return {
    ...item,
    subscription_name: sub?.name || rawItem.subscription_id,
    active_tier: activeTierKey,
    tier_locked: tierLocked,
    effective_status: effectiveStatus,
    effective_smrv_usd: round2(smrv),
    effective_utilization_pct: round2(utilPct),
    captured_monthly_usd: capturedMonthly,
    wasted_monthly_usd: wastedMonthly,
    one_time_total_usd: round2(oneTimeTotal),
    one_time_claimed_usd: round2(oneTimeClaimed),
    one_time_unclaimed_usd: oneTimeUnclaimed,
    opportunity_score: opportunityScore,
    included_in_active_totals: !isExcludedFromActive,
  };
}

export function evaluateLedger(ledger) {
  const subscriptions = ledger.subscriptions || [];
  const subMap = new Map(subscriptions.map((s) => [s.id, s]));
  const items = (ledger.items || []).map((raw) => resolveItemForPlan(raw, subMap));

  const subSummaries = subscriptions.map((sub) => {
    const subItems = items.filter((it) => it.subscription_id === sub.id);
    const activeItems = subItems.filter((it) => it.included_in_active_totals);
    const customItemCosts = subItems.reduce(
      (sum, it) => sum + (it.included_in_active_totals ? Number(it.item_monthly_cost_usd || 0) : 0),
      0
    );
    const monthlyCost = round2(getSubscriptionCost(sub) + customItemCosts);
    const bundledSmrv = round2(activeItems.reduce((s, it) => s + it.effective_smrv_usd, 0));
    const captured = round2(activeItems.reduce((s, it) => s + it.captured_monthly_usd, 0));
    const wasted = round2(activeItems.reduce((s, it) => s + it.wasted_monthly_usd, 0));
    const guaranteedOneTimeAvail = round2(
      activeItems
        .filter((it) => !it.conditional_promo)
        .reduce((s, it) => s + it.one_time_unclaimed_usd, 0)
    );
    const conditionalOneTimeAvail = round2(
      activeItems
        .filter((it) => it.conditional_promo)
        .reduce((s, it) => s + it.one_time_unclaimed_usd, 0)
    );
    const oneTimeClaimed = round2(activeItems.reduce((s, it) => s + it.one_time_claimed_usd, 0));
    const weightedUtilPct = bundledSmrv > 0 ? round2((captured / bundledSmrv) * 100) : 0;
    const roiMultiple = monthlyCost > 0 ? round2(captured / monthlyCost) : null;
    const maxRoiMultiple = monthlyCost > 0 ? round2(bundledSmrv / monthlyCost) : null;
    const breakevenPct = monthlyCost > 0 ? round2(Math.min(100, (captured / monthlyCost) * 100)) : 100;
    const netSurplus = round2(captured - monthlyCost);

    return {
      id: sub.id,
      name: sub.name,
      active_tier: sub.active_tier,
      active_tier_label: sub.tiers?.[sub.active_tier]?.label || sub.active_tier,
      billing_cycle: sub.billing_cycle || 'monthly',
      seats: sub.seats || 1,
      tiers: sub.tiers || {},
      account_scope: sub.account_scope || '',
      privacy_boundary: sub.privacy_boundary || '',
      monthly_cost_usd: monthlyCost,
      annual_cost_usd: round2(monthlyCost * 12),
      item_count_total: subItems.length,
      item_count_active: activeItems.length,
      item_count_not_started: activeItems.filter((it) => it.effective_status === 'not_started').length,
      item_count_tier_locked: subItems.filter((it) => it.tier_locked).length,
      item_count_na: subItems.filter((it) => it.effective_status === 'not_applicable').length,
      bundled_smrv_usd: bundledSmrv,
      captured_monthly_usd: captured,
      wasted_monthly_usd: wasted,
      net_surplus_monthly_usd: netSurplus,
      weighted_utilization_pct: weightedUtilPct,
      effective_roi_multiple: roiMultiple,
      max_roi_multiple: maxRoiMultiple,
      breakeven_pct: breakevenPct,
      guaranteed_one_time_unclaimed_usd: guaranteedOneTimeAvail,
      conditional_one_time_unclaimed_usd: conditionalOneTimeAvail,
      one_time_claimed_usd: oneTimeClaimed,
    };
  });

  // Grand totals across all subscriptions
  const totalCost = round2(subSummaries.reduce((s, x) => s + x.monthly_cost_usd, 0));
  const totalBundledSmrv = round2(subSummaries.reduce((s, x) => s + x.bundled_smrv_usd, 0));
  const totalCaptured = round2(subSummaries.reduce((s, x) => s + x.captured_monthly_usd, 0));
  const totalWasted = round2(subSummaries.reduce((s, x) => s + x.wasted_monthly_usd, 0));
  const totalGuaranteedOneTimeUnclaimed = round2(
    subSummaries.reduce((s, x) => s + x.guaranteed_one_time_unclaimed_usd, 0)
  );
  const totalConditionalOneTimeUnclaimed = round2(
    subSummaries.reduce((s, x) => s + x.conditional_one_time_unclaimed_usd, 0)
  );
  const totalOneTimeClaimed = round2(subSummaries.reduce((s, x) => s + x.one_time_claimed_usd, 0));

  const totals = {
    monthly_cost_usd: totalCost,
    annual_cost_usd: round2(totalCost * 12),
    bundled_smrv_usd: totalBundledSmrv,
    annual_bundled_smrv_usd: round2(totalBundledSmrv * 12),
    captured_monthly_usd: totalCaptured,
    annual_captured_usd: round2(totalCaptured * 12),
    wasted_monthly_usd: totalWasted,
    annual_wasted_usd: round2(totalWasted * 12),
    net_surplus_monthly_usd: round2(totalCaptured - totalCost),
    weighted_utilization_pct: totalBundledSmrv > 0 ? round2((totalCaptured / totalBundledSmrv) * 100) : 0,
    effective_roi_multiple: totalCost > 0 ? round2(totalCaptured / totalCost) : 0,
    max_roi_multiple: totalCost > 0 ? round2(totalBundledSmrv / totalCost) : 0,
    breakeven_pct: totalCost > 0 ? round2(Math.min(100, (totalCaptured / totalCost) * 100)) : 100,
    guaranteed_one_time_unclaimed_usd: totalGuaranteedOneTimeUnclaimed,
    conditional_one_time_unclaimed_usd: totalConditionalOneTimeUnclaimed,
    one_time_claimed_usd: totalOneTimeClaimed,
    active_items_count: items.filter((i) => i.included_in_active_totals).length,
    total_items_count: items.length,
    not_started_count: items.filter((i) => i.effective_status === 'not_started').length,
  };

  // Category breakdown for bar charts
  const catMap = new Map();
  for (const it of items) {
    if (!it.included_in_active_totals) continue;
    const cur = catMap.get(it.category) || {
      category: it.category,
      bundled_smrv_usd: 0,
      captured_monthly_usd: 0,
      wasted_monthly_usd: 0,
      one_time_unclaimed_usd: 0,
      count: 0,
    };
    cur.bundled_smrv_usd = round2(cur.bundled_smrv_usd + it.effective_smrv_usd);
    cur.captured_monthly_usd = round2(cur.captured_monthly_usd + it.captured_monthly_usd);
    cur.wasted_monthly_usd = round2(cur.wasted_monthly_usd + it.wasted_monthly_usd);
    cur.one_time_unclaimed_usd = round2(cur.one_time_unclaimed_usd + it.one_time_unclaimed_usd);
    cur.count += 1;
    catMap.set(it.category, cur);
  }
  const categories = [...catMap.values()].sort(
    (a, b) => b.bundled_smrv_usd - a.bundled_smrv_usd
  );

  // Top Quick Wins ranked by opportunity score -> wasted monthly -> one-time unclaimed
  const topQuickWins = items
    .filter((it) => it.included_in_active_totals && it.opportunity_score > 0)
    .sort((a, b) => {
      if (b.opportunity_score !== a.opportunity_score) {
        return b.opportunity_score - a.opportunity_score;
      }
      if (b.wasted_monthly_usd !== a.wasted_monthly_usd) {
        return b.wasted_monthly_usd - a.wasted_monthly_usd;
      }
      return b.one_time_unclaimed_usd - a.one_time_unclaimed_usd;
    })
    .slice(0, 8);

  return {
    meta: ledger.meta,
    totals,
    subscriptions: subSummaries,
    categories,
    top_quick_wins: topQuickWins,
    items,
    audit_log: (ledger.audit_log || []).slice(-30).reverse(),
  };
}
