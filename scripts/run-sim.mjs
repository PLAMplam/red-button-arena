import { optimizeMyBot, runMonteCarlo } from '../shared/simulator.js';

const rounds = Number(process.argv[2] || 2000);
console.log(`\n=== Red Button Arena v4.1 — Anti-Death Spiral ON vs OFF (${rounds} rounds) ===`);
const onRes = runMonteCarlo({ rounds, paceMs: 900, cdEnabled: true, seed: 2026 });
const offRes = runMonteCarlo({
  rounds,
  paceMs: 900,
  cdEnabled: true,
  seed: 2026,
  cfg: { ANTI_DEATH_SPIRAL: false, MIN_POT_TARGET: 50, MIN_PRICE: 1.0 },
});

console.table([
  {
    Mode: 'Anti-Death Spiral ON (v4.1)',
    Invariant: onRes.invariantOk ? 'OK' : 'FAIL',
    'Avg Pot (฿)': Number(onRes.avgPot.toFixed(1)),
    'Max Pot (฿)': Number(onRes.maxPot.toFixed(1)),
    'Crash %': Number(onRes.crashRate.toFixed(2)),
    'Total Vol (฿)': Math.round(onRes.totalVolume),
    'House Rake (฿)': Number(onRes.houseRake.toFixed(1)),
  },
  {
    Mode: 'Classic v3 (ADS OFF)',
    Invariant: offRes.invariantOk ? 'OK' : 'FAIL',
    'Avg Pot (฿)': Number(offRes.avgPot.toFixed(1)),
    'Max Pot (฿)': Number(offRes.maxPot.toFixed(1)),
    'Crash %': Number(offRes.crashRate.toFixed(2)),
    'Total Vol (฿)': Math.round(offRes.totalVolume),
    'House Rake (฿)': Number(offRes.houseRake.toFixed(1)),
  },
]);

console.log('\n=== Per-Agent Breakdown (v4.1 Anti-Death Spiral ON) ===');
console.table(
  onRes.agents.map((a) => ({
    Agent: a.name,
    'Net PnL (฿)': Number(a.netPnl.toFixed(1)),
    'EV/Rnd (฿)': Number(a.evPerRound.toFixed(2)),
    'Win %': Number(a.winRate.toFixed(1)),
    'Divs (฿)': Number(a.totalDivs.toFixed(1)),
    'Max DD (฿)': Number(a.maxDrawdown.toFixed(1)),
    Rebuy: a.rebuy,
  }))
);

console.log('\n=== Auto-Bot Strategy Optimizer (500 rounds/candidate, v4.1) ===');
const opt = optimizeMyBot({ roundsPerCandidate: 500, paceMs: 900, cdEnabled: true, seed: 2026 });
console.table(
  opt.map((o) => ({
    Strategy: o.label,
    'EV/Rnd (฿)': Number(o.evPerRound.toFixed(2)),
    'Net PnL (฿)': Number(o.netPnl.toFixed(1)),
    'Win %': Number(o.winRate.toFixed(1)),
    'Divs (฿)': Number(o.totalDivs.toFixed(1)),
    'Max DD (฿)': Number(o.maxDrawdown.toFixed(1)),
  }))
);
