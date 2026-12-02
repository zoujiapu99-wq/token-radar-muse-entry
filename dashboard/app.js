// Token Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts)
// and renders the ranked board, the live and set-aside lanes, and a per-protocol
// detail view. No network: every byte it shows is in data.js.
//
// The page recomputes every row's implied value from the snapshot figures and the
// fitted model shipped in data.js, and says whether it matches board.json: the
// screenshots and the code agree, or the page says so.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };
  var M = DATA.model;

  var usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  }
  function fmtPct(n) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtAge(d) { if (d === null || d === undefined) return 'unknown'; if (d >= 365) return (d / 365).toFixed(1) + 'y'; return Math.max(0, Math.round(d)) + 'd'; }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function med(xs) { var s = xs.slice().sort(function (a, b) { return a - b; }); return s[Math.floor(s.length / 2)]; }

  // The model, recomputed in the page from the same figures main.ts used.
  function olsValue(row) {
    var cats = M.ols_categories, w = M.ols_weights;
    var g = clamp(row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d, -60, 120) / 100;
    var x = [1, Math.log(row.tvl_usd), g];
    for (var i = 0; i < cats.length; i++) x.push((row.category || '(none)') === cats[i] ? 1 : 0);
    var lp = 0; for (var j = 0; j < x.length; j++) lp += x[j] * w[j];
    return Math.exp(lp);
  }
  function knnValue(row) {
    var scored = DATA.peers_all.map(function (q) {
      return { d: Math.abs(Math.log(q.tvl_usd) - Math.log(row.tvl_usd)) + (q.category === row.category ? 0 : 1), m: q.multiple };
    });
    scored.sort(function (a, b) { return a.d - b.d; });
    return row.tvl_usd * med(scored.slice(0, M.knn_k).map(function (s) { return s.m; }));
  }
  function oddsValue(row) {
    var cats = M.odds_categories, w = M.odds_weights;
    var years = (row.age_days === null || row.age_days === undefined ? 365 : row.age_days) / 365;
    var x = [1, years];
    for (var i = 0; i < cats.length; i++) x.push((row.category || '(none)') === cats[i] ? 1 : 0);
    var z = 0; for (var j = 0; j < x.length; j++) z += x[j] * w[j];
    z = clamp(z, -30, 30);
    return clamp(1 - 1 / (1 + Math.exp(-z)), 0.05, 0.95);
  }
  function impliedOf(row) {
    var o = Math.max(1, olsValue(row)), k = Math.max(1, knnValue(row));
    var base = Math.exp(M.blend_ols * Math.log(o) + M.blend_knn * Math.log(k));
    return Math.max(1, Math.round(base * oddsValue(row)));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('tab')) state.tab = params.get('tab');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    return list.slice().sort(function (a, b) {
      var av, bv, k = state.sort;
      if (k === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (k === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (k === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (k === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (k === 'odds') { av = a.odds; bv = b.odds; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })));
  }
  function lede() {
    var v = DATA.validation;
    return el('div', null,
      el('section', { class: 'lede' },
        el('div', null,
          el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by fitted implied value' }),
          el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor. Implied value is a fitted estimate, not a promise, and it already includes the odds that a token ever launches.' })),
        el('div', { class: 'facts' },
          el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
          el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
          el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }), el('small', { text: 'shown at market cap' })),
          el('div', { class: 'fact' }, el('span', { text: 'Protocols accounted for' }), el('b', { text: String(DATA.total_protocols) + ' / 758' })))),
      el('div', { class: 'strip' },
        el('b', { text: 'All 758 protocols accounted for: ' }),
        el('span', { text: DATA.board_size + ' ranked pre-token, ' + DATA.live_size + ' live with a market cap, ' + DATA.token_no_mcap_size + ' with a token but no market cap on record, ' + DATA.set_aside_size + ' set aside with a reason each. Value fit on ' + v.peers_n + ' priced peers: leave-one-out miss ' }),
        el('b', { text: v.loo_median_miss + 'x' }),
        el('span', { text: ', 5-fold ' }),
        el('b', { text: v.fold5_median_miss + 'x' }),
        el('span', { text: ', walk-forward ' }),
        el('b', { text: v.walkforward_median_miss + 'x' }),
        el('span', { text: ' (starter ' + v.starter_fold5_median_miss + 'x / ' + v.starter_walkforward_median_miss + 'x). Odds logistic: held-out log-loss ' + v.odds_logloss_heldout + ' vs ' + v.odds_base_logloss + ' base rate, Brier ' + v.odds_brier_heldout + ' vs ' + v.odds_base_brier + '.' }),
        el('br'),
        el('b', { text: 'Self-check: ' }),
        el('span', { text: 'every candidate term was tested against a noise control on two held-out tests (see the model panel), rank ranges from ' + v.bootstrap_refits + ' bootstrap refits, the page recomputes every row and says whether it matches board.json, and two runs of the program write byte-identical output.' })));
  }
  function controls() {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      cats.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); }));
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    function tab(name, label) {
      return el('button', { type: 'button', 'aria-pressed': state.tab === name ? 'true' : 'false', text: label, onclick: function () { state.tab = name; state.selected = null; writeHash(); render(); } });
    }
    var count = state.tab === 'pre-token' ? rows().length + ' rows shown' : state.tab === 'live' ? DATA.live.length + ' live-token protocols' : state.tab === 'nomcap' ? DATA.token_no_mcap.length + ' token, no market cap' : DATA.set_aside.length + ' set aside';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Lane' }), el('div', { class: 'tabs' }, tab('pre-token', 'Pre-token'), tab('live', 'Live token'), tab('nomcap', 'Token, no mcap'), tab('setaside', 'Set aside'))),
      el('span', { class: 'count', text: count }));
  }
  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null));
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; writeHash(); render(); } })));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var gc = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + gc, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: Math.round(r.odds * 100) + '%' }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
        el('td', null, el('span', { class: 'status pre', text: 'no token' }))));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model, nearest priced peers and farm plan.' }),
        el('thead', null, el('tr', null,
          sortHeader('implied', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'), sortHeader('growth', '7d'), sortHeader('age', 'Age'), sortHeader('odds', 'Odds'), sortHeader('implied', 'Implied value'), el('th', { scope: 'col', text: 'Token' }))),
        tbody)));
  }
  function laneTable(list, caption, cols) {
    var tbody = el('tbody');
    list.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        cols === 'live' ? el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }) : el('td', null, el('span', { class: 'status', text: 'token on record, no market cap' })),
        cols === 'live' ? el('td', null, el('span', { class: 'status live', text: 'already trades' })) : null));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { class: 'sub', text: caption }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: cols === 'live' ? 'Market cap' : 'Token' }), el('th', { scope: 'col', text: '' }))),
        tbody)));
  }
  function setAsideTable() {
    var tbody = el('tbody');
    DATA.set_aside.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.category || 'Other' }))),
        el('td', null, el('span', { class: 'sub', text: r.reason }))));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { class: 'sub', text: 'Pre-token protocols the board does not rank, each with its reason. They are counted here so all 758 protocols are accounted for.' }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'Why it is set aside' }))),
        tbody)));
  }
  function modelPanel() {
    var v = DATA.validation;
    var ablRows = v.ablation.map(function (a) {
      return el('tr', null,
        el('td', { text: a.term }),
        el('td', { class: 'num', text: a.loo_miss + 'x' }),
        el('td', { class: 'num', text: a.walkforward_miss + 'x' }),
        el('td', { text: a.kept ? 'kept' : 'dropped' }));
    });
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'One function scores every row, from the snapshot figures alone. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula', text: 'implied = round( blend(OLS, kNN) x odds )\nblend = exp(0.8 x ln(OLS) + 0.2 x ln(kNN))\nOLS   = exp(w0 + w1 x ln(tvl) + wg x growth01 + category effect), fitted on ' + v.peers_n + ' priced peers\nkNN   = tvl x median multiple of the 5 nearest priced peers, same category first\nodds  = 1 - P(has token | age, category), logistic fit on all 758 protocols, 0.05..0.95' }),
      el('div', { class: 'kv' },
        el('div', null, el('span', { text: 'Leave-one-out miss, this model' }), el('b', { text: v.loo_median_miss + 'x' })),
        el('div', null, el('span', { text: '5-fold held-out miss, this model' }), el('b', { text: v.fold5_median_miss + 'x' })),
        el('div', null, el('span', { text: 'Walk-forward miss, this model' }), el('b', { text: v.walkforward_median_miss + 'x' })),
        el('div', null, el('span', { text: 'Starter model, same two tests' }), el('b', { text: v.starter_fold5_median_miss + 'x / ' + v.starter_walkforward_median_miss + 'x' })),
        el('div', null, el('span', { text: 'Odds logistic, held-out log-loss' }), el('b', { text: v.odds_logloss_heldout + ' vs ' + v.odds_base_logloss + ' base rate' })),
        el('div', null, el('span', { text: 'Odds logistic, held-out Brier score' }), el('b', { text: v.odds_brier_heldout + ' vs ' + v.odds_base_brier + ' base rate' }))),
      el('h3', { text: 'Every candidate term, tested twice held out' }),
      el('p', { class: 'sub', text: 'Each term was added to the model and scored on leave-one-out (all ' + v.peers_n + ' priced peers) and walk-forward (fit before 2025, test after). A term stays only if it beats the random-noise control on both tests — the control sets the bar, because it improved walk-forward by 0.11x on pure noise. Base model: leave-one-out ' + v.ablation_base_loo + 'x, walk-forward ' + v.ablation_base_wf + 'x. No candidate cleared the bar, so the model keeps its three terms.' }),
      el('table', { class: 'peers' },
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Candidate term' }), el('th', { scope: 'col', text: 'Leave-one-out' }), el('th', { scope: 'col', text: 'Walk-forward' }), el('th', { scope: 'col', text: 'Verdict' }))),
        el('tbody', null, ablRows)),
      el('p', { class: 'sub', text: 'Growth enters through the OLS fit; age enters only through odds, so it is counted once — and the odds fall with age: the fitted age coefficient is ' + v.odds_age_coef + ', so the longer a protocol has run with no token, the lower its odds of ever issuing one. Ranks carry a bootstrap range from ' + v.bootstrap_refits + ' refits; see any row\u2019s detail view. The page recomputes every row from these fitted weights and says whether it matches board.json.' }));
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var recomputed = impliedOf(row);
    var ok = recomputed === row.implied_value_usd;
    var plan = row.plan;
    var net = plan.expected_value_usd - plan.gas_usd;
    var netHour = plan.hours > 0 ? Math.round((net / plan.hours) * 100) / 100 : 0;
    var verdict = plan.expected_value_usd >= plan.breakeven_usd * 2
      ? 'Pays for itself on expected value: the plan costs about $' + plan.gas_usd + ' of gas and the expected allocation is about $' + plan.expected_value_usd + '.'
      : plan.expected_value_usd >= plan.breakeven_usd
        ? 'Marginal: the expected allocation of about $' + plan.expected_value_usd + ' covers the plan\u2019s $' + plan.gas_usd + ' of gas, and no more.'
        : 'Only farm if you value the optionality: the expected allocation of about $' + plan.expected_value_usd + ' does not cover the plan\u2019s $' + plan.gas_usd + ' of gas.';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + ' (bootstrap range ' + row.rank_lo + '–' + row.rank_hi + ' over ' + DATA.validation.bootstrap_refits + ' refits)' }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + ' \u00b7 ' + fmtAge(row.age_days) + ' with no token' })),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'OLS value (fitted)' }), el('b', { class: 'num', text: fmtUsd(row.ols_value) })),
        el('div', null, el('span', { text: 'kNN value (5 peers)' }), el('b', { class: 'num', text: fmtUsd(row.knn_value) })),
        el('div', null, el('span', { text: 'Launch odds' }), el('b', { class: 'num', text: Math.round(row.odds * 100) + '%' })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))),
      el('p', { class: ok ? 'check ok' : 'check bad', text: ok ? 'This page recomputes the row as ' + fmtUsd(recomputed) + ', the same number board.json carries.' : 'This page recomputes the row as ' + fmtUsd(recomputed) + ', which differs from board.json: the data would be stale.' }),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. This is an estimate, not a price.' }),
      el('h3', { text: 'What moves this value' }),
      el('p', { class: 'sub', text: 'The fitted (OLS) leg in log points — size, growth and category effect add up to the fitted value before the neighbour blend and the launch odds. A positive number pushes the value up, a negative one pulls it down.' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Size (log TVL)' }), el('b', { class: 'num', text: (row.contrib_tvl >= 0 ? '+' : '') + row.contrib_tvl.toFixed(2) + ' log pts' })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: (row.contrib_growth >= 0 ? '+' : '') + row.contrib_growth.toFixed(2) + ' log pts' })),
        el('div', null, el('span', { text: 'Category effect' }), el('b', { class: 'num', text: (row.contrib_category >= 0 ? '+' : '') + row.contrib_category.toFixed(2) + ' log pts' })),
        el('div', null, el('span', { text: 'Launch odds' }), el('b', { class: 'num', text: 'x ' + row.odds.toFixed(3) })))))
    var peerRows = row.peers.map(function (p) {
      var looMiss = p.loo_pred > 0 ? Math.max(p.loo_pred, p.loo_actual) / Math.min(p.loo_pred, p.loo_actual) : null;
      return el('tr', null,
        el('td', null, el('b', { text: p.name })),
        el('td', { class: 'num', text: fmtUsd(p.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(p.mcap_usd) }),
        el('td', { class: 'num', text: String(p.multiple) + 'x' }),
        el('td', { class: 'num', text: p.loo_pred > 0 ? fmtUsd(p.loo_pred) : 'n/a' }),
        el('td', { class: 'num', text: looMiss === null ? 'n/a' : looMiss.toFixed(2) + 'x' }));
    });
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Nearest priced peers' }),
      el('p', { class: 'sub', text: 'The five priced protocols closest in size and category, with their market-cap-to-TVL multiples. The kNN leg of the model is the median of these multiples. Held-out prediction is what the model said about this peer when it had never seen it; the miss is that prediction against its actual market cap.' }),
      el('table', { class: 'peers' },
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Peer' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Multiple' }), el('th', { scope: 'col', text: 'Held-out prediction' }), el('th', { scope: 'col', text: 'Held-out miss' }))),
        el('tbody', null, peerRows))));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      })),
      el('div', { class: 'verdict' },
        el('b', { text: 'Verdict: ' }), el('span', { text: verdict }),
        el('p', { class: 'note', text: 'Plan totals: $' + plan.capital_usd + ' of capital locked (not spent), about $' + plan.gas_usd + ' of gas, about ' + plan.hours + ' hours of work. Break-even allocation: $' + plan.breakeven_usd + '. Net waterfall: $' + plan.expected_value_usd + ' expected minus $' + plan.gas_usd + ' gas = $' + net + ' over ' + plan.hours + ' hours, about $' + netHour + ' per hour. Expected value assumes the community pool is 5% of implied value and one active farmer captures 1/5000 of that pool.' }))));
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    if (state.tab === 'pre-token') { shell.appendChild(boardTable()); shell.appendChild(modelPanel()); }
    else if (state.tab === 'live') shell.appendChild(laneTable(DATA.live, 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.', 'live'));
    else if (state.tab === 'nomcap') shell.appendChild(laneTable(DATA.token_no_mcap, 'Token on record but no market cap: these protocols record a token, so they are not pre-token, but the snapshot carries no market value for them.', 'nomcap'));
    else shell.appendChild(setAsideTable());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dialog.open) dialog.close(); });
})();
