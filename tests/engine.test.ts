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
  getPayoutRatio,
  isLowPotMode,
  pendingDiv,
  pressButton,
  provablyFairCrashRoll,
  roundHistoryToCsv,
  sha256Hex,
  shouldMyBotTriggerRiskStop,
  sortBatchQueueProvablyFair,
  stepBots,
  topUpAgent,
  verifyRevealedRound,
} from '../shared/engine.js';
import { optimizeMyBot, runMonteCarlo } from '../shared/simulator.js';

describe('Red Button Arena v4.1 Engine (Integer BPS, Anti-Death Spiral, Provably Fair)', () => {
  it('computes standard NIST SHA-256 test vectors accurately', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('maintains strict accounting invariant on initial state and after presses', () => {
    const state = createInitialState();
    expect(checkInvariant(state).ok).toBe(true);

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

    for (let i = 0; i < 3; i++) {
      expect(getCurrentPhase(state)).toBe('EARLY');
      expect(getNextShareWeight(state)).toBe(1);
      state.simTimeMs += 200;
      pressButton(state, actors[i % 4], { rng: noCrashRng, cdEnabled: false });
    }

    for (let i = 3; i < 12; i++) {
      expect(getCurrentPhase(state)).toBe('MID');
      expect(getNextShareWeight(state)).toBe(2);
      state.simTimeMs += 200;
      pressButton(state, actors[i % 4], { rng: noCrashRng, cdEnabled: false });
    }

    expect(getCurrentPhase(state)).toBe('NORMAL');
    expect(getNextShareWeight(state)).toBe(1);

    const normalPrice = getEffectivePrice(state);
    state.timer = 5.0;
    expect(getCurrentPhase(state)).toBe('LATE');
    expect(getNextShareWeight(state)).toBe(0);
    expect(getEffectivePrice(state)).toBeCloseTo(normalPrice * DEFAULT_CFG.LATE_MULT, 5);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('activates Anti-Death Spiral (40% payout, 50% seed release) when pot < MIN_POT_TARGET', () => {
    const state = createInitialState();
    // Drop pot below MIN_POT_TARGET (500) and give nextSeed
    state.pot = 300;
    state.nextSeed = 200;
    state.initialSupply = 300 + 200 + 3000 + 2500 + 3000 + 3500;
    expect(isLowPotMode(state.pot, state.cfg)).toBe(true);
    expect(getPayoutRatio(0, state.pot, state.cfg)).toBeCloseTo(0.40, 6);
    expect(getPayoutRatio(0, 1000, state.cfg)).toBeCloseTo(0.60, 6);

    const noCrashRng = () => 0.99;
    pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    const potBeforeWin = state.pot;
    const seedBeforeWin = state.nextSeed;
    const summary = endRound(state, false, false);

    expect(summary.lowPotMode).toBe(true);
    expect(summary.winAmount).toBeCloseTo(potBeforeWin * 0.405, 4);
    // Low-pot mode releases at least 50% of nextSeed (or more to reach MIN_POT_TARGET)
    expect(state.nextSeed).toBeLessThanOrEqual(seedBeforeWin * 0.5 + 1e-6);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('produces verifiable Provably Fair commit-reveal seeds and deterministic batch ordering', () => {
    const state = createInitialState(DEFAULT_CFG, createSeededRng(999));
    const committedHash = state.seedHash;
    expect(committedHash).toHaveLength(64);

    // Batch ordering is deterministic for the same seed & tick
    const order1 = sortBatchQueueProvablyFair(['alice', 'bob', 'carol', 'dave'], state.serverSeed, 7);
    const order2 = sortBatchQueueProvablyFair(['dave', 'carol', 'bob', 'alice'], state.serverSeed, 7);
    expect(order1).toEqual(order2);

    // Crash roll is deterministic in [0, 1]
    const roll = provablyFairCrashRoll(state.serverSeed, 1);
    expect(roll).toBeGreaterThanOrEqual(0);
    expect(roll).toBeLessThanOrEqual(1);

    pressButton(state, 'you', { rng: () => 0.99, cdEnabled: false });
    endRound(state, false, false, { rng: createSeededRng(1000) });

    expect(state.lastRevealed).not.toBeNull();
    expect(state.lastRevealed?.seedHash).toBe(committedHash);
    const verification = verifyRevealedRound(state.lastRevealed);
    expect(verification.valid).toBe(true);
    expect(verification.computedHash).toBe(committedHash);
    // New round rotated to a fresh seed hash
    expect(state.seedHash).not.toBe(committedHash);
  });

  it('handles crash carry-over and dividend payout while keeping balance invariant', () => {
    const state = createInitialState();
    const noCrashRng = () => 0.99;
    pressButton(state, 'you', { rng: noCrashRng, cdEnabled: false });
    state.simTimeMs += 200;
    const crashedPress = pressButton(state, 'dividend', { rng: () => 0.0, cdEnabled: false });
    expect(crashedPress.crashed).toBe(true);
    expect(state.crashes).toBe(1);
    expect(state.roundId).toBe(2);
    expect(state.leader).toBeNull();
    expect(state.totalShares).toBe(0);
    expect(checkInvariant(state).ok).toBe(true);
  });

  it('keeps adjProb rate consistent across pace intervals', () => {
    const base = 0.1;
    const probAt1000 = adjProb(base, 1000, 250);
    const expected = 1 - Math.pow(1 - base, 4);
    expect(probAt1000).toBeCloseTo(expected, 10);
  });

  it('respects Auto-Bot stop-loss and take-profit guards', () => {
    const state = createInitialState();
    state.agents.you.balance = 2400;
    const sl = shouldMyBotTriggerRiskStop(state, { ...BUILTIN_PRESETS.bal, stopLoss: 500, takeProfit: 1000 });
    expect(sl.stopped).toBe(true);
    expect(sl.reason).toBe('STOP_LOSS');

    state.agents.you.balance = 4200;
    const tp = shouldMyBotTriggerRiskStop(state, { ...BUILTIN_PRESETS.bal, stopLoss: 500, takeProfit: 1000 });
    expect(tp.stopped).toBe(true);
    expect(tp.reason).toBe('TAKE_PROFIT');
  });

  it('updates totalRebuy on manual top-up and exports valid CSV with lowPotMode', () => {
    const state = createInitialState();
    topUpAgent(state, 'you', 1000);
    expect(state.agents.you.balance).toBe(4000);
    expect(checkInvariant(state).ok).toBe(true);

    pressButton(state, 'you', { rng: () => 0.99, cdEnabled: false });
    endRound(state, false, false);
    const csv = roundHistoryToCsv(state.roundHistory);
    expect(csv.split('\n').length).toBe(2);
    expect(csv).toContain('lowPotMode');
    expect(csv).toContain('WIN,you');
  });

  it('runs a 500-round seeded Monte Carlo simulation with Anti-Death Spiral and zero invariant drift', () => {
    const simWithAds = runMonteCarlo({ rounds: 500, paceMs: 900, cdEnabled: true, seed: 2026 });
    const simWithoutAds = runMonteCarlo({
      rounds: 500,
      paceMs: 900,
      cdEnabled: true,
      seed: 2026,
      cfg: { ANTI_DEATH_SPIRAL: false, MIN_POT_TARGET: 50 },
    });
    expect(simWithAds.invariantOk).toBe(true);
    expect(simWithoutAds.invariantOk).toBe(true);
    // Anti-Death Spiral significantly sustains average pot size!
    expect(simWithAds.avgPot).toBeGreaterThan(simWithoutAds.avgPot);
  });

  it('runs Auto-Bot optimizer across candidate strategies with valid invariants', () => {
    const opt = optimizeMyBot({ roundsPerCandidate: 100, seed: 77 });
    expect(opt.length).toBeGreaterThanOrEqual(6);
    expect(opt.every((r) => r.invariantOk)).toBe(true);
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
