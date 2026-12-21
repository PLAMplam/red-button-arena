# Red Button Arena v4

A game-theory & economic simulation arena (**sim_v10** formula) featuring manual & automated play against 3 distinct bot strategies (`DIV`, `PUMP`, `SNIP`), a fast Monte Carlo simulator with Parameter Sandbox, and a server-authoritative real-time Online Multiplayer Arena.

## Core Mechanics (`sim_v10`)
- **Revenue Split**: `Pot 53%` • `Dividends 32%` • `Next-Round Seed 12%` • `Dev Fee 3%`
  *(If no dividend shares exist yet in a round, the 32% dividend share rolls directly into the Pot.)*
- **Phases**:
  - **EARLY** (Presses 1–3): `1.0x` dividend share
  - **MID BONUS** (Presses 4–12): `2.0x` dividend share
  - **NORMAL** (Presses 13+): `1.0x` dividend share
  - **LATE** (`< 6s` remaining): `1.8x` press price, `0` dividend shares
- **Risk & Settlement**:
  - Escalating Crash probability (`1.2%` base + `0.05%` per press, capped at `25%`). On Crash, pending dividends are paid out and the Pot rolls over to the next round.
  - Hard Cap (`45s`) & Global Cooldown (`0.8s`, safely buffered against remaining time).
  - Strict zero-drift accounting invariant verified on every state transition.

## Features in v4
1. **Solo Arena v4**: `Space` keyboard shortcut, `1x`–`50x` simulation speed, pace-normalized Auto-Bot (`adjProb`) with **Stop-Loss**, **Take-Profit**, **Min Pot**, saved custom strategy presets, HiDPI Pot & 4-player PnL charts, `LATE` countdown audio/visual cues, and **CSV / JSON** export.
2. **Monte Carlo Lab & Parameter Sandbox**: Run up to 10,000+ deterministic seeded rounds, inspect EV/round, Win Rate, Dividends, Max Drawdown, and Invariant checks, tweak `sim_v10` parameters live, optimize Auto-Bot settings, and save benchmark reports.
3. **Online Multiplayer Arena**: Real-time synchronized rooms, server-authoritative press/timer/crash/payout transactions, custom room creation, and Global Leaderboard.

## Development & Testing

```bash
# Install dependencies
bun install

# Run unit tests (accounting invariants, phases, bots, Monte Carlo)
bun run test

# Run 2,000-round CLI Monte Carlo benchmark & bot optimizer
bun run sim 2000

# Build production bundle
bun run build

# Start Node.js server
npm start
```
