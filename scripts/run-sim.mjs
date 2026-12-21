import { optimizeMyBot, runMonteCarlo } from '../shared/simulator.js';

const rounds = Number(process.argv[2] || 2000);
console.log(`\n=== Red Button Arena v4 — Monte Carlo (${rounds} rounds, sim_v10) ===`);
const res = runMonteCarlo({ rounds, paceMs: 900, cdEnabled: true, seed: 2026 });
console.log(
  `Invariant: ${res.invariantOk ? 'OK' : 'FAIL'} (maxDiff=${res.maxInvariantDiff.toExponential(2)}) | ` +
    `Avg Pot: ฿${res.avgPot.toFixed(1)} | Crash Rate: ${res.crashRate.toFixed(2)}% | ` +
    `Total Vol: ฿${Math.round(res.totalVolume).toLocaleString()} | House Rake: ฿${res.houseRake.toFixed(1)}`
);
console.table(
  res.agents.map((a) => ({
    Agent: a.name,
    'Net PnL (฿)': Number(a.netPnl.toFixed(1)),
    'EV/Rnd (฿)': Number(a.evPerRound.toFixed(2)),
    'Win %': Number(a.winRate.toFixed(1)),
    'Divs (฿)': Number(a.totalDivs.toFixed(1)),
    'Max DD (฿)': Number(a.maxDrawdown.toFixed(1)),
    Rebuy: a.rebuy,
  }))
);

console.log('\n=== Auto-Bot Strategy Optimizer (500 rounds/candidate) ===');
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
