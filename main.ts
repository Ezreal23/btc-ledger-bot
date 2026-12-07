// BTC Ledger bot — trend rider with drawdown control (own design, not the kit baselines).
//
// Idea: the score is final BTC x (1 - worst drawdown), so the bot must both ride
// uptrends and cut losers fast. It is long-only on confirmed uptrends and otherwise
// sits in BTC. Per asset it tracks an EMA pair (fast/slow) on the BTC-quoted closes,
// a trailing stop under the position's peak, and a cooldown after each exit to stop
// whipsaw churn. It simulates its own portfolio exactly (fills at the next candle's
// open, 0.3% fee, exact integer math) so its sizing uses true total holdings E.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON line in per candle, exactly one JSON
// decision out before the next line. No network, no randomness, no clock, no Date:
// the same input always gives the same decisions, so the two grading runs agree.
//
// Grader runs `node /bot/main.ts` with no arguments. An optional JSON config path
// may be passed as argv[2] for local tuning; without it the built-in defaults apply.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;
const HOLD = { action: 'hold' } as const;

const DEFAULTS = {
  fastSpan: 6, // steps (1.5h)
  slowSpan: 24, // steps (6h)
  buyPct: 40, // % of total holdings per entry
  maxInvestPct: 75, // never invest more than this % of holdings
  stopPct: 6, // trailing stop: % below entry or peak close
  cooldownSteps: 8, // steps to wait after an exit before re-entering
  strongReentryPct: 2, // fast above slow by this % overrides the cooldown
  entryMarginPct: 0.5, // fast must exceed slow by this % to enter
  exitOnTrendBreak: false, // also exit when the fast EMA crosses below the slow
  slowRisingSteps: 0, // if > 0, enter only when the slow EMA rose over this many steps
  noBuyAfterStep: 286, // stop opening new trades in the last two steps
};

type Cfg = typeof DEFAULTS;
let CFG: Cfg = DEFAULTS;
try {
  const p = process.argv[2];
  if (p) {
    const fs = await import('node:fs');
    CFG = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(p, 'utf8')) };
  }
} catch {
  CFG = DEFAULTS;
}

const value = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

interface AssetState {
  emaFast: number | null;
  emaSlow: number | null;
  prevFast: number | null;
  closes: number[]; // last few closes, for the 4-step return filter
  slowHist: number[]; // slow EMA history, for the rising-slow filter
  lastClose: bigint | null;
  qty: bigint; // position, in 10^-12 units
  entry: bigint | null; // volume-weighted entry open (pBTC)
  peakClose: bigint | null; // highest close since entry
  pending: { side: 'buy' | 'sell'; spend: bigint; qty: bigint; t: number } | null;
  cooldownUntil: number; // step index
}

const assets = new Map<string, AssetState>();
function stateFor(a: string): AssetState {
  let s = assets.get(a);
  if (!s) {
    s = {
      emaFast: null, emaSlow: null, prevFast: null, closes: [], slowHist: [],
      lastClose: null, qty: 0n, entry: null, peakClose: null,
      pending: null, cooldownUntil: 0,
    };
    assets.set(a, s);
  }
  return s;
}

let btcBal: bigint = PBTC; // 1 BTC, in pBTC
let lastT: number | null = null;
let stepIdx = 0; // number of distinct closes seen so far

function totalHoldings(): bigint {
  let e = btcBal;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.lastClose !== null) e += value(s.qty, s.lastClose);
  }
  return e;
}
function investedPct(e: bigint): number {
  let inv = 0n;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.lastClose !== null) inv += value(s.qty, s.lastClose);
  }
  return e === 0n ? 0 : Number((inv * 100n) / e);
}
function pendingBuySpend(): bigint {
  let sum = 0n;
  for (const s of assets.values()) if (s.pending?.side === 'buy') sum += s.pending.spend;
  return sum;
}

/** Apply the fill of the pending order for this asset, if this is its next candle. */
function applyFill(s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  if (!p) return;
  if (t === p.t + STEP_MS) {
    if (p.side === 'buy') {
      const q = (afterFee(p.spend) * PBTC) / open;
      if (q > 0n) {
        btcBal -= p.spend;
        const oldQty = s.qty;
        s.qty = oldQty + q;
        s.entry = oldQty === 0n ? open : ((s.entry ?? open) * oldQty + open * q) / s.qty;
        s.peakClose = open;
      }
    } else {
      const gross = value(p.qty, open);
      btcBal += afterFee(gross);
      s.qty -= p.qty;
      if (s.qty <= 0n) { s.qty = 0n; s.entry = null; s.peakClose = null; }
    }
  }
  // t > pending.t + STEP_MS: the order never filled (no candle next step) — drop it.
  s.pending = null;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' || !Number.isSafeInteger(t) ||
    typeof open !== 'string' || typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)
  ) return HOLD;
  const tN = t as number;
  const openB = BigInt(open as string);
  const closeB = BigInt(close as string);
  if (lastT === null || tN !== lastT) { stepIdx++; lastT = tN; }

  const s = stateFor(asset as string);
  applyFill(s, tN, openB);
  s.lastClose = closeB;

  // EMA update on this closed candle (float, on the price level in pBTC).
  const price = Number(closeB);
  const aF = 2 / (CFG.fastSpan + 1);
  const aS = 2 / (CFG.slowSpan + 1);
  s.prevFast = s.emaFast;
  s.emaFast = s.emaFast === null ? price : s.emaFast + (price - s.emaFast) * aF;
  s.emaSlow = s.emaSlow === null ? price : s.emaSlow + (price - s.emaSlow) * aS;
  s.closes.push(price);
  if (s.closes.length > 5) s.closes.shift();
  s.slowHist.push(s.emaSlow as number);
  if (s.slowHist.length > 49) s.slowHist.shift();
  if (s.qty > 0n && s.peakClose !== null && closeB > s.peakClose) s.peakClose = closeB;

  if (stepIdx >= CFG.noBuyAfterStep + 1) return HOLD; // last step: nothing can fill
  const e = totalHoldings();
  if (e === 0n) return HOLD;

  // --- exit: trend break or trailing stop ---
  if (s.qty > 0n && s.entry !== null && s.peakClose !== null) {
    const stopFromEntry = (s.entry * BigInt(100 - CFG.stopPct)) / 100n;
    const stopFromPeak = (s.peakClose * BigInt(100 - CFG.stopPct)) / 100n;
    const stopLevel = stopFromEntry > stopFromPeak ? stopFromEntry : stopFromPeak;
    const trendBroken = CFG.exitOnTrendBreak && s.emaFast !== null && s.emaSlow !== null && s.emaFast < s.emaSlow;
    if (trendBroken || closeB < stopLevel) {
      s.pending = { side: 'sell', spend: 0n, qty: s.qty, t: tN };
      s.cooldownUntil = stepIdx + CFG.cooldownSteps;
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // --- entry: confirmed uptrend, rising fast EMA, positive 4-step return ---
  if (s.qty === 0n && s.emaFast !== null && s.emaSlow !== null && s.prevFast !== null) {
    const inCooldown = stepIdx < s.cooldownUntil;
    const strong = s.emaFast > s.emaSlow * (1 + CFG.strongReentryPct / 100);
    if (inCooldown && !strong) return HOLD;
    const rising = s.emaFast > s.prevFast;
    const uptrend = s.emaFast > s.emaSlow * (1 + CFG.entryMarginPct / 100) && closeB > BigInt(Math.floor(s.emaSlow));
    const slowRising = CFG.slowRisingSteps === 0 || (s.slowHist.length > CFG.slowRisingSteps && (s.emaSlow as number) > s.slowHist[s.slowHist.length - 1 - CFG.slowRisingSteps]);
    const ret4 = s.closes.length >= 5 ? price / s.closes[0] - 1 : 0;
    if (!uptrend || !rising || !slowRising || ret4 <= 0) return HOLD;
    const room = CFG.maxInvestPct - investedPct(e);
    let pct = Math.min(CFG.buyPct, Math.floor(room));
    if (pct < 20) return HOLD;
    let spend = (e * BigInt(pct)) / 100n;
    const free = btcBal - pendingBuySpend();
    if (spend > free) {
      pct = Number((free * 100n) / e);
      if (pct < 20) return HOLD;
      spend = (e * BigInt(pct)) / 100n;
    }
    s.pending = { side: 'buy', spend, qty: 0n, t: tN };
    return { action: 'buy', pct };
  }
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
