export const UNIT = 1_000_000;
export const SCALE_BIG = 1_000_000_000_000n; // 10^12 for exact BigInt pps/debt math

export const DEFAULT_CFG = {
  POT_SHARE: 0.53,
  DIV_SHARE: 0.32,
  SEED_SHARE: 0.12,
  FEE_SHARE: 0.03,
  LATE_MULT: 1.8,
  MID_MULT: 2.0,
  MID_START: 4,
  MID_END: 12,
  BASE_CRASH: 0.012,
  INITIAL_POT: 1000.0,
  MIN_PRICE: 10.0,            // 1% of initial pot (proportional to 0.10 / 10.00)
  PRICE_POT_RATIO: 0.01,
  PRICE_STEP_RATIO: 0.08,
  MIN_POT_TARGET: 500.0,      // 50% of initial pot triggers Anti-Death Spiral (same ratio as 5/10)
  ANTI_DEATH_SPIRAL: true,    // Low-pot recovery: 40% base payout & 50% seed release
  NORMAL_BASE_PAYOUT: 0.60,
  LOW_POT_BASE_PAYOUT: 0.40,
  MAX_PAYOUT_RATIO: 0.80,
  PAYOUT_STEP_PER_PRESS: 0.005,
  SEED_RELEASE_RATIO: 0.25,
  SEED_RELEASE_LOW_RATIO: 0.50,
  RATE_LIMIT_MS: 120,
  BASE_PACE_MS: 250,
  START_TIMER: 15.0,
  MAX_TIMER: 20.0,
  HARD_CAP_SEC: 45.0,
  LATE_WINDOW_SEC: 6.0,
  REBUY_AMOUNT: 1000.0,
  INTERMISSION_MS: 2000,
  GLOBAL_CD_MS: 800,
  CD_END_BUFFER_SEC: 0.35,
  TICK_SEC: 1.0,
};

export const PACES = [
  { label: '0.9s', ms: 900 },
  { label: '1.2s', ms: 1200 },
  { label: '0.25s', ms: 250 },
];

export const NAMES = {
  you: 'YOU',
  dividend: 'DIV',
  pumper: 'PUMP',
  sniper: 'SNIP',
};

export const BOT_IDS = ['dividend', 'pumper', 'sniper'];
export const ALL_AGENT_IDS = ['you', 'dividend', 'pumper', 'sniper'];

export const BUILTIN_PRESETS = {
  div: {
    name: 'สาย DIV',
    early: true,
    mid: false,
    normal: false,
    late: false,
    roi: 2.0,
    max: 5,
    prob: 0.12,
    stopLoss: 0,
    takeProfit: 0,
    minPot: 0,
    normalizePace: true,
  },
  pump: {
    name: 'สาย PUMP',
    early: false,
    mid: true,
    normal: false,
    late: false,
    roi: 2.8,
    max: 10,
    prob: 0.12,
    stopLoss: 0,
    takeProfit: 0,
    minPot: 0,
    normalizePace: true,
  },
  snip: {
    name: 'สาย SNIP',
    early: false,
    mid: false,
    normal: false,
    late: true,
    roi: 2.2,
    max: 6,
    prob: 0.22,
    stopLoss: 0,
    takeProfit: 0,
    minPot: 0,
    normalizePace: true,
  },
  bal: {
    name: 'สมดุล',
    early: true,
    mid: true,
    normal: true,
    late: true,
    roi: 3.0,
    max: 12,
    prob: 0.10,
    stopLoss: 0,
    takeProfit: 0,
    minPot: 0,
    normalizePace: true,
  },
};

export function toMicro(amount) {
  return Math.round(Number(amount) * UNIT);
}

export function fromMicro(micro) {
  return Number(micro) / UNIT;
}

export function createSeededRng(seed = 42) {
  let a = seed >>> 0;
  return function nextRandom() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure-JS synchronous SHA-256 (works identically in Browser, Node, and Vitest)
 * used for Provably Fair commit-reveal verification, batch-tick ordering, and crash rolls.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(message) {
  const bytes = new TextEncoder().encode(String(message));
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export function generateSeedPair(rng = Math.random) {
  let seed = '';
  if (rng === Math.random && typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    seed = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    for (let i = 0; i < 64; i++) {
      seed += Math.floor(rng() * 16).toString(16);
    }
  }
  return { serverSeed: seed, seedHash: sha256Hex(seed) };
}

export function provablyFairCrashRoll(serverSeed, pressNumber) {
  const hex8 = sha256Hex(`${serverSeed}:crash:${pressNumber}`).slice(0, 8);
  return parseInt(hex8, 16) / 0xffffffff;
}

export function sortBatchQueueProvablyFair(pids, serverSeed, tick) {
  return [...pids].sort((a, b) => {
    const ha = sha256Hex(`${serverSeed}:ord:${tick}:${a}`);
    const hb = sha256Hex(`${serverSeed}:ord:${tick}:${b}`);
    return ha < hb ? -1 : ha > hb ? 1 : 0;
  });
}

export function verifyRevealedRound(revealed) {
  if (!revealed || !revealed.serverSeed || !revealed.seedHash) {
    return { valid: false, computedHash: '', crashRoll: null };
  }
  const computedHash = sha256Hex(revealed.serverSeed);
  const hashMatches = computedHash === revealed.seedHash;
  const crashRoll =
    revealed.presses > 0 ? provablyFairCrashRoll(revealed.serverSeed, revealed.presses) : null;
  return { valid: hashMatches, computedHash, crashRoll };
}

export function normalizeConfig(partial = {}) {
  const cfg = { ...DEFAULT_CFG, ...partial };
  const sum = cfg.POT_SHARE + cfg.DIV_SHARE + cfg.SEED_SHARE + cfg.FEE_SHARE;
  if (Number.isFinite(sum) && sum > 0 && Math.abs(sum - 1) > 1e-9) {
    cfg.POT_SHARE /= sum;
    cfg.DIV_SHARE /= sum;
    cfg.SEED_SHARE /= sum;
    cfg.FEE_SHARE /= sum;
  }
  return cfg;
}

export function calcBasePrice(pot, cfg = DEFAULT_CFG) {
  const microPot = toMicro(pot);
  const minMicro = toMicro(cfg.MIN_PRICE);
  const ratioBps = Math.round(cfg.PRICE_POT_RATIO * 10000);
  const baseMicro = Math.max(minMicro, Math.floor((microPot * ratioBps) / 10000));
  return fromMicro(baseMicro);
}

export function isLowPotMode(pot, cfg = DEFAULT_CFG) {
  return Boolean(cfg.ANTI_DEATH_SPIRAL) && pot < cfg.MIN_POT_TARGET;
}

export function createInitialState(cfgInput = DEFAULT_CFG, rng = Math.random) {
  const cfg = normalizeConfig(cfgInput);
  const agents = {
    you: { start: 3000, balance: 3000, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    dividend: { start: 2500, balance: 2500, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    pumper: { start: 3000, balance: 3000, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    sniper: { start: 3500, balance: 3500, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
  };
  const initialSupply = cfg.INITIAL_POT + Object.values(agents).reduce((s, a) => s + a.balance, 0);
  const basePrice = calcBasePrice(cfg.INITIAL_POT, cfg);
  const { serverSeed, seedHash } = generateSeedPair(rng);

  return {
    cfg,
    roundId: 1,
    pot: cfg.INITIAL_POT,
    nextSeed: 0,
    divPool: 0,
    basePrice,
    price: basePrice,
    timer: cfg.START_TIMER,
    roundElapsed: 0,
    globalCdMs: 0,
    leader: null,
    totalPresses: 0,
    totalShares: 0,
    profitPerShare: 0,
    houseRake: 0,
    totalVolume: 0,
    totalRebuy: 0,
    crashes: 0,
    lowPotRounds: 0,
    ticks: 0,
    simTimeMs: 0,
    initialSupply,
    serverSeed,
    seedHash,
    lastRevealed: null,
    potHistory: [cfg.INITIAL_POT],
    pnlHistory: [{ roundId: 0, you: 0, dividend: 0, pumper: 0, sniper: 0 }],
    roundHistory: [],
    logs: [],
    agents,
    lastBanner: {
      title: 'พร้อมเล่นไหม?',
      sub: 'กด "เริ่มเกม" หรือปุ่ม Space เพื่อเล่นมือ หรือเปิด Auto-Bot สู้บอท 3 สาย',
      cls: 'info',
    },
  };
}

export function getCurrentPhase(state, cfg = state.cfg || DEFAULT_CFG) {
  if (state.timer < cfg.LATE_WINDOW_SEC) return 'LATE';
  const nextNum = state.totalPresses + 1;
  if (nextNum < cfg.MID_START) return 'EARLY';
  if (nextNum <= cfg.MID_END) return 'MID';
  return 'NORMAL';
}

export function getEffectivePrice(state, cfg = state.cfg || DEFAULT_CFG) {
  const priceMicro = toMicro(state.price);
  if (getCurrentPhase(state, cfg) === 'LATE') {
    const lateBps = Math.round(cfg.LATE_MULT * 10000);
    return fromMicro(Math.floor((priceMicro * lateBps) / 10000));
  }
  return fromMicro(priceMicro);
}

export function getPayoutRatio(totalPresses, pot = null, cfg = DEFAULT_CFG) {
  const lowPot = pot !== null && pot !== undefined ? isLowPotMode(pot, cfg) : false;
  const baseBps = Math.round((lowPot ? cfg.LOW_POT_BASE_PAYOUT : cfg.NORMAL_BASE_PAYOUT) * 10000);
  const stepBps = Math.round(cfg.PAYOUT_STEP_PER_PRESS * 10000);
  const maxBps = Math.round(cfg.MAX_PAYOUT_RATIO * 10000);
  return Math.min(maxBps, baseBps + totalPresses * stepBps) / 10000;
}

export function getRealROI(state, cfg = state.cfg || DEFAULT_CFG) {
  const eff = getEffectivePrice(state, cfg);
  return eff > 0 ? (state.pot * getPayoutRatio(state.totalPresses, state.pot, cfg)) / eff : 0;
}

export function getCrashProb(totalPresses, cfg = DEFAULT_CFG) {
  return Math.min(0.25, cfg.BASE_CRASH + totalPresses * 0.0005);
}

export function getNextShareWeight(state, cfg = state.cfg || DEFAULT_CFG) {
  const ph = getCurrentPhase(state, cfg);
  if (ph === 'LATE') return 0;
  if (ph === 'MID') return cfg.MID_MULT;
  return 1;
}

export function pendingDiv(state, id) {
  const ag = state.agents[id];
  if (!ag || ag.shares === 0) return 0;
  return Math.max(0, ag.shares * state.profitPerShare - ag.debt);
}

export function getAgentPnl(state, id) {
  const ag = state.agents[id];
  if (!ag) return 0;
  return ag.balance + pendingDiv(state, id) - ag.start - ag.rebuy;
}

export function checkInvariant(state) {
  const coreVals = [
    state.pot,
    state.nextSeed,
    state.houseRake,
    state.totalRebuy,
    state.profitPerShare,
    state.initialSupply,
  ];
  if (!coreVals.every(Number.isFinite)) return { ok: false, diff: NaN };

  let aSum = 0;
  let dSum = 0;
  for (const id of Object.keys(state.agents)) {
    const a = state.agents[id];
    const d = pendingDiv(state, id);
    if (!Number.isFinite(a.balance) || !Number.isFinite(a.debt) || !Number.isFinite(d)) {
      return { ok: false, diff: NaN };
    }
    aSum += a.balance;
    dSum += d;
  }
  const cur = aSum + dSum + state.pot + state.nextSeed + state.houseRake;
  const exp = state.initialSupply + state.totalRebuy;
  const diff = cur - exp;
  return {
    ok: Number.isFinite(diff) && Math.abs(diff) <= Math.max(1e-4, exp * 1e-11),
    diff,
  };
}

export function adjProb(baseProb, paceMs, basePaceMs = DEFAULT_CFG.BASE_PACE_MS) {
  const p = Math.max(0, Math.min(1, baseProb));
  if (p === 0 || p === 1) return p;
  if (!Number.isFinite(paceMs) || paceMs <= 0) return p;
  return 1 - Math.pow(1 - p, paceMs / basePaceMs);
}

export function rebuyAgent(state, id, needed) {
  const ag = state.agents[id];
  const cfg = state.cfg || DEFAULT_CFG;
  const deficit = needed - ag.balance;
  if (deficit <= 0) return 0;
  const added = Math.ceil(deficit / cfg.REBUY_AMOUNT) * cfg.REBUY_AMOUNT;
  ag.balance += added;
  ag.rebuy += added;
  state.totalRebuy += added;
  return added;
}

export function topUpAgent(state, id, amount = null) {
  const ag = state.agents[id];
  const cfg = state.cfg || DEFAULT_CFG;
  const added = amount ?? cfg.REBUY_AMOUNT;
  ag.balance += added;
  ag.rebuy += added;
  state.totalRebuy += added;
  return added;
}

function pushLog(state, msg, cls = '', recordLogs = true) {
  if (!recordLogs) return;
  state.logs.unshift({ msg, cls, ts: state.simTimeMs });
  if (state.logs.length > 60) state.logs.pop();
}

export function pressButton(state, id, opts = {}) {
  const {
    isAuto = false,
    botRebuy = true,
    cdEnabled = true,
    rng = Math.random,
    useProvablyFairCrash = false,
    recordLogs = true,
    recordHistory = true,
  } = opts;
  const cfg = state.cfg || DEFAULT_CFG;

  if (state.globalCdMs > 0) return { pressed: false, crashed: false };
  const ag = state.agents[id];
  if (!ag || state.leader === id) return { pressed: false, crashed: false };
  if (state.simTimeMs - ag.lastCall < cfg.RATE_LIMIT_MS) return { pressed: false, crashed: false };

  const paid = getEffectivePrice(state, cfg);
  if (!Number.isFinite(paid) || ag.balance < paid) {
    if (id !== 'you' && botRebuy && Number.isFinite(paid)) {
      rebuyAgent(state, id, paid);
      pushLog(state, `${NAMES[id]} เติมเงิน Rebuy`, '', recordLogs);
    } else {
      return { pressed: false, crashed: false };
    }
  }

  // Exact basis-point integer split (micro-units) so pot + div + seed + fee === paid strictly
  const paidMicro = toMicro(paid);
  const feeBps = Math.round(cfg.FEE_SHARE * 10000);
  const seedBps = Math.round(cfg.SEED_SHARE * 10000);
  const divBps = Math.round(cfg.DIV_SHARE * 10000);
  const toFeeMicro = Math.floor((paidMicro * feeBps) / 10000);
  const toSeedMicro = Math.floor((paidMicro * seedBps) / 10000);
  const toDivMicro = Math.floor((paidMicro * divBps) / 10000);
  const toPotMicro = paidMicro - toFeeMicro - toSeedMicro - toDivMicro;

  const actualPaid = fromMicro(paidMicro);
  const toFee = fromMicro(toFeeMicro);
  const toSeed = fromMicro(toSeedMicro);
  const toDiv = fromMicro(toDivMicro);
  const toPot = fromMicro(toPotMicro);

  ag.lastCall = state.simTimeMs;
  ag.balance -= actualPaid;
  state.totalVolume += actualPaid;
  state.pot += toPot;
  state.nextSeed += toSeed;
  state.houseRake += toFee;

  if (state.totalShares > 0) {
    state.profitPerShare += toDiv / state.totalShares;
    state.divPool += toDiv;
  } else {
    state.pot += toDiv;
  }

  const w = getNextShareWeight(state, cfg);
  ag.presses += 1;
  ag.totalPresses += 1;
  if (w > 0) {
    ag.shares += w;
    ag.debt += w * state.profitPerShare;
    state.totalShares += w;
  }

  state.totalPresses += 1;
  state.leader = id;
  const stepMicro = Math.max(1, Math.floor((toMicro(state.basePrice) * Math.round(cfg.PRICE_STEP_RATIO * 10000)) / 10000));
  state.price = fromMicro(toMicro(state.price) + stepMicro);
  const timeAdd = Math.max(0.25, 2.0 - state.totalPresses * 0.1);
  state.timer = Math.min(cfg.MAX_TIMER, state.timer + timeAdd);

  if (cdEnabled) {
    const capLeft = Math.max(0, cfg.HARD_CAP_SEC - state.roundElapsed);
    const timeLeftMin = Math.min(state.timer, capLeft);
    const maxSafeCd = Math.max(0, (timeLeftMin - cfg.CD_END_BUFFER_SEC) * 1000);
    state.globalCdMs = Math.min(cfg.GLOBAL_CD_MS, maxSafeCd);
  }

  const tag = w === 0 ? 'LATE' : w > 1 ? `MID×${w}` : '';
  const who = id === 'you' && isAuto ? 'YOU🤖' : NAMES[id];
  pushLog(
    state,
    `#${state.roundId}.${state.totalPresses} ${who} กด ฿${actualPaid.toFixed(1)} ${tag}`.trim(),
    id === 'you' ? 'you' : '',
    recordLogs
  );

  const roll = useProvablyFairCrash
    ? provablyFairCrashRoll(state.serverSeed, state.totalPresses)
    : rng();
  const crashed = roll < getCrashProb(state.totalPresses, cfg);
  if (crashed) {
    const summary = endRound(state, true, false, { recordLogs, recordHistory, rng });
    return { pressed: true, crashed: true, paid: actualPaid, weight: w, roundSummary: summary };
  }
  return { pressed: true, crashed: false, paid: actualPaid, weight: w };
}

export function endRound(state, isCrash, byHardCap, opts = {}) {
  const { recordLogs = true, recordHistory = true, rng = Math.random } = opts;
  const cfg = state.cfg || DEFAULT_CFG;

  for (const id of Object.keys(state.agents)) {
    const amt = pendingDiv(state, id);
    if (amt > 0) {
      state.agents[id].balance += amt;
      state.agents[id].totalDivs += amt;
    }
  }

  const finishedRoundId = state.roundId;
  const endPot = state.pot;
  const endPresses = state.totalPresses;
  const endCrashProb = getCrashProb(endPresses, cfg);
  const lowPot = isLowPotMode(state.pot, cfg);
  if (lowPot) state.lowPotRounds += 1;

  let carryPot = state.pot;
  let winAmount = 0;
  let outcome = 'TIMEOUT';
  const winner = isCrash ? null : state.leader;

  if (isCrash) {
    outcome = 'CRASH';
    state.crashes += 1;
    pushLog(state, `💥 RND #${finishedRoundId} CRASH! ทบพูล ฿${endPot.toFixed(1)} ไปรอบหน้า`, 'crash', recordLogs);
    state.lastBanner = {
      title: '💥 CRASH!',
      sub: `ทบพูล ฿${endPot.toFixed(2)} ไปรอบถัดไป (จ่ายปันผลแล้ว)`,
      cls: 'crash',
    };
  } else if (state.leader) {
    outcome = 'WIN';
    const payoutRatio = getPayoutRatio(state.totalPresses, state.pot, cfg);
    winAmount = fromMicro(Math.floor((toMicro(state.pot) * Math.round(payoutRatio * 10000)) / 10000));
    let remaining = state.pot - winAmount;
    state.agents[state.leader].balance += winAmount;
    state.agents[state.leader].wins += 1;

    if (state.nextSeed > 0) {
      const need = Math.max(0, cfg.MIN_POT_TARGET - remaining);
      const seedRatio = lowPot ? cfg.SEED_RELEASE_LOW_RATIO : cfg.SEED_RELEASE_RATIO;
      const pct = state.nextSeed * seedRatio;
      const rel = Math.min(state.nextSeed, Math.max(need, pct));
      remaining += rel;
      state.nextSeed -= rel;
    }
    carryPot = remaining;
    const reason = byHardCap ? ' (Hard Cap)' : '';
    const modeTag = lowPot ? ' [ฟื้นฟูพูล]' : '';
    pushLog(
      state,
      `🏆 RND #${finishedRoundId} ${NAMES[state.leader]} ชนะ ฿${winAmount.toFixed(1)}${reason}${modeTag}`,
      'win',
      recordLogs
    );
    state.lastBanner = {
      title: state.leader === 'you' ? '🏆 คุณชนะ!' : `🏆 ${NAMES[state.leader]} ชนะ!`,
      sub: `รับรางวัล ฿${winAmount.toFixed(2)}${reason}${modeTag}`,
      cls: state.leader === 'you' ? 'win' : 'info',
    };
  } else {
    pushLog(state, `RND #${finishedRoundId} ไม่มีคนกด — ยกพูล ฿${endPot.toFixed(1)}`, '', recordLogs);
    state.lastBanner = {
      title: 'หมดเวลา',
      sub: `ไม่มีผู้กด ยกพูล ฿${endPot.toFixed(2)}`,
      cls: 'info',
    };
  }

  // Reveal Provably Fair seed for finished round and rotate fresh seed pair
  state.lastRevealed = {
    roundId: finishedRoundId,
    isCrash,
    leader: winner ? NAMES[winner] : null,
    presses: endPresses,
    payout: Number(winAmount.toFixed(4)),
    lowPotMode: lowPot,
    serverSeed: state.serverSeed,
    seedHash: state.seedHash,
  };
  const nextPair = generateSeedPair(rng);
  state.serverSeed = nextPair.serverSeed;
  state.seedHash = nextPair.seedHash;

  state.roundId += 1;
  state.pot = carryPot;
  state.divPool = 0;
  state.basePrice = calcBasePrice(carryPot, cfg);
  state.price = state.basePrice;
  state.timer = cfg.START_TIMER;
  state.roundElapsed = 0;
  state.globalCdMs = 0;
  state.leader = null;
  state.totalPresses = 0;
  state.totalShares = 0;
  state.profitPerShare = 0;
  for (const a of Object.values(state.agents)) {
    a.presses = 0;
    a.shares = 0;
    a.debt = 0;
    a.lastCall = -Infinity;
  }

  const pnls = {
    you: getAgentPnl(state, 'you'),
    dividend: getAgentPnl(state, 'dividend'),
    pumper: getAgentPnl(state, 'pumper'),
    sniper: getAgentPnl(state, 'sniper'),
  };

  const summary = {
    roundId: finishedRoundId,
    outcome,
    winner,
    byHardCap,
    lowPotMode: lowPot,
    endPot,
    potAfter: carryPot,
    winAmount,
    totalPresses: endPresses,
    crashProbAtEnd: endCrashProb,
    houseRake: state.houseRake,
    totalVolume: state.totalVolume,
    pnls,
  };

  if (recordHistory) {
    state.potHistory.push(endPot);
    if (state.potHistory.length > 60) state.potHistory.shift();

    state.pnlHistory.push({ roundId: finishedRoundId, ...pnls });
    if (state.pnlHistory.length > 60) state.pnlHistory.shift();

    state.roundHistory.push(summary);
    if (state.roundHistory.length > 500) state.roundHistory.shift();
  }

  return summary;
}

export function shouldMyBotTriggerRiskStop(state, myBotCfg) {
  const pnl = getAgentPnl(state, 'you');
  if (myBotCfg.stopLoss > 0 && pnl <= -myBotCfg.stopLoss) {
    return { stopped: true, reason: 'STOP_LOSS', pnl };
  }
  if (myBotCfg.takeProfit > 0 && pnl >= myBotCfg.takeProfit) {
    return { stopped: true, reason: 'TAKE_PROFIT', pnl };
  }
  return { stopped: false, reason: null, pnl };
}

export function stepBots(state, opts = {}) {
  const {
    paceMs = 900,
    myBotOn = false,
    myBotCfg = BUILTIN_PRESETS.bal,
    botRebuy = true,
    cdEnabled = true,
    rng = Math.random,
    useProvablyFairCrash = false,
    recordLogs = true,
    recordHistory = true,
  } = opts;
  const cfg = state.cfg || DEFAULT_CFG;

  if (state.globalCdMs > 0) return { events: [], riskStop: null };
  state.ticks += 1;

  const actors = myBotOn ? ['you', ...BOT_IDS] : BOT_IDS;
  const startIdx = state.ticks % actors.length;
  const phase = getCurrentPhase(state, cfg);
  const late = phase === 'LATE';
  const events = [];
  let riskStop = null;

  for (let i = 0; i < actors.length; i++) {
    if (state.globalCdMs > 0) break;
    const id = actors[(startIdx + i) % actors.length];
    if (state.leader === id) continue;
    const roi = getRealROI(state, cfg);
    let res = { pressed: false, crashed: false };

    if (id === 'you' && myBotCfg) {
      const stopCheck = shouldMyBotTriggerRiskStop(state, myBotCfg);
      if (stopCheck.stopped) {
        riskStop = stopCheck;
        continue;
      }
      const y = state.agents.you;
      const phaseOk =
        (phase === 'EARLY' && myBotCfg.early) ||
        (phase === 'MID' && myBotCfg.mid) ||
        (phase === 'NORMAL' && myBotCfg.normal) ||
        (phase === 'LATE' && myBotCfg.late);
      const potOk = !myBotCfg.minPot || state.pot >= myBotCfg.minPot;
      const effectiveProb =
        myBotCfg.normalizePace !== false
          ? adjProb(myBotCfg.prob, paceMs, cfg.BASE_PACE_MS)
          : myBotCfg.prob;

      if (phaseOk && potOk && y.presses < myBotCfg.max && roi >= myBotCfg.roi && rng() < effectiveProb) {
        res = pressButton(state, 'you', {
          isAuto: true,
          botRebuy,
          cdEnabled,
          rng,
          useProvablyFairCrash,
          recordLogs,
          recordHistory,
        });
      }
    } else if (id === 'dividend') {
      const d = state.agents.dividend;
      if (!late && state.totalPresses === 0 && rng() < adjProb(0.15, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      } else if (!late && state.totalPresses < 12 && roi >= 2.0 && rng() < adjProb(0.08, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      } else if (late && d.shares > 0 && roi >= 3.0 && rng() < adjProb(0.12, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      }
    } else if (id === 'pumper') {
      const p = state.agents.pumper;
      if (!late && state.totalPresses >= 1 && p.presses < 10 && roi >= 3.0 && rng() < adjProb(0.08, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      } else if (late && p.shares > 0 && roi >= 2.8 && rng() < adjProb(0.14, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      }
    } else if (id === 'sniper') {
      if (late && roi >= 2.2 && rng() < adjProb(0.22, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, useProvablyFairCrash, recordLogs, recordHistory });
      }
    }

    if (res.pressed) {
      events.push({ id, ...res });
      if (res.crashed) break;
    }
  }

  return { events, riskStop };
}

export function roundHistoryToCsv(roundHistory) {
  const headers = [
    'roundId',
    'outcome',
    'winner',
    'byHardCap',
    'lowPotMode',
    'endPot',
    'potAfter',
    'winAmount',
    'totalPresses',
    'crashProbAtEnd',
    'houseRake',
    'totalVolume',
    'pnl_you',
    'pnl_dividend',
    'pnl_pumper',
    'pnl_sniper',
  ];
  const rows = roundHistory.map((r) => [
    r.roundId,
    r.outcome,
    r.winner || '',
    r.byHardCap ? 'true' : 'false',
    r.lowPotMode ? 'true' : 'false',
    r.endPot.toFixed(2),
    r.potAfter.toFixed(2),
    r.winAmount.toFixed(2),
    r.totalPresses,
    (r.crashProbAtEnd * 100).toFixed(2),
    r.houseRake.toFixed(2),
    r.totalVolume.toFixed(2),
    r.pnls.you.toFixed(2),
    r.pnls.dividend.toFixed(2),
    r.pnls.pumper.toFixed(2),
    r.pnls.sniper.toFixed(2),
  ]);
  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}
