import {
  ALL_AGENT_IDS,
  BUILTIN_PRESETS,
  DEFAULT_CFG,
  NAMES,
  checkInvariant,
  createInitialState,
  createSeededRng,
  endRound,
  getAgentPnl,
  normalizeConfig,
  stepBots,
} from './engine.js';

export function runMonteCarlo(options = {}) {
  const {
    rounds = 1000,
    paceMs = 900,
    cdEnabled = true,
    botRebuy = true,
    myBotOn = true,
    myBotCfg = BUILTIN_PRESETS.bal,
    cfg: cfgOverride = {},
    seed = null,
    samplePoints = 50,
  } = options;

  const cfg = normalizeConfig({ ...DEFAULT_CFG, ...cfgOverride });
  const rng = seed !== null && seed !== undefined ? createSeededRng(seed) : Math.random;
  const state = createInitialState(cfg);

  const peaks = { you: 0, dividend: 0, pumper: 0, sniper: 0 };
  const maxDrawdowns = { you: 0, dividend: 0, pumper: 0, sniper: 0 };
  const sampleStep = Math.max(1, Math.floor(rounds / samplePoints));
  const equityCurve = [{ round: 0, you: 0, dividend: 0, pumper: 0, sniper: 0, pot: cfg.INITIAL_POT }];

  let potSum = 0;
  let maxPot = cfg.INITIAL_POT;
  let totalRoundPresses = 0;
  let hardCapEnds = 0;
  let timeoutNoPress = 0;
  let invariantFailures = 0;
  let maxInvariantDiff = 0;

  const dtSec = paceMs / 1000;
  const dtMs = paceMs;

  for (let r = 0; r < rounds; r++) {
    let guard = 0;
    let finishedSummary = null;

    while (!finishedSummary && guard < 2000) {
      guard += 1;
      state.simTimeMs += dtMs;
      state.timer -= dtSec;
      state.roundElapsed += dtSec;
      if (state.globalCdMs > 0) {
        state.globalCdMs = Math.max(0, state.globalCdMs - dtMs);
      }

      if (state.timer <= 0) {
        finishedSummary = endRound(state, false, false, { recordLogs: false, recordHistory: false });
        if (finishedSummary.outcome === 'TIMEOUT') timeoutNoPress += 1;
      } else if (state.roundElapsed >= cfg.HARD_CAP_SEC) {
        finishedSummary = endRound(state, false, true, { recordLogs: false, recordHistory: false });
        hardCapEnds += 1;
      } else {
        const res = stepBots(state, {
          paceMs,
          myBotOn,
          myBotCfg,
          botRebuy,
          cdEnabled,
          rng,
          recordLogs: false,
          recordHistory: false,
        });
        const crashEvent = res.events.find((e) => e.crashed);
        if (crashEvent && crashEvent.roundSummary) {
          finishedSummary = crashEvent.roundSummary;
        }
      }
    }

    if (!finishedSummary) {
      finishedSummary = endRound(state, false, true, { recordLogs: false, recordHistory: false });
    }

    potSum += finishedSummary.endPot;
    if (finishedSummary.endPot > maxPot) maxPot = finishedSummary.endPot;
    totalRoundPresses += finishedSummary.totalPresses;

    const inv = checkInvariant(state);
    if (!inv.ok) invariantFailures += 1;
    if (Number.isFinite(inv.diff) && Math.abs(inv.diff) > maxInvariantDiff) {
      maxInvariantDiff = Math.abs(inv.diff);
    }

    for (const id of ALL_AGENT_IDS) {
      const pnl = getAgentPnl(state, id);
      if (pnl > peaks[id]) peaks[id] = pnl;
      const dd = peaks[id] - pnl;
      if (dd > maxDrawdowns[id]) maxDrawdowns[id] = dd;
    }

    if ((r + 1) % sampleStep === 0 || r === rounds - 1) {
      equityCurve.push({
        round: r + 1,
        you: getAgentPnl(state, 'you'),
        dividend: getAgentPnl(state, 'dividend'),
        pumper: getAgentPnl(state, 'pumper'),
        sniper: getAgentPnl(state, 'sniper'),
        pot: finishedSummary.endPot,
      });
    }
  }

  const finalInv = checkInvariant(state);
  const agents = ALL_AGENT_IDS.map((id) => {
    const a = state.agents[id];
    const netPnl = getAgentPnl(state, id);
    return {
      id,
      name: NAMES[id],
      balance: a.balance,
      rebuy: a.rebuy,
      wins: a.wins,
      winRate: rounds > 0 ? (a.wins / rounds) * 100 : 0,
      totalPresses: a.totalPresses,
      avgPressesPerRound: rounds > 0 ? a.totalPresses / rounds : 0,
      totalDivs: a.totalDivs,
      netPnl,
      evPerRound: rounds > 0 ? netPnl / rounds : 0,
      maxDrawdown: maxDrawdowns[id],
    };
  });

  const sortedByPnl = [...agents].sort((a, b) => b.netPnl - a.netPnl);

  return {
    rounds,
    paceMs,
    cdEnabled,
    cfg,
    avgPot: rounds > 0 ? potSum / rounds : 0,
    maxPot,
    avgPressesPerRound: rounds > 0 ? totalRoundPresses / rounds : 0,
    crashes: state.crashes,
    crashRate: rounds > 0 ? (state.crashes / rounds) * 100 : 0,
    hardCapEnds,
    timeoutNoPress,
    houseRake: state.houseRake,
    totalVolume: state.totalVolume,
    finalPot: state.pot,
    finalSeed: state.nextSeed,
    invariantOk: finalInv.ok && invariantFailures === 0,
    invariantFailures,
    maxInvariantDiff,
    topAgent: sortedByPnl[0]?.name || 'N/A',
    agents,
    equityCurve,
  };
}

export function optimizeMyBot(options = {}) {
  const { roundsPerCandidate = 400, paceMs = 900, cdEnabled = true, cfg = {}, seed = 1337 } = options;

  const candidates = [
    { label: 'DIV Hunter (Early+Mid)', early: true, mid: true, normal: false, late: false, roi: 2.0, max: 8, prob: 0.12 },
    { label: 'Pure EARLY Div', early: true, mid: false, normal: false, late: false, roi: 1.8, max: 4, prob: 0.16 },
    { label: 'MID 2x Specialist', early: false, mid: true, normal: false, late: false, roi: 2.5, max: 9, prob: 0.14 },
    { label: 'MID+LATE Hybrid', early: false, mid: true, normal: false, late: true, roi: 2.6, max: 10, prob: 0.12 },
    { label: 'Sharp Sniper (LATE)', early: false, mid: false, normal: false, late: true, roi: 2.2, max: 5, prob: 0.25 },
    { label: 'High-ROI Sniper', early: false, mid: false, normal: false, late: true, roi: 3.5, max: 4, prob: 0.28 },
    { label: 'Conservative Balanced', early: true, mid: true, normal: false, late: true, roi: 3.2, max: 8, prob: 0.10 },
    { label: 'Aggressive All-Phase', early: true, mid: true, normal: true, late: true, roi: 2.0, max: 14, prob: 0.15 },
  ];

  const results = candidates.map((cand, idx) => {
    const myBotCfg = {
      ...cand,
      stopLoss: 0,
      takeProfit: 0,
      minPot: 0,
      normalizePace: true,
    };
    const sim = runMonteCarlo({
      rounds: roundsPerCandidate,
      paceMs,
      cdEnabled,
      myBotOn: true,
      myBotCfg,
      cfg,
      seed: seed + idx * 97,
      samplePoints: 10,
    });
    const youStats = sim.agents.find((a) => a.id === 'you');
    return {
      label: cand.label,
      config: myBotCfg,
      netPnl: youStats.netPnl,
      evPerRound: youStats.evPerRound,
      winRate: youStats.winRate,
      totalDivs: youStats.totalDivs,
      maxDrawdown: youStats.maxDrawdown,
      invariantOk: sim.invariantOk,
    };
  });

  results.sort((a, b) => b.evPerRound - a.evPerRound);
  return results;
}
