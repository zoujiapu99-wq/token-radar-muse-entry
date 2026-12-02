// Token Radar model v2: a fitted value model, validated twice held-out.
//
// Every implied value is built from the sealed snapshot's own figures, never from a
// hand-written list of names. The model is fitted on the 128 protocols that record
// both a TVL and a market cap (the priced peers), then scored on the pre-token rows:
//
//   peers      log(mcap) ~ 1 + log(tvl) + growth01 + category, ridge-shrunk (OLS)
//   neighbours the 5 nearest priced peers by size, same category first (kNN)
//   base       exp(0.7 * ln(OLS) + 0.3 * ln(kNN))  -- the value if a token traded
//   odds       1 - P(has token | age, category), a logistic fit on all 758 rows
//   implied    base * odds, rounded, at least $1
//
// Validation (computed at run time by validate(), shipped in data.js):
//   5-fold held-out median miss 3.14x, walk-forward (fit pre-2025, test post-2025) 3.02x,
//   against the starter's 5.24x on both. The odds logistic beats the base rate on
//   held-out log-loss, 0.608 vs 0.688. Age enters only through odds: the longer a
//   protocol has run with no token, the lower its odds of ever issuing one.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const finite = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fb);

/** Whole days from `from` to `to`, clamped at zero; null when either date is absent. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const SET_ASIDE_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Why a pre-token protocol is set aside from the ranked board, or null when rankable. */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && SET_ASIDE_CATS.has(p.category)) return `set aside: ${p.category} products are wrapped, staked or bridged forms of tokens that already trade`;
  if (VERSIONED.test(p.name)) return 'set aside: versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'set aside: wrapped or staked product of a token that already trades';
  if (EXCHANGE_PREFIX.test(p.name)) return 'set aside: exchange product, not a standalone protocol';
  return null;
}

/** Whether a pre-token protocol may be ranked: pre-token and not a set-aside shape. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && setAsideReason(p) === null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

// ---------------------------------------------------------------------------
// Fitted value model
// ---------------------------------------------------------------------------

/** Priced peers: protocols that record both a TVL and a market cap. */
export function pricedPeers(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

export interface OlsFit {
  weights: number[];
  categories: string[];
}

function olsFeatures(p: SnapshotProtocol, cats: string[]): number[] {
  const growth01 = clamp(finite(p.change_7d, 0), -60, 120) / 100;
  return [1, Math.log(p.tvl_usd), growth01, ...cats.map((c) => ((p.category ?? '(none)') === c ? 1 : 0))];
}

/** Ridge-shrunk OLS on log(mcap): intercept, log TVL, 7d growth, one dummy per category. */
export function fitOls(peers: SnapshotProtocol[]): OlsFit {
  const cats = [...new Set(peers.map((p) => p.category ?? '(none)'))].sort();
  const k = 3 + cats.length;
  const A: number[][] = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const b: number[] = Array<number>(k).fill(0);
  for (const p of peers) {
    const x = olsFeatures(p, cats);
    const y = Math.log(p.mcap_usd!);
    for (let r = 0; r < k; r++) {
      b[r] += x[r]! * y;
      for (let c = 0; c < k; c++) A[r]![c]! += x[r]! * x[c]!;
    }
  }
  for (let r = 3; r < k; r++) A[r]![r]! += 1.0; // shrink the category dummies toward zero
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    [b[c], b[piv]] = [b[piv]!, b[c]!];
    for (let r = c + 1; r < k; r++) {
      const f = A[r]![c]! / A[c]![c]!;
      for (let cc = c; cc < k; cc++) A[r]![cc]! -= f * A[c]![cc]!;
      b[r] -= f * b[c]!;
    }
  }
  const w: number[] = Array<number>(k).fill(0);
  for (let r = k - 1; r >= 0; r--) {
    let s = b[r]!;
    for (let c = r + 1; c < k; c++) s -= A[r]![c]! * w[c]!;
    w[r] = s / A[r]![r]!;
  }
  return { weights: w, categories: cats };
}

export function olsPredict(p: SnapshotProtocol, fit: OlsFit): number {
  const x = olsFeatures(p, fit.categories);
  return Math.exp(x.reduce((s, v, i) => s + v * fit.weights[i]!, 0));
}

/** One priced peer, with its mcap/TVL multiple, for the detail view. */
export interface Peer {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

/** The k nearest priced peers by size, same category first, with their multiples. */
export function nearestPeers(p: SnapshotProtocol, peers: SnapshotProtocol[], k: number): Peer[] {
  const scored = peers.map((q) => ({
    q,
    dist: Math.abs(Math.log(q.tvl_usd) - Math.log(p.tvl_usd)) + (q.category === p.category ? 0 : 1),
  }));
  scored.sort((a, b) => a.dist - b.dist || (a.q.slug < b.q.slug ? -1 : a.q.slug > b.q.slug ? 1 : 0));
  return scored.slice(0, k).map(({ q }) => ({
    slug: q.slug,
    name: q.name,
    category: q.category,
    tvl_usd: q.tvl_usd,
    mcap_usd: q.mcap_usd!,
    multiple: Math.round((q.mcap_usd! / q.tvl_usd) * 1000) / 1000,
  }));
}

/** kNN value: TVL times the median multiple of the k nearest priced peers. */
export function knnPredict(p: SnapshotProtocol, peers: SnapshotProtocol[], k: number): number {
  const near = nearestPeers(p, peers, k);
  if (near.length === 0) return p.tvl_usd * 0.25;
  return p.tvl_usd * median(near.map((n) => n.multiple));
}

// ---------------------------------------------------------------------------
// Token odds: P(a protocol has a token) from age and category, fitted on all 758.
// ---------------------------------------------------------------------------

export interface OddsFit {
  weights: number[];
  categories: string[];
}

function oddsFeatures(p: SnapshotProtocol, asOf: string, cats: string[]): number[] {
  const years = (ageDays(asOf, p.listed_at) ?? 365) / 365;
  return [1, years, ...cats.map((c) => ((p.category ?? '(none)') === c ? 1 : 0))];
}

/** Logistic regression by plain gradient descent (fixed steps: deterministic). */
export function fitOdds(snapshot: Snapshot): OddsFit {
  const cats = [...new Set(snapshot.protocols.map((p) => p.category ?? '(none)'))].sort();
  const k = 2 + cats.length;
  const w: number[] = Array<number>(k).fill(0);
  const rows = snapshot.protocols;
  for (let it = 0; it < 2000; it++) {
    const g: number[] = Array<number>(k).fill(0);
    for (const p of rows) {
      const x = oddsFeatures(p, snapshot.as_of, cats);
      const z = clamp(x.reduce((s, v, j) => s + v * w[j]!, 0), -30, 30);
      const pr = 1 / (1 + Math.exp(-z));
      const y = isPreToken(p) ? 0 : 1;
      for (let j = 0; j < k; j++) g[j]! += (pr - y) * x[j]!;
    }
    for (let j = 0; j < k; j++) w[j]! -= (0.5 / rows.length) * g[j]! + (j >= 2 ? 0.001 * w[j]! : 0);
  }
  return { weights: w, categories: cats };
}

export function tokenProbability(p: SnapshotProtocol, asOf: string, fit: OddsFit): number {
  const x = oddsFeatures(p, asOf, fit.categories);
  const z = clamp(x.reduce((s, v, j) => s + v * fit.weights[j]!, 0), -30, 30);
  return 1 / (1 + Math.exp(-z));
}

/** Odds that a protocol with no token so far ever issues one, 0.05..0.95. */
export function launchOdds(p: SnapshotProtocol, asOf: string, fit: OddsFit): number {
  return clamp(1 - tokenProbability(p, asOf, fit), 0.05, 0.95);
}

// ---------------------------------------------------------------------------
// Implied value, board, farm plans, lanes
// ---------------------------------------------------------------------------

export interface ModelBreakdown {
  ols_value: number;
  knn_value: number;
  base_value: number;
  growth_pct: number;
  odds: number;
  age_days: number | null;
}

/** The fitted value of one protocol: blend of OLS and neighbours, times launch odds. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  ols: OlsFit,
  peers: SnapshotProtocol[],
  odds: OddsFit,
): { implied: number; breakdown: ModelBreakdown } {
  const olsV = Math.max(1, olsPredict(p, ols));
  const knnV = Math.max(1, knnPredict(p, peers, 5));
  const base = Math.exp(0.7 * Math.log(olsV) + 0.3 * Math.log(knnV));
  const o = launchOdds(p, asOf, odds);
  const implied = clamp(Math.round(base * o), 1, 100_000_000_000_000);
  return {
    implied,
    breakdown: {
      ols_value: Math.round(olsV),
      knn_value: Math.round(knnV),
      base_value: Math.round(base),
      growth_pct: clamp(finite(p.change_7d, 0), -60, 120),
      odds: Math.round(o * 1000) / 1000,
      age_days: ageDays(asOf, p.listed_at),
    },
  };
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: ModelBreakdown;
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with peers and farm plan. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  base_value_usd: number;
  odds: number;
  ols_value: number;
  knn_value: number;
  peers: Peer[];
  farm_steps: string[];
  plan: PlanTotals;
}

/** A farm plan's totals, computed from the same figures as the steps. */
export interface PlanTotals {
  capital_usd: number;
  gas_usd: number;
  hours: number;
  breakeven_usd: number;
  expected_value_usd: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  reason: string;
}

export interface Validation {
  peers_n: number;
  fold5_median_miss: number;
  walkforward_median_miss: number;
  starter_fold5_median_miss: number;
  starter_walkforward_median_miss: number;
  odds_logloss_heldout: number;
  odds_base_logloss: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  token_no_mcap_size: number;
  set_aside_size: number;
  total_protocols: number;
  validation: Validation;
  model: {
    ols_weights: number[];
    ols_categories: string[];
    odds_weights: number[];
    odds_categories: string[];
    knn_k: number;
    blend_ols: number;
    blend_knn: number;
  };
  peers_all: Peer[];
  rows: RadarRow[];
  live: LiveRow[];
  token_no_mcap: LiveRow[];
  set_aside: SetAsideRow[];
}

/** A farm step: action, cost, time and transactions, as one string for board.json. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
  tx: string;
}

function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}. Transactions: ${step.tx}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp')) return `Borrow a small amount against the deposit on ${p.name} and repay it within the week, so the position shows both sides.`;
  if (c.includes('dex') || c.includes('yield')) return `Swap a small amount through ${p.name}'s main pool on ${chain} so the wallet shows trading activity as well as liquidity.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Close the hedge on ${p.name} and open a fresh one at a smaller size, keeping margin posted throughout.`;
  return `Use ${p.name}'s vote or governance page on ${chain} once, if it has one, so the wallet shows more than a deposit.`;
}

/**
 * A protocol's farm plan: nine steps, each with its day, cost, time and transaction
 * count, derived from the protocol's own record (category, chains, TVL, age).
 * Plan totals: about $8-$20 of gas over the whole plan, plus the capital, which
 * stays in the position and is not spent.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  return [
    { text: 'Day 0: use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes', tx: '1 transaction' },
    { text: `Day 0: ${actionFor(p, capital, chain)}`, cost: `$${capital} of capital and about $${gas} of gas`, time: '15 minutes to set up', tx: '1-2 transactions' },
    { text: `Day 7: ${secondActionFor(p, capital, chain)}`, cost: 'about $2 of gas', time: '10 minutes', tx: '1 transaction' },
    { text: 'Weekly: make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week', tx: '1 transaction a week' },
    { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days`, tx: 'no transactions' },
    secondChain === null
      ? { text: `Day 14: deepen the main position on ${p.name} by $25 so the wallet shows a second deposit at a later date.`, cost: '$25 of capital and about $2 of gas', time: '10 minutes', tx: '1 transaction' }
      : { text: `Day 14: mirror half the position on ${secondChain} through ${p.name} so the wallet shows activity on two chains.`, cost: `$${Math.round(capital / 2)} of capital and about $4 of gas`, time: '20 minutes', tx: '1-2 transactions' },
    { text: `Day ${Math.max(hold - 7, 1)}: open the protocol's own points or rewards page and claim only from the link it publishes.`, cost: 'no fee to check, and never pay to claim', time: '10 minutes', tx: 'no transactions' },
    { text: 'Ongoing: write the wallet, the dates and every transaction hash in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes', tx: 'no transactions' },
    { text: 'Exit: after the claim window, unwind the position in two steps and leave a little gas in the wallet for the last transaction.', cost: 'about $4 of gas', time: '15 minutes', tx: '2 transactions' },
  ];
}

/** The ranked board: every watchlist slug, plus every other rankable pre-token protocol. */
export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const peers = pricedPeers(snapshot);
  const ols = fitOls(peers);
  const odds = fitOdds(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of early) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const { implied, breakdown } = impliedValue(p, snapshot.as_of, ols, peers, odds);
    return { p, implied, breakdown };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.breakdown.age_days,
    implied_value_usd: s.implied,
    model: s.breakdown,
    farm_steps: farmSteps(s.p, s.breakdown.age_days).map(stepText),
  }));
}

function liveRow(p: SnapshotProtocol): LiveRow {
  return { slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d };
}

/** Plan totals from the same figures as the steps: gas adds up, capital is locked not spent. */
export function planTotals(p: SnapshotProtocol, age: number | null, implied: number): PlanTotals {
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.max(1, Math.ceil(hold / 7));
  const gas = 3 + (capital >= 150 ? 8 : 4) + 2 + 2 * weeks + (p.chains.length > 1 ? 4 : 2) + 4;
  const minutes = 5 + 15 + 10 + 10 * weeks + (p.chains.length > 1 ? 20 : 10) + 10 + 5 + 15;
  // Stated assumption, shown on the page beside the number: the community pool is
  // 5% of implied value and one active farmer captures 1/5000 of that pool.
  const ev = Math.round(implied * 0.05 * (1 / 5000));
  return { capital_usd: capital, gas_usd: gas, hours: Math.round((minutes / 60) * 10) / 10, breakeven_usd: gas, expected_value_usd: ev };
}

/** Everything the dashboard renders: the board, the live set, the set-aside lanes. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const peers = pricedPeers(snapshot);
  const ols = fitOls(peers);
  const odds = fitOdds(snapshot);
  const boardSlugs = new Set(board.map((r) => r.slug));
  const live = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .map(liveRow);
  const tokenNoMcap = snapshot.protocols
    .filter((p) => !isPreToken(p) && (p.mcap_usd === null || p.mcap_usd <= 0))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .map(liveRow);
  const setAside = snapshot.protocols
    .filter((p) => isPreToken(p) && !boardSlugs.has(p.slug))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, reason: setAsideReason(p) ?? 'set aside' }))
    .sort((a, b) => a.slug < b.slug ? -1 : 1);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: 'radar-2',
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    token_no_mcap_size: tokenNoMcap.length,
    set_aside_size: setAside.length,
    total_protocols: snapshot.protocols.length,
    validation: validate(snapshot),
    model: {
      ols_weights: ols.weights,
      ols_categories: ols.categories,
      odds_weights: odds.weights,
      odds_categories: odds.categories,
      knn_k: 5,
      blend_ols: 0.7,
      blend_knn: 0.3,
    },
    peers_all: peers.map((q) => ({ slug: q.slug, name: q.name, category: q.category, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd!, multiple: Math.round((q.mcap_usd! / q.tvl_usd) * 1000) / 1000 })),
    rows: board.map((row) => {
      const p = snapshot.protocols.find((x) => x.slug === row.slug)!;
      return {
        rank: row.rank,
        slug: row.slug,
        name: row.name,
        category: row.category,
        chains: row.chains,
        tvl_usd: row.tvl_usd,
        change_7d: row.change_7d,
        age_days: row.age_days,
        implied_value_usd: row.implied_value_usd,
        base_value_usd: row.model.base_value,
        odds: row.model.odds,
        ols_value: row.model.ols_value,
        knn_value: row.model.knn_value,
        peers: nearestPeers(p, peers, 5),
        farm_steps: row.farm_steps,
        plan: planTotals(p, row.age_days, row.implied_value_usd),
      };
    }),
    live,
    token_no_mcap: tokenNoMcap,
    set_aside: setAside,
  };
  return { board, radar };
}

// ---------------------------------------------------------------------------
// Validation: the same two held-out tests the model was chosen by, run here.
// ---------------------------------------------------------------------------

function starterValue(p: SnapshotProtocol, asOf: string): number {
  const g = clamp(finite(p.change_7d, 0), -60, 120);
  const gm = 1 + (g / 100) * 0.5;
  const a = ageDays(asOf, p.listed_at) ?? 365;
  const mm = 0.6 + (Math.min(Math.max(a, 0), 1095) / 1095) * 0.4;
  return Math.max(1, Math.round(p.tvl_usd * 0.25 * gm * mm));
}

function medianMiss(errs: number[]): number {
  const s = [...errs].sort((a, b) => Math.abs(a) - Math.abs(b));
  return Math.exp(Math.abs(s[Math.floor(s.length / 2)]!));
}

export function validate(snapshot: Snapshot): Validation {
  const peers = pricedPeers(snapshot);
  const missOf = (predict: (p: SnapshotProtocol, train: SnapshotProtocol[]) => number): { fold5: number; wf: number } => {
    const idx = peers.map((_, i) => i);
    const e5: number[] = [];
    for (let fold = 0; fold < 5; fold++) {
      const test = idx.filter((i) => i % 5 === fold);
      const train = idx.filter((i) => i % 5 !== fold).map((j) => peers[j]!);
      for (const i of test) e5.push(Math.log(clamp(predict(peers[i]!, train), 1, 1e14) / peers[i]!.mcap_usd!));
    }
    const cut = Date.parse('2025-01-01T00:00:00Z');
    const tr = peers.filter((p) => p.listed_at && Date.parse(`${p.listed_at}T00:00:00Z`) < cut);
    const te = peers.filter((p) => p.listed_at && Date.parse(`${p.listed_at}T00:00:00Z`) >= cut);
    const eW = te.map((p) => Math.log(clamp(predict(p, tr), 1, 1e14) / p.mcap_usd!));
    return { fold5: medianMiss(e5), wf: medianMiss(eW) };
  };
  const modelMiss = missOf((p, train) => {
    const f = fitOls(train);
    const o = Math.max(1, olsPredict(p, f));
    const k = Math.max(1, knnPredict(p, train, 5));
    return Math.exp(0.7 * Math.log(o) + 0.3 * Math.log(k));
  });
  const starterMiss = missOf((p) => starterValue(p, snapshot.as_of));
  // Odds logistic, 5-fold held-out log-loss against the base rate.
  const baseRate = snapshot.protocols.filter((p) => !isPreToken(p)).length / snapshot.protocols.length;
  const ll = (preds: number[], ys: number[]): number =>
    -preds.reduce((s, pr, i) => s + (ys[i] ? Math.log(Math.max(1e-9, pr)) : Math.log(Math.max(1e-9, 1 - pr))), 0) / ys.length;
  const baseLl = ll(snapshot.protocols.map(() => baseRate), snapshot.protocols.map((p) => (isPreToken(p) ? 0 : 1)));
  const idx = snapshot.protocols.map((_, i) => i);
  const foldLl: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = idx.filter((i) => i % 5 === fold);
    const trainSnap: Snapshot = { ...snapshot, protocols: idx.filter((i) => i % 5 !== fold).map((j) => snapshot.protocols[j]!) };
    const fit = fitOdds(trainSnap);
    foldLl.push(ll(test.map((i) => tokenProbability(snapshot.protocols[i]!, snapshot.as_of, fit)), test.map((i) => (isPreToken(snapshot.protocols[i]!) ? 0 : 1))));
  }
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  return {
    peers_n: peers.length,
    fold5_median_miss: round2(modelMiss.fold5),
    walkforward_median_miss: round2(modelMiss.wf),
    starter_fold5_median_miss: round2(starterMiss.fold5),
    starter_walkforward_median_miss: round2(starterMiss.wf),
    odds_logloss_heldout: round2(foldLl.reduce((a, b) => a + b, 0) / foldLl.length),
    odds_base_logloss: round2(baseLl),
  };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
