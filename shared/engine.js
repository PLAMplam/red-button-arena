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
  MIN_PRICE: 1.0,
  PRICE_POT_RATIO: 0.01,
  PRICE_STEP_RATIO: 0.08,
  MIN_POT_TARGET: 50.0,
  SEED_RELEASE_RATIO: 0.25,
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
  return Math.max(cfg.MIN_PRICE, pot * cfg.PRICE_POT_RATIO);
}

export function createInitialState(cfgInput = DEFAULT_CFG) {
  const cfg = normalizeConfig(cfgInput);
  const agents = {
    you: { start: 3000, balance: 3000, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    dividend: { start: 2500, balance: 2500, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    pumper: { start: 3000, balance: 3000, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
    sniper: { start: 3500, balance: 3500, rebuy: 0, presses: 0, totalPresses: 0, shares: 0, debt: 0, wins: 0, totalDivs: 0, lastCall: -Infinity },
  };
  const initialSupply = cfg.INITIAL_POT + Object.values(agents).reduce((s, a) => s + a.balance, 0);
  const basePrice = calcBasePrice(cfg.INITIAL_POT, cfg);

  return {
    cfg,
    roundId: 1,
    pot: cfg.INITIAL_POT,
    nextSeed: 0,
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
    ticks: 0,
    simTimeMs: 0,
    initialSupply,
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
  return state.price * (getCurrentPhase(state, cfg) === 'LATE' ? cfg.LATE_MULT : 1.0);
}

export function getPayoutRatio(totalPresses) {
  return Math.min(0.80, 0.60 + totalPresses * 0.005);
}

export function getRealROI(state, cfg = state.cfg || DEFAULT_CFG) {
  const eff = getEffectivePrice(state, cfg);
  return eff > 0 ? (state.pot * getPayoutRatio(state.totalPresses)) / eff : 0;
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

/**
 * Scales per-base-tick probability so expected press rate per second
 * remains consistent across different bot pace intervals.
 */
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

  ag.lastCall = state.simTimeMs;
  ag.balance -= paid;
  state.totalVolume += paid;
  state.pot += paid * cfg.POT_SHARE;
  state.nextSeed += paid * cfg.SEED_SHARE;
  state.houseRake += paid * cfg.FEE_SHARE;

  const toDiv = paid * cfg.DIV_SHARE;
  if (state.totalShares > 0) {
    state.profitPerShare += toDiv / state.totalShares;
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
  state.price += state.basePrice * cfg.PRICE_STEP_RATIO;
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
    `#${state.roundId}.${state.totalPresses} ${who} กด ฿${paid.toFixed(1)} ${tag}`.trim(),
    id === 'you' ? 'you' : '',
    recordLogs
  );

  const crashed = rng() < getCrashProb(state.totalPresses, cfg);
  if (crashed) {
    const summary = endRound(state, true, false, { recordLogs, recordHistory });
    return { pressed: true, crashed: true, paid, weight: w, roundSummary: summary };
  }
  return { pressed: true, crashed: false, paid, weight: w };
}

export function endRound(state, isCrash, byHardCap, opts = {}) {
  const { recordLogs = true, recordHistory = true } = opts;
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
    winAmount = state.pot * getPayoutRatio(state.totalPresses);
    let remaining = state.pot - winAmount;
    state.agents[state.leader].balance += winAmount;
    state.agents[state.leader].wins += 1;

    if (state.nextSeed > 0) {
      const need = Math.max(0, cfg.MIN_POT_TARGET - remaining);
      const pct = state.nextSeed * cfg.SEED_RELEASE_RATIO;
      const rel = Math.min(state.nextSeed, Math.max(need, pct));
      remaining += rel;
      state.nextSeed -= rel;
    }
    carryPot = remaining;
    const reason = byHardCap ? ' (Hard Cap)' : '';
    pushLog(state, `🏆 RND #${finishedRoundId} ${NAMES[state.leader]} ชนะ ฿${winAmount.toFixed(1)}${reason}`, 'win', recordLogs);
    state.lastBanner = {
      title: state.leader === 'you' ? '🏆 คุณชนะ!' : `🏆 ${NAMES[state.leader]} ชนะ!`,
      sub: `รับรางวัล ฿${winAmount.toFixed(2)}${reason}`,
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

  // Zero out round shares before computing post-round PnLs
  state.roundId += 1;
  state.pot = carryPot;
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
          recordLogs,
          recordHistory,
        });
      }
    } else if (id === 'dividend') {
      const d = state.agents.dividend;
      if (!late && state.totalPresses === 0 && rng() < adjProb(0.15, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
      } else if (!late && state.totalPresses < 12 && roi >= 2.0 && rng() < adjProb(0.08, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
      } else if (late && d.shares > 0 && roi >= 3.0 && rng() < adjProb(0.12, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
      }
    } else if (id === 'pumper') {
      const p = state.agents.pumper;
      if (!late && state.totalPresses >= 1 && p.presses < 10 && roi >= 3.0 && rng() < adjProb(0.08, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
      } else if (late && p.shares > 0 && roi >= 2.8 && rng() < adjProb(0.14, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
      }
    } else if (id === 'sniper') {
      if (late && roi >= 2.2 && rng() < adjProb(0.22, paceMs, cfg.BASE_PACE_MS)) {
        res = pressButton(state, id, { botRebuy, cdEnabled, rng, recordLogs, recordHistory });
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
