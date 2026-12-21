import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PRESETS,
  DEFAULT_CFG,
  adjProb,
  checkInvariant,
  createInitialState,
  createSeededRng,
  endRound,
  getCurrentPhase,
  getEffectivePrice,
  getNextShareWeight,
  pendingDiv,
  pressButton,
  roundHistoryToCsv,
  shouldMyBotTriggerRiskStop,
  stepBots,
  topUpAgent,
} from '../shared/engine.js';
import { optimizeMyBot, runMonteCarlo } from '../shared/simulator.js';

describe('Red Button Arena v4 Engine', () => {
  it('maintains strict accounting invariant on initial state and after presses', () => {
    const state = createInitialState();
    expect(checkInvariant(state).ok).toBe(true);

    // Deterministic non-crashing RNG (always returns 0.99 > crash prob)
    const noCrashRng = () => 0.99;

    // Press 1 (EARLY): no existing shares -> 32% div goes into pot!
    const p1 = pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    expect(p1.pressed).toBe(true);
    expect(p1.crashed).toBe(false);
    expect(p1.weight).toBe(1);
    expect(state.pot).toBeCloseTo(1000 + 10 * (0.53 + 0.32), 6);
    expect(checkInvariant(state).ok).toBe(true);

    // Press 2 (EARLY) by dividend bot -> pays dividends to 'you'
    state.simTimeMs += 200;
    const p2 = pressButton(state, 'dividend', { rng: noCrashRng, cdEnabled: false });
    expect(p2.pressed).toBe(true);
    expect(pendingDiv(state, 'you')).toBeGreaterThan(0);
    expect(pendingDiv(state, 'dividend')).toBeCloseTo(0, 9);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('transitions phases accurately: EARLY -> MID (2x) -> NORMAL (1x) -> LATE (1.8x, 0 shares)', () => {
    const state = createInitialState();
    const noCrashRng = () => 0.99;
    const actors = ['you', 'dividend', 'pumper', 'sniper'] as const;

    // Presses 1..3 => EARLY (weight 1)
    for (let i = 0; i < 3; i++) {
      expect(getCurrentPhase(state)).toBe('EARLY');
      expect(getNextShareWeight(state)).toBe(1);
      state.simTimeMs += 200;
      pressButton(state, actors[i % 4], { rng: noCrashRng, cdEnabled: false });
    }

    // Presses 4..12 => MID (weight 2)
    for (let i = 3; i < 12; i++) {
      expect(getCurrentPhase(state)).toBe('MID');
      expect(getNextShareWeight(state)).toBe(2);
      state.simTimeMs += 200;
      pressButton(state, actors[i % 4], { rng: noCrashRng, cdEnabled: false });
    }

    // Press 13 => NORMAL (weight 1)
    expect(getCurrentPhase(state)).toBe('NORMAL');
    expect(getNextShareWeight(state)).toBe(1);

    // Drop timer below LATE_WINDOW_SEC => LATE (0 shares, 1.8x price)
    const normalPrice = getEffectivePrice(state);
    state.timer = 5.0;
    expect(getCurrentPhase(state)).toBe('LATE');
    expect(getNextShareWeight(state)).toBe(0);
    expect(getEffectivePrice(state)).toBeCloseTo(normalPrice * DEFAULT_CFG.LATE_MULT, 6);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('handles crash carry-over and dividend payout while keeping balance invariant', () => {
    const state = createInitialState();
    const noCrashRng = () => 0.99;
    pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    state.simTimeMs += 200;
    // Force crash on next press (rng = 0.0 < BASE_CRASH)
    const crashedPress = pressButton(state, 'dividend', { rng: () => 0.0, cdEnabled: false });
    expect(crashedPress.crashed).toBe(true);
    expect(state.crashes).toBe(1);
    expect(state.roundId).toBe(2);
    expect(state.leader).toBeNull();
    expect(state.totalShares).toBe(0);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('releases seed properly on normal round win and preserves invariant', () => {
    const state = createInitialState();
    const noCrashRng = () => 0.99;
    pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    state.simTimeMs += 200;
    pressButton(state, 'sniper', { rng: noCrashRng, cdEnabled: false });

    const seedBefore = state.nextSeed;
    expect(seedBefore).toBeGreaterThan(0);

    const summary = endRound(state, false, false);
    expect(summary.outcome).toBe('WIN');
    expect(summary.winner).toBe('sniper');
    expect(state.nextSeed).toBeLessThan(seedBefore);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('keeps adjProb rate consistent across pace intervals (v3 myBot pace bug fix)', () => {
    const base = 0.1;
    // 4 ticks of 250ms should equal 1 tick of 1000ms
    const probAt1000 = adjProb(base, 1000, 250);
    const expected = 1 - Math.pow(1 - base, 4);
    expect(probAt1000).toBeCloseTo(expected, 10);
  });

  it('respects Auto-Bot stop-loss and take-profit guards', () => {
    const state = createInitialState();
    state.agents.you.balance = 2400; // PnL = -600
    const sl = shouldMyBotTriggerRiskStop(state, { ...BUILTIN_PRESETS.bal, stopLoss: 500, takeProfit: 1000 });
    expect(sl.stopped).toBe(true);
    expect(sl.reason).toBe('STOP_LOSS');

    state.agents.you.balance = 4200; // PnL = +1200
    const tp = shouldMyBotTriggerRiskStop(state, { ...BUILTIN_PRESETS.bal, stopLoss: 500, takeProfit: 1000 });
    expect(tp.stopped).toBe(true);
    expect(tp.reason).toBe('TAKE_PROFIT');
  });

  it('updates totalRebuy on manual top-up and exports valid CSV', () => {
    const state = createInitialState();
    topUpAgent(state, 'you', 1000);
    expect(state.agents.you.balance).toBe(4000);
    expect(checkInvariant(state).ok).toBe(true);

    const noCrashRng = () => 0.99;
    pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    endRound(state, false, false);
    const csv = roundHistoryToCsv(state.roundHistory);
    expect(csv.split('\n').length).toBe(2);
    expect(csv).toContain('WIN,you');
  });

  it('runs a 500-round seeded Monte Carlo simulation with zero invariant drift', () => {
    const sim = runMonteCarlo({ rounds: 500, paceMs: 900, cdEnabled: true, seed: 2026 });
    expect(sim.rounds).toBe(500);
    expect(sim.invariantOk).toBe(true);
    expect(sim.invariantFailures).toBe(0);
    expect(sim.totalVolume).toBeGreaterThan(0);
    expect(sim.houseRake).toBeCloseTo(sim.totalVolume * DEFAULT_CFG.FEE_SHARE, 4);
    expect(sim.agents.length).toBe(4);
  });

  it('runs Auto-Bot optimizer across candidate strategies with valid invariants', () => {
    const opt = optimizeMyBot({ roundsPerCandidate: 100, seed: 77 });
    expect(opt.length).toBeGreaterThanOrEqual(6);
    expect(opt.every((r) => r.invariantOk)).toBe(true);
    // Sorted descending by EV per round
    for (let i = 1; i < opt.length; i++) {
      expect(opt[i - 1].evPerRound).toBeGreaterThanOrEqual(opt[i].evPerRound);
    }
  });

  it('normalizes myBot pace inside stepBots cleanly', () => {
    const state = createInitialState();
    const rng = createSeededRng(123);
    const res = stepBots(state, {
      paceMs: 900,
      myBotOn: true,
      myBotCfg: { ...BUILTIN_PRESETS.bal, prob: 0.99 },
      rng,
    });
    expect(res.riskStop).toBeNull();
    expect(checkInvariant(state).ok).toBe(true);
  });
});
