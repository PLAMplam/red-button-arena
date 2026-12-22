# Red Button Arena v4.1

A game-theory & economic simulation arena (**sim_v10** formula) upgraded with **Integer Fixed-Point Basis-Point Accounting**, **Anti-Death Spiral Low-Pot Recovery**, **Provably Fair SHA-256 Commit–Reveal**, and **1-Second Fair Batch Tick Multiplayer**.

## Core Mechanics (`sim_v10` + v4.1 Upgrades)
- **Exact Integer Split (`UNIT = 1_000_000`, BPS)**: `Pot 53%` • `Dividends 32%` • `Next-Round Seed 12%` • `Dev Fee 3%` (`to_pot = paid - to_fee - to_seed - to_div`, with dividend truncation dust swept back to Pot at round end).
- **Anti-Death Spiral (Low-Pot Recovery)**:
  - When `pot < MIN_POT_TARGET` (`50%` of starting pot), base winner payout adjusts from `60%` down to `40%` (`+0.5%` per press, max `80%`) and Seed release doubles from `25%` to `50%` to rapidly restore pool health.
- **Provably Fair (SHA-256 Commit–Reveal)**:
  - Each round commits `seedHash = SHA-256(serverSeed)` upfront while keeping `serverSeed` strictly server-side (`roomSecrets`).
  - Batch Tick queue ordering (`sha256(serverSeed:ord:tick:uid)`) and Crash rolls (`sha256(serverSeed:crash:presses)`) are 100% deterministic and verifiable in-browser once the round concludes.
- **Phases**:
  - **EARLY** (Presses 1–3): `1.0x` dividend share
  - **MID BONUS** (Presses 4–12): `2.0x` dividend share
  - **NORMAL** (Presses 13+): `1.0x` dividend share
  - **LATE** (`< 6s` remaining): `1.8x` press price, `0` dividend shares

## Project Structure
- `shared/engine.js` & `shared/simulator.js` — Shared deterministic engine, SHA-256 Provably Fair helpers, and Monte Carlo / Auto-Bot optimizer.
- `server.js` — Express server-authoritative Batch Tick multiplayer backend with transactional settlement.
- `python-server/main.py` — Hardened FastAPI Batch-Tick reference server (lock-safe reads, exact dust conservation, idle pause, bounded leaderboard).
- `src/` — React + TypeScript + Tailwind frontend (`SoloArena`, `OnlineArena`, `MonteCarloLab`, `ProvablyFairCard`, `HiDpiCharts`).
- `tests/engine.test.ts` — Vitest unit test suite covering NIST SHA-256 vectors, accounting invariants, Anti-Death Spiral, Provably Fair verification, and Monte Carlo stability.

## Development & Testing

```bash
# Install dependencies
bun install

# Run unit tests
bun run test

# Run 2,000-round Monte Carlo comparison (Anti-Death Spiral ON vs OFF)
bun run sim 2000

# Build production bundle
bun run build

# Start Node.js server
npm start
```
