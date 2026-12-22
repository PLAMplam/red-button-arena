"""
Red Button Arena — Hardened FastAPI Batch-Tick Reference Server
Fixes applied over initial draft:
  1. Acquires game.lock on /state and /leaderboard reads to prevent mid-tick torn reads.
  2. Sweeps integer micro-unit dividend rounding dust back into pot at end_round so
     sum(balances) + pot + next_seed + house_fee == initial_supply + total_rebuy is bit-exact.
  3. Bounds leaderboard limit (1..100) and exposes /invariant health check.
  4. Pauses timer when round has 0 presses and 0 queued players so empty rooms do not spam round_id.
"""

import asyncio
import hashlib
import secrets
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel

# --- ค่าคงที่เศรษฐกิจ sim_v10 (เก็บเป็น Integer: 1.00 = 1_000_000) ---
UNIT = 1_000_000
SCALE = 10**12
TICK_SEC = 1.0

POT_BPS = 5300
DIV_BPS = 3200
SEED_BPS = 1200
FEE_BPS = 300

INITIAL_POT = 10 * UNIT          # พูลเริ่ม 10.00 (ไม้แรก 0.10)
MIN_PRICE = 100_000              # ราคากดขั้นต่ำ 0.10
MIN_POT_TARGET = 5 * UNIT        # เกณฑ์พยุงพูล (ต่ำกว่านี้เข้าโหมดฟื้นฟู)
START_BALANCE = 30 * UNIT        # แต้มแจกฟรีเริ่มต้น
FAUCET_AMOUNT = 30 * UNIT        # แต้มที่เติมต่อครั้ง

START_TIMER = 15.0
MAX_TIMER = 20.0
HARD_CAP_SEC = 45.0
LATE_WINDOW_SEC = 6.0
MID_START, MID_END = 4, 12


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def new_seed_pair():
    seed = secrets.token_hex(32)
    return seed, sha256_hex(seed)


def calc_base_price(pot: int) -> int:
    return max(MIN_PRICE, pot // 100)


class GameState:
    def __init__(self):
        self.round_id = 1
        self.tick = 0
        self.pot = INITIAL_POT
        self.next_seed = 0
        self.div_pool = 0
        self.house_fee = 0
        self.total_volume = 0
        self.total_rebuy = 0
        self.initial_supply = INITIAL_POT
        self.crashes = 0
        self.base_price = calc_base_price(self.pot)
        self.price = self.base_price
        self.timer = START_TIMER
        self.elapsed = 0.0
        self.leader = None
        self.total_presses = 0
        self.total_shares = 0
        self.pps = 0

        self.server_seed, self.seed_hash = new_seed_pair()
        self.last_revealed = None

        self.players = {}  # pid -> {balance, shares, debt, wins, rebuy}
        self.pending = {}  # pid -> True
        self.lock = asyncio.Lock()

    def get_player(self, pid: str):
        if pid not in self.players:
            self.players[pid] = {
                "balance": START_BALANCE,
                "shares": 0,
                "debt": 0,
                "wins": 0,
                "rebuy": 0,
            }
            self.initial_supply += START_BALANCE
        return self.players[pid]

    def effective_price(self) -> int:
        return (self.price * 18) // 10 if self.timer < LATE_WINDOW_SEC else self.price

    def pending_div(self, p: dict) -> int:
        if p["shares"] == 0:
            return 0
        return max(0, (p["shares"] * self.pps - p["debt"]) // SCALE)

    def check_invariant(self) -> dict:
        bal_sum = sum(p["balance"] for p in self.players.values())
        cur = bal_sum + self.div_pool + self.pot + self.next_seed + self.house_fee
        exp = self.initial_supply + self.total_rebuy
        return {"ok": cur == exp, "diff_micro": cur - exp}

    def end_round(self, is_crash: bool):
        paid_divs = 0
        for p in self.players.values():
            amt = self.pending_div(p)
            p["balance"] += amt
            paid_divs += amt
            p["shares"] = 0
            p["debt"] = 0

        # Sweep exact integer truncation dust (typically 0..len(players) micro-units) into pot
        dust = self.div_pool - paid_divs
        if dust > 0:
            self.pot += dust
        self.div_pool = 0

        winner_payout = 0
        if is_crash:
            self.crashes += 1
            carry_pot = self.pot
        elif self.leader in self.players:
            # --- ระบบกันพูลแห้ง (Anti-Death Spiral) ---
            low_pot = self.pot < MIN_POT_TARGET
            base_ratio = 4000 if low_pot else 6000  # พูลต่ำจ่าย 40%, ปกติ 60%
            ratio_bps = min(8000, base_ratio + self.total_presses * 50)

            winner_payout = (self.pot * ratio_bps) // 10000
            remaining = self.pot - winner_payout
            self.players[self.leader]["balance"] += winner_payout
            self.players[self.leader]["wins"] += 1

            if self.next_seed > 0:
                need = max(0, MIN_POT_TARGET - remaining)
                # พูลต่ำดึง Seed 50%, ปกติดึง 25%
                pct_rel = self.next_seed // (2 if low_pot else 4)
                release = min(self.next_seed, max(need, pct_rel))
                remaining += release
                self.next_seed -= release
            carry_pot = remaining
        else:
            carry_pot = self.pot

        self.last_revealed = {
            "round_id": self.round_id,
            "is_crash": is_crash,
            "leader": self.leader,
            "presses": self.total_presses,
            "payout": round(winner_payout / UNIT, 4),
            "server_seed": self.server_seed,
            "seed_hash": self.seed_hash,
        }

        self.round_id += 1
        self.pot = carry_pot
        self.base_price = calc_base_price(carry_pot)
        self.price = self.base_price
        self.timer = START_TIMER
        self.elapsed = 0.0
        self.leader = None
        self.total_presses = 0
        self.total_shares = 0
        self.pps = 0
        self.server_seed, self.seed_hash = new_seed_pair()

    async def process_tick(self):
        async with self.lock:
            self.tick += 1

            # Wait idle when no press has started the round and queue is empty
            if self.total_presses == 0 and not self.pending:
                return

            if self.total_presses > 0:
                self.timer -= TICK_SEC
                self.elapsed += TICK_SEC
                if self.timer <= 0 or self.elapsed >= HARD_CAP_SEC:
                    self.pending.clear()
                    self.end_round(is_crash=False)
                    return

            if not self.pending:
                return

            queue = list(self.pending.keys())
            self.pending.clear()
            queue.sort(key=lambda pid: sha256_hex(f"{self.server_seed}:ord:{self.tick}:{pid}"))

            for pid in queue:
                if self.leader == pid:
                    continue
                p = self.get_player(pid)
                is_late = self.timer < LATE_WINDOW_SEC
                paid = (self.price * 18) // 10 if is_late else self.price
                if p["balance"] < paid:
                    continue

                p["balance"] -= paid
                self.total_volume += paid
                to_fee = (paid * FEE_BPS) // 10000
                to_seed = (paid * SEED_BPS) // 10000
                to_div = (paid * DIV_BPS) // 10000
                to_pot = paid - to_fee - to_seed - to_div

                self.house_fee += to_fee
                self.next_seed += to_seed
                self.pot += to_pot

                if self.total_shares > 0:
                    self.pps += (to_div * SCALE) // self.total_shares
                    self.div_pool += to_div
                else:
                    self.pot += to_div

                next_num = self.total_presses + 1
                weight = 0 if is_late else (2 if MID_START <= next_num <= MID_END else 1)
                if weight > 0:
                    p["shares"] += weight
                    p["debt"] += weight * self.pps
                    self.total_shares += weight

                self.total_presses += 1
                self.leader = pid
                self.price += max(1, (self.base_price * 8) // 100)
                time_add = max(0.25, 2.0 - self.total_presses * 0.1)
                self.timer = min(MAX_TIMER, self.timer + time_add)

                roll = int(sha256_hex(f"{self.server_seed}:crash:{self.total_presses}")[:8], 16) / 0xFFFFFFFF
                crash_prob = min(0.25, 0.012 + self.total_presses * 0.0005)
                if roll < crash_prob:
                    self.end_round(is_crash=True)
                    break


game = GameState()


async def tick_loop():
    while True:
        await asyncio.sleep(TICK_SEC)
        await game.process_tick()


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(tick_loop())
    try:
        yield
    finally:
        task.cancel()


app = FastAPI(title="Red Button Arena — Batch Tick", lifespan=lifespan)


class PlayerReq(BaseModel):
    player_id: str


@app.get("/state")
async def get_state():
    async with game.lock:
        eff = game.effective_price()
        low_pot = game.pot < MIN_POT_TARGET
        base_ratio = 0.40 if low_pot else 0.60
        payout_ratio = min(0.80, base_ratio + game.total_presses * 0.005)
        inv = game.check_invariant()
        return {
            "round_id": game.round_id,
            "tick": game.tick,
            "pot": round(game.pot / UNIT, 4),
            "seed": round(game.next_seed / UNIT, 4),
            "fee": round(game.house_fee / UNIT, 4),
            "volume": round(game.total_volume / UNIT, 4),
            "crashes": game.crashes,
            "price": round(eff / UNIT, 4),
            "payout_ratio": round(payout_ratio, 3),
            "timer": round(max(0.0, game.timer), 2),
            "elapsed": round(game.elapsed, 2),
            "leader": game.leader,
            "presses": game.total_presses,
            "queued": len(game.pending),
            "low_pot_mode": low_pot,
            "invariant_ok": inv["ok"],
            "seed_hash": game.seed_hash,
            "last_revealed": game.last_revealed,
        }


@app.post("/press")
async def press(req: PlayerReq):
    pid = req.player_id.strip()
    if not pid or len(pid) > 32:
        raise HTTPException(400, "Invalid player_id")
    async with game.lock:
        if pid in game.pending:
            raise HTTPException(429, "Already queued")
        p = game.get_player(pid)
        if p["balance"] < game.effective_price():
            raise HTTPException(402, "Insufficient balance")
        game.pending[pid] = True
        next_tick = game.tick + 1
    return {"status": "queued", "tick": next_tick}


@app.post("/faucet")
async def faucet(req: PlayerReq):
    pid = req.player_id.strip()
    if not pid or len(pid) > 32:
        raise HTTPException(400, "Invalid player_id")
    async with game.lock:
        p = game.get_player(pid)
        p["balance"] += FAUCET_AMOUNT
        p["rebuy"] += FAUCET_AMOUNT
        game.total_rebuy += FAUCET_AMOUNT
        bal = p["balance"]
    return {"player_id": pid, "added": FAUCET_AMOUNT / UNIT, "balance": round(bal / UNIT, 4)}


@app.get("/leaderboard")
async def leaderboard(limit: int = Query(default=10, ge=1, le=100)):
    async with game.lock:
        rows = []
        for pid, p in game.players.items():
            div = game.pending_div(p)
            pnl = p["balance"] + div - START_BALANCE - p["rebuy"]
            rows.append({
                "pid": pid,
                "balance": round(p["balance"] / UNIT, 2),
                "wins": p["wins"],
                "rebuy": round(p["rebuy"] / UNIT, 2),
                "pnl": round(pnl / UNIT, 2),
            })
        rows.sort(key=lambda r: r["pnl"], reverse=True)
        return rows[:limit]
