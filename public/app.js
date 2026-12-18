// Client-side controller for Google Subscriptions Valuation & Utilization Dashboard.
// Strict CSP safe: DOM-node creation only, zero inline styles, zero cookies.

(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  let currentData = null;
  let toastTimer = null;

  const filters = {
    search: '',
    sub: 'all',
    category: 'all',
    status: 'all',
    tier: 'all',
    sort: 'opportunity',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function fmtMoney(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function fmtMoneyWhole(n) {
    return '$' + Math.round(Number(n || 0)).toLocaleString('en-US');
  }

  function safeExternalUrl(raw) {
    if (!raw) return null;
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    } catch {
      return null;
    }
    return null;
  }

  function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2600);
  }

  async function apiJson(url, options) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  function syncTheme() {
    const saved = localStorage.getItem('subtracker_theme') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    document.getElementById('btn-theme').textContent = saved === 'dark' ? 'Light' : 'Dark';
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem('subtracker_theme', next);
    syncTheme();
  }

  function populateFilterDropdowns(data) {
    const subSel = document.getElementById('filter-sub');
    const prevSub = subSel.value || 'all';
    clearNode(subSel);
    subSel.appendChild(new Option('All Subscriptions', 'all'));
    for (const s of data.subscriptions) {
      subSel.appendChild(new Option(s.name, s.id));
    }
    subSel.value = filters.sub || prevSub;

    const catSel = document.getElementById('filter-category');
    const prevCat = catSel.value || 'all';
    clearNode(catSel);
    catSel.appendChild(new Option('All Categories', 'all'));
    const uniqueCats = [...new Set(data.items.map((it) => it.category))].sort();
    for (const c of uniqueCats) {
      catSel.appendChild(new Option(c, c));
    }
    catSel.value = uniqueCats.includes(prevCat) ? prevCat : 'all';
  }

  function renderHeaderAndKpis(data) {
    const t = data.totals;
    document.getElementById('meta-updated').textContent = 'Updated ' + (data.meta?.last_updated_pt || '');

    const ultra = data.subscriptions.find((s) => s.id === 'google_ai_ultra');
    const ws = data.subscriptions.find((s) => s.id === 'google_workspace');
    if (ultra) document.getElementById('select-ultra-tier').value = ultra.active_tier;
    if (ws) {
      document.getElementById('select-ws-tier').value = ws.active_tier;
      document.getElementById('select-ws-billing').value =
        ws.billing_cycle === 'flexible' ? 'flexible' : 'annual';
    }

    document.getElementById('kpi-cost').textContent = fmtMoney(t.monthly_cost_usd);
    document.getElementById('kpi-cost-annual').textContent = fmtMoney(t.annual_cost_usd) + ' / yr';

    document.getElementById('kpi-smrv').textContent = fmtMoney(t.bundled_smrv_usd);
    document.getElementById('kpi-smrv-sub').textContent =
      t.max_roi_multiple.toFixed(2) + 'x max ROI (' + t.active_items_count + ' active items)';

    document.getElementById('kpi-captured').textContent = fmtMoney(t.captured_monthly_usd);
    document.getElementById('kpi-captured-sub').textContent =
      t.effective_roi_multiple.toFixed(2) +
      'x ROI \u00B7 ' +
      t.breakeven_pct.toFixed(0) +
      '% payback (' +
      t.weighted_utilization_pct.toFixed(1) +
      '% util)';
    document.getElementById('kpi-payback-bar').value = Math.round(t.breakeven_pct);

    document.getElementById('kpi-wasted').textContent = fmtMoney(t.wasted_monthly_usd);
    document.getElementById('kpi-wasted-sub').textContent =
      fmtMoney(t.annual_wasted_usd) + ' / yr (' + t.not_started_count + ' not started)';

    document.getElementById('kpi-credits').textContent = fmtMoneyWhole(t.guaranteed_one_time_unclaimed_usd);
    const condTxt =
      t.conditional_one_time_unclaimed_usd > 0
        ? ' + ' + fmtMoneyWhole(t.conditional_one_time_unclaimed_usd) + ' startup grant'
        : '';
    document.getElementById('kpi-credits-sub').textContent =
      'Guaranteed unclaimed' + condTxt + ' (' + fmtMoneyWhole(t.one_time_claimed_usd) + ' claimed)';
  }

  function renderSubStrip(data) {
    const strip = document.getElementById('sub-strip');
    clearNode(strip);

    for (const s of data.subscriptions) {
      const btn = el(
        'button',
        'sub-card' + (filters.sub === s.id ? ' sub-card-active' : '')
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        filters.sub = filters.sub === s.id ? 'all' : s.id;
        document.getElementById('filter-sub').value = filters.sub;
        renderSubStrip(currentData);
        renderItems(currentData);
      });

      const top = el('div', 'sub-card-top');
      top.appendChild(el('span', 'sub-card-title', s.name));
      const roiLabel = s.effective_roi_multiple === null ? 'Free/Promo' : s.effective_roi_multiple.toFixed(2) + 'x ROI';
      top.appendChild(el('span', 'badge badge-blue', roiLabel));
      btn.appendChild(top);

      btn.appendChild(el('div', 'sub-card-tier', s.active_tier_label + ' \u00B7 ' + s.item_count_active + ' active'));

      const m = el('div', 'sub-card-metrics');
      m.appendChild(el('span', 'kpi-green', 'Cap ' + fmtMoney(s.captured_monthly_usd)));
      m.appendChild(el('span', 'kpi-amber', 'Gap ' + fmtMoney(s.wasted_monthly_usd)));
      btn.appendChild(m);

      strip.appendChild(btn);
    }
  }

  function renderQuickWins(data) {
    const list = document.getElementById('quick-wins-list');
    clearNode(list);
    const wins = data.top_quick_wins.slice(0, 6);
    document.getElementById('quick-win-badge').textContent = wins.length + ' Priority Actions';

    if (wins.length === 0) {
      list.appendChild(el('div', 'empty-state', 'Every relevant service is maxed out or claimed!'));
      return;
    }

    for (const it of wins) {
      const row = el('div', 'qw-row');
      const top = el('div', 'qw-top');
      top.appendChild(el('span', 'qw-title', it.name));

      const right = el('div', 'qw-btns');
      right.appendChild(el('span', 'badge badge-tier-' + it.value_tier.toLowerCase(), 'Score ' + it.opportunity_score.toFixed(0)));
      if (it.urgency === 'critical') {
        right.appendChild(el('span', 'badge badge-crimson', 'URGENT'));
      }
      top.appendChild(right);
      row.appendChild(top);

      row.appendChild(el('p', 'qw-action', it.first_action));

      const foot = el('div', 'qw-foot');
      const impactParts = [];
      if (it.wasted_monthly_usd > 0) impactParts.push(fmtMoney(it.wasted_monthly_usd) + '/mo unclaimed');
      if (it.one_time_unclaimed_usd > 0) {
        impactParts.push(
          fmtMoneyWhole(it.one_time_unclaimed_usd) +
            (it.conditional_promo ? ' conditional grant' : ' 1x promo credit')
        );
      }
      foot.appendChild(el('span', 'kpi-amber', impactParts.join(' + ')));

      const btns = el('div', 'qw-btns');
      const safeHref = safeExternalUrl(it.activation_url);
      if (safeHref) {
        const link = el('a', 'btn btn-xs btn-ghost', 'Open Portal');
        link.href = safeHref;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        btns.appendChild(link);
      }
      const markBtn = el('button', 'btn btn-xs btn-primary', 'Mark Activated');
      markBtn.type = 'button';
      markBtn.addEventListener('click', () => {
        saveItemPatch(it.id, { status: 'activated', utilization_pct: 25 }, 'Marked activated: ' + it.name);
      });
      btns.appendChild(markBtn);
      foot.appendChild(btns);
      row.appendChild(foot);
      list.appendChild(row);
    }
  }

  function renderCategoryChart(data) {
    const wrap = document.getElementById('category-chart-wrap');
    clearNode(wrap);
    const cats = data.categories || [];
    if (cats.length === 0) {
      wrap.appendChild(el('div', 'empty-state', 'No active category data.'));
      return;
    }

    const maxVal = Math.max(10, ...cats.map((c) => c.bundled_smrv_usd));
    const rowH = 38;
    const width = 560;
    const labelW = 185;
    const barMaxW = 285;
    const height = cats.length * rowH + 14;

    const svg = svgEl('svg', {
      class: 'cat-svg',
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': 'Captured versus unclaimed monthly value by category',
    });

    cats.forEach((c, idx) => {
      const y = idx * rowH + 8;
      const shortCat = c.category.length > 26 ? c.category.slice(0, 25) + '\u2026' : c.category;
      svg.appendChild(svgEl('text', { x: 2, y: y + 15, class: 'svg-label' }, shortCat));

      svg.appendChild(
        svgEl('rect', {
          x: labelW,
          y: y + 3,
          width: barMaxW,
          height: 16,
          rx: 4,
          class: 'svg-track',
        })
      );

      const capW = Math.round((c.captured_monthly_usd / maxVal) * barMaxW);
      const wasteW = Math.round((c.wasted_monthly_usd / maxVal) * barMaxW);

      if (capW > 0) {
        svg.appendChild(
          svgEl('rect', {
            x: labelW,
            y: y + 3,
            width: capW,
            height: 16,
            rx: 4,
            class: 'svg-bar-cap',
          })
        );
      }
      if (wasteW > 0) {
        svg.appendChild(
          svgEl('rect', {
            x: labelW + capW,
            y: y + 3,
            width: Math.max(2, wasteW),
            height: 16,
            rx: capW > 0 ? 0 : 4,
            class: 'svg-bar-waste',
          })
        );
      }

      svg.appendChild(
        svgEl(
          'text',
          { x: labelW + barMaxW + 8, y: y + 15, class: 'svg-val' },
          `${fmtMoneyWhole(c.captured_monthly_usd)} / ${fmtMoneyWhole(c.bundled_smrv_usd)}`
        )
      );
    });

    wrap.appendChild(svg);
  }

  function filterAndSortItems(items) {
    const q = filters.search.trim().toLowerCase();
    const out = items.filter((it) => {
      if (filters.sub !== 'all' && it.subscription_id !== filters.sub) return false;
      if (filters.category !== 'all' && it.category !== filters.category) return false;
      if (filters.tier !== 'all' && it.value_tier !== filters.tier) return false;

      if (filters.status === 'not_started' && it.effective_status !== 'not_started') return false;
      if (
        filters.status === 'active_any' &&
        it.effective_status !== 'activated' &&
        it.effective_status !== 'active'
      ) {
        return false;
      }
      if (filters.status === 'maxed' && it.effective_status !== 'maxed') return false;
      if (filters.status === 'has_promo' && it.one_time_total_usd <= 0) return false;
      if (
        filters.status === 'excluded' &&
        !['not_applicable', 'tier_locked', 'deprecated'].includes(it.effective_status)
      ) {
        return false;
      }

      if (q) {
        const blob = `${it.name} ${it.category} ${it.quota_label} ${it.notes} ${it.first_action} ${it.id}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (filters.sort === 'waste') return b.wasted_monthly_usd - a.wasted_monthly_usd;
      if (filters.sort === 'smrv') return b.effective_smrv_usd - a.effective_smrv_usd;
      if (filters.sort === 'captured') return b.captured_monthly_usd - a.captured_monthly_usd;
      if (filters.sort === 'util_asc') return a.effective_utilization_pct - b.effective_utilization_pct;
      if (b.opportunity_score !== a.opportunity_score) return b.opportunity_score - a.opportunity_score;
      return b.effective_smrv_usd - a.effective_smrv_usd;
    });
    return out;
  }

  function renderItems(data) {
    const container = document.getElementById('items-list');
    clearNode(container);
    const items = filterAndSortItems(data.items);
    document.getElementById('ledger-count-label').textContent =
      `Showing ${items.length} of ${data.items.length} tracked services`;

    if (items.length === 0) {
      container.appendChild(el('div', 'empty-state', 'No services match the current filters.'));
      return;
    }

    for (const it of items) {
      const dim = !it.included_in_active_totals;
      const card = el('article', 'item-card' + (dim ? ' item-card-dim' : ''));
      card.dataset.itemId = it.id;

      // Top row
      const top = el('div', 'item-top');
      const titleBlock = el('div', 'item-title-block');
      const titleRow = el('div', 'item-title-row');
      titleRow.appendChild(el('span', 'badge badge-tier-' + it.value_tier.toLowerCase(), 'Tier ' + it.value_tier));
      titleRow.appendChild(el('span', 'item-title', it.name));
      titleRow.appendChild(el('span', 'badge badge-muted', it.category));
      if (it.family_shareable) {
        titleRow.appendChild(el('span', 'badge badge-green', 'Family Shareable'));
      }
      if (it.tier_locked) {
        titleRow.appendChild(el('span', 'badge badge-amber', 'Tier Locked'));
      }
      if (it.effective_status === 'deprecated') {
        titleRow.appendChild(el('span', 'badge badge-muted', 'Retired 2026'));
      }
      if (it.one_time_unclaimed_usd > 0) {
        titleRow.appendChild(
          el(
            'span',
            'badge badge-crimson',
            fmtMoneyWhole(it.one_time_unclaimed_usd) + (it.conditional_promo ? ' Startup Grant' : ' 1x Credit')
          )
        );
      }
      titleBlock.appendChild(titleRow);
      titleBlock.appendChild(el('div', 'item-quota', it.subscription_name + ' \u00B7 ' + it.quota_label));
      top.appendChild(titleBlock);

      // Right financial readout
      const moneyStrip = el('div', 'item-money-strip');
      const cells = [
        ['SMRV/mo', fmtMoney(it.effective_smrv_usd), 'kpi-blue'],
        ['Captured', fmtMoney(it.captured_monthly_usd), 'kpi-green'],
        ['Left/mo', fmtMoney(it.wasted_monthly_usd), 'kpi-amber'],
      ];
      for (const [k, v, cls] of cells) {
        const c = el('div', 'money-cell');
        c.appendChild(el('span', 'money-k', k));
        c.appendChild(el('span', 'money-v ' + cls, v));
        moneyStrip.appendChild(c);
      }
      top.appendChild(moneyStrip);
      card.appendChild(top);

      // Interactive Controls row
      const controls = el('div', 'item-controls');
      const lockedOrRetired = it.tier_locked || it.effective_status === 'deprecated';

      // Status selector
      const stWrap = el('label', 'ctrl-inline');
      stWrap.appendChild(el('span', '', 'Status'));
      const stSel = el('select');
      stSel.disabled = lockedOrRetired;
      const statuses = [
        ['not_started', 'Not Started'],
        ['activated', 'Activated'],
        ['active', 'Active'],
        ['maxed', 'Maxed (100%)'],
        ['not_applicable', 'N/A (Exclude)'],
      ];
      if (it.effective_status === 'tier_locked') statuses.push(['tier_locked', 'Tier Locked']);
      if (it.effective_status === 'deprecated') statuses.push(['deprecated', 'Retired']);
      for (const [val, lbl] of statuses) stSel.appendChild(new Option(lbl, val));
      stSel.value = it.effective_status;
      stSel.addEventListener('change', () => {
        saveItemPatch(it.id, { status: stSel.value }, `Updated status -> ${stSel.value}`);
      });
      stWrap.appendChild(stSel);
      controls.appendChild(stWrap);

      // Utilization slider
      const sliderWrap = el('label', 'slider-wrap ctrl-inline');
      sliderWrap.appendChild(el('span', '', 'Util'));
      const range = el('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.step = '5';
      range.value = String(Math.round(it.effective_utilization_pct));
      range.disabled = lockedOrRetired || it.effective_status === 'not_applicable';
      const pctReadout = el('span', 'pct-readout', Math.round(it.effective_utilization_pct) + '%');
      range.addEventListener('input', () => {
        pctReadout.textContent = range.value + '%';
      });
      range.addEventListener('change', () => {
        saveItemPatch(it.id, { utilization_pct: Number(range.value) }, `${it.name}: ${range.value}%`);
      });
      sliderWrap.appendChild(range);
      sliderWrap.appendChild(pctReadout);
      controls.appendChild(sliderWrap);

      // Metered quota used input (when meaningful numeric quota exists)
      if (!lockedOrRetired && Number(it.quota_amount) > 0 && it.unit !== '% use' && it.unit !== '% cap' && it.unit !== '% setup' && it.unit !== '% hardened') {
        const usedWrap = el('label', 'ctrl-inline');
        usedWrap.appendChild(el('span', '', `Used (${it.unit})`));
        const usedInp = el('input');
        usedInp.type = 'number';
        usedInp.min = '0';
        usedInp.step = 'any';
        usedInp.value = String(it.used_amount ?? 0);
        usedInp.addEventListener('change', () => {
          saveItemPatch(it.id, { used_amount: Number(usedInp.value) }, `Logged ${usedInp.value} ${it.unit}`);
        });
        usedWrap.appendChild(usedInp);
        usedWrap.appendChild(el('span', '', `/ ${it.quota_amount}`));
        controls.appendChild(usedWrap);
      }

      // One-time promo claimed input (for Ads/GCP/Startup credit items)
      if (!lockedOrRetired && it.one_time_total_usd > 0) {
        const clWrap = el('label', 'ctrl-inline');
        clWrap.appendChild(el('span', '', '1x Claimed ($)'));
        const clInp = el('input');
        clInp.type = 'number';
        clInp.min = '0';
        clInp.max = String(it.one_time_total_usd);
        clInp.step = '10';
        clInp.value = String(it.one_time_claimed_usd || 0);
        clInp.addEventListener('change', () => {
          saveItemPatch(it.id, { one_time_claimed_usd: Number(clInp.value) }, `Claimed $${clInp.value}`);
        });
        clWrap.appendChild(clInp);
        controls.appendChild(clWrap);
      }

      // SMRV override input
      if (!lockedOrRetired) {
        const smrvWrap = el('label', 'ctrl-inline');
        smrvWrap.appendChild(el('span', '', 'SMRV $/mo'));
        const smrvInp = el('input');
        smrvInp.type = 'number';
        smrvInp.min = '0';
        smrvInp.step = '1';
        smrvInp.value = String(it.effective_smrv_usd);
        smrvInp.addEventListener('change', () => {
          saveItemPatch(
            it.id,
            { custom_smrv_override: Number(smrvInp.value) },
            `Valuation override -> $${smrvInp.value}/mo`
          );
        });
        smrvWrap.appendChild(smrvInp);
        controls.appendChild(smrvWrap);
      }

      if (it.id.startsWith('custom-')) {
        const delBtn = el('button', 'btn btn-xs btn-danger', 'Delete');
        delBtn.type = 'button';
        delBtn.addEventListener('click', () => deleteItem(it.id, it.name));
        controls.appendChild(delBtn);
      }

      card.appendChild(controls);

      // Collapsible details (clean by default!)
      const det = el('details', 'item-details');
      det.appendChild(el('summary', '', 'Valuation Basis, Privacy Boundary, Activation Link & Notes'));
      const body = el('div', 'details-body');

      const lines = [
        ['Valuation Basis: ', it.smrv_basis],
        ['First Action: ', it.first_action],
        ['Privacy / Security Note: ', it.privacy_note],
      ];
      for (const [k, v] of lines) {
        if (!v) continue;
        const p = el('div', 'details-line');
        p.appendChild(el('strong', '', k));
        p.appendChild(document.createTextNode(v));
        body.appendChild(p);
      }

      const safeHref = safeExternalUrl(it.activation_url);
      if (safeHref) {
        const linkLine = el('div', 'details-line');
        linkLine.appendChild(el('strong', '', 'Official Portal: '));
        const a = el('a', '', safeHref);
        a.href = safeHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        linkLine.appendChild(a);
        body.appendChild(linkLine);
      }

      const noteForm = el('div', 'note-editor');
      const noteInp = el('input');
      noteInp.type = 'text';
      noteInp.value = it.notes || '';
      noteInp.placeholder = 'Add personal tracking note...';
      const saveNoteBtn = el('button', 'btn btn-xs btn-primary', 'Save Note');
      saveNoteBtn.type = 'button';
      saveNoteBtn.addEventListener('click', () => {
        saveItemPatch(it.id, { notes: noteInp.value }, 'Saved note');
      });
      noteForm.appendChild(noteInp);
      noteForm.appendChild(saveNoteBtn);
      body.appendChild(noteForm);

      det.appendChild(body);
      card.appendChild(det);
      container.appendChild(card);
    }
  }

  function renderAuditLog(data) {
    const list = document.getElementById('audit-log-list');
    clearNode(list);
    for (const row of data.audit_log || []) {
      const div = el('div', 'audit-row');
      div.appendChild(el('span', 'audit-ts', row.timestamp_pt));
      div.appendChild(el('span', 'badge badge-muted', row.action));
      div.appendChild(el('span', '', row.summary));
      list.appendChild(div);
    }
  }

  function renderAll(data) {
    currentData = data;
    populateFilterDropdowns(data);
    renderHeaderAndKpis(data);
    renderSubStrip(data);
    renderQuickWins(data);
    renderCategoryChart(data);
    renderItems(data);
    renderAuditLog(data);
  }

  async function saveItemPatch(itemId, patch, toastMsg) {
    try {
      const data = await apiJson('/api/items/' + encodeURIComponent(itemId), {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      renderAll(data);
      showToast(toastMsg || 'Saved');
    } catch (err) {
      showToast('Error: ' + err.message);
    }
  }

  async function deleteItem(itemId, name) {
    try {
      const data = await apiJson('/api/items/' + encodeURIComponent(itemId), {
        method: 'DELETE',
      });
      renderAll(data);
      showToast('Removed ' + name);
    } catch (err) {
      showToast('Error: ' + err.message);
    }
  }

  async function updatePlan(subId, patch, msg) {
    try {
      const data = await apiJson('/api/plans', {
        method: 'POST',
        body: JSON.stringify({ subscription_id: subId, ...patch }),
      });
      renderAll(data);
      showToast(msg);
    } catch (err) {
      showToast('Error: ' + err.message);
    }
  }

  function bindEvents() {
    document.getElementById('btn-theme').addEventListener('click', toggleTheme);

    document.getElementById('select-ultra-tier').addEventListener('change', (e) => {
      updatePlan('google_ai_ultra', { active_tier: e.target.value }, 'Updated Google AI Ultra tier');
    });
    document.getElementById('select-ws-tier').addEventListener('change', (e) => {
      updatePlan('google_workspace', { active_tier: e.target.value }, 'Updated Workspace tier');
    });
    document.getElementById('select-ws-billing').addEventListener('change', (e) => {
      updatePlan('google_workspace', { billing_cycle: e.target.value }, 'Updated Workspace billing cycle');
    });

    document.getElementById('filter-search').addEventListener('input', (e) => {
      filters.search = e.target.value;
      renderItems(currentData);
    });
    document.getElementById('filter-sub').addEventListener('change', (e) => {
      filters.sub = e.target.value;
      renderSubStrip(currentData);
      renderItems(currentData);
    });
    document.getElementById('filter-category').addEventListener('change', (e) => {
      filters.category = e.target.value;
      renderItems(currentData);
    });
    document.getElementById('filter-status').addEventListener('change', (e) => {
      filters.status = e.target.value;
      renderItems(currentData);
    });
    document.getElementById('filter-tier').addEventListener('change', (e) => {
      filters.tier = e.target.value;
      renderItems(currentData);
    });
    document.getElementById('filter-sort').addEventListener('change', (e) => {
      filters.sort = e.target.value;
      renderItems(currentData);
    });

    const modal = document.getElementById('add-modal');
    document.getElementById('btn-add-item').addEventListener('click', () => modal.showModal());
    document.getElementById('btn-close-modal').addEventListener('click', () => modal.close());
    document.getElementById('btn-cancel-modal').addEventListener('click', () => modal.close());

    document.getElementById('add-item-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById('add-name').value.trim(),
        subscription_id: document.getElementById('add-sub').value,
        standalone_monthly_usd: Number(document.getElementById('add-smrv').value || 0),
        item_monthly_cost_usd: Number(document.getElementById('add-cost').value || 0),
        one_time_promo_usd: Number(document.getElementById('add-promo').value || 0),
        utilization_pct: Number(document.getElementById('add-util').value || 0),
        category: document.getElementById('add-category').value.trim() || 'Custom Tools & SaaS',
        value_tier: document.getElementById('add-tier').value,
        activation_url: document.getElementById('add-url').value.trim(),
        notes: document.getElementById('add-notes').value.trim(),
        first_action: document.getElementById('add-notes').value.trim() || 'Track monthly usage.',
      };
      try {
        const res = await apiJson('/api/items', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        modal.close();
        document.getElementById('add-item-form').reset();
        renderAll(res.dashboard);
        showToast('Added ' + res.created.name);
      } catch (err) {
        showToast('Error: ' + err.message);
      }
    });
  }

  async function init() {
    syncTheme();
    bindEvents();
    try {
      const data = await apiJson('/api/dashboard');
      renderAll(data);
    } catch (err) {
      showToast('Failed to load dashboard: ' + err.message);
    }
  }

  init();
})();
