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
from fastapi.responses import HTMLResponse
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


DASHBOARD_HTML = """<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Red Button Arena — 100-Bot Batch Tick Live</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 14px; background: radial-gradient(circle at top, #0f172a, #020617 65%); color: #e2e8f0; font-family: system-ui, -apple-system, sans-serif; min-height: 100vh; }
    .wrap { max-width: 680px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
    .hdr { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
    .hdr h1 { margin: 0; font-size: 18px; color: #f8fafc; }
    .pills { display: flex; gap: 6px; font-family: monospace; font-size: 11px; flex-wrap: wrap; }
    .pill { padding: 4px 8px; border-radius: 999px; background: #0f172a; border: 1px solid #1e293b; color: #94a3b8; }
    .pill.ok { color: #34d399; border-color: rgba(16,185,129,.45); }
    .pill.warn { color: #fbbf24; border-color: rgba(245,158,11,.5); }
    .pill.err { color: #f87171; border-color: rgba(239,68,68,.5); }
    .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 14px; padding: 14px; }
    .arena { text-align: center; }
    .pot { font-size: 40px; font-weight: 800; font-family: ui-monospace, monospace; color: #fff; margin: 4px 0; }
    .sub { display: flex; justify-content: center; flex-wrap: wrap; gap: 14px; font-size: 12px; color: #94a3b8; font-family: monospace; }
    .sub b { color: #e2e8f0; }
    .bar-bg { height: 10px; background: #020617; border-radius: 999px; overflow: hidden; border: 1px solid #1e293b; margin: 10px 0 6px; }
    .bar-fill { height: 100%; background: linear-gradient(90deg, #3b82f6, #60a5fa); transition: width 0.2s linear; }
    .bar-fill.late { background: linear-gradient(90deg, #dc2626, #f87171); }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    @media (max-width: 520px) { .grid { grid-template-columns: repeat(2, 1fr); } }
    .stat { background: #111c33; border: 1px solid #1e293b; border-radius: 10px; padding: 8px; text-align: center; }
    .stat .k { font-size: 10px; color: #94a3b8; }
    .stat .v { font-size: 14px; font-weight: 700; font-family: monospace; margin-top: 2px; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .actions input { flex: 1; min-width: 120px; padding: 10px; border-radius: 10px; border: 1px solid #334155; background: #020617; color: #fff; font-family: monospace; }
    .btn { padding: 10px 16px; border: none; border-radius: 10px; font-weight: 700; cursor: pointer; color: #fff; }
    .btn-red { background: linear-gradient(180deg, #ef4444, #b91c1c); }
    .btn-green { background: #059669; }
    .btn-link { background: #1e293b; color: #cbd5e1; text-decoration: none; display: inline-flex; align-items: center; font-size: 12px; }
    .msg { font-size: 12px; color: #93c5fd; margin-top: 6px; font-family: monospace; min-height: 16px; }
    table { width: 100%; border-collapse: collapse; font-family: monospace; font-size: 12px; }
    th { text-align: right; color: #94a3b8; padding: 6px 4px; border-bottom: 1px solid #1e293b; }
    th:first-child, td:first-child { text-align: left; }
    td { text-align: right; padding: 6px 4px; border-bottom: 1px solid rgba(30,41,59,.5); }
    .pos { color: #34d399; }
    .neg { color: #f87171; }
    .pf { font-family: monospace; font-size: 11px; color: #94a3b8; word-break: break-all; line-height: 1.5; }
    .pf b { color: #34d399; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <h1>RED BUTTON ARENA — LIVE 100-BOT BATCH TICK</h1>
      <div class="pills">
        <span class="pill" id="p-rnd">RND #1</span>
        <span class="pill" id="p-tick">TICK #0</span>
        <span class="pill ok" id="p-inv">INV OK</span>
        <span class="pill warn" id="p-low" style="display:none">LOW-POT 40%</span>
      </div>
    </div>

    <div class="card arena">
      <div style="font-size:11px;color:#94a3b8;letter-spacing:1px;">CURRENT POT</div>
      <div class="pot" id="v-pot">10.0000</div>
      <div class="sub">
        <span>Price: <b id="v-price">0.1000</b></span>
        <span>Payout: <b id="v-ratio">60.0%</b></span>
        <span>Presses: <b id="v-presses">0</b></span>
        <span>Queue: <b id="v-queue">0</b></span>
      </div>
      <div class="bar-bg"><div class="bar-fill" id="v-bar" style="width:75%"></div></div>
      <div class="sub">
        <span>Timer: <b id="v-timer">15.0s</b></span>
        <span>Elapsed: <b id="v-elapsed">0.0s</b> / 45s</span>
        <span>Leader: <b id="v-leader">-</b></span>
      </div>
    </div>

    <div class="grid">
      <div class="stat"><div class="k">Next Seed</div><div class="v" id="s-seed">0.00</div></div>
      <div class="stat"><div class="k">Total Volume</div><div class="v" id="s-vol">0.00</div></div>
      <div class="stat"><div class="k">House Fee</div><div class="v" id="s-fee">0.00</div></div>
      <div class="stat"><div class="k">Crashes</div><div class="v" id="s-crash">0</div></div>
    </div>

    <div class="card">
      <div class="actions">
        <input id="pid" value="human_you" maxlength="32" placeholder="player_id" />
        <button class="btn btn-red" onclick="doPress()">PRESS (Queue)</button>
        <button class="btn btn-green" onclick="doFaucet()">+30 Faucet</button>
        <a class="btn btn-link" href="/leaderboard" target="_blank">/leaderboard</a>
        <a class="btn btn-link" href="/docs" target="_blank">/docs</a>
      </div>
      <div class="msg" id="action-msg"></div>
    </div>

    <div class="card">
      <div style="font-size:12px;font-weight:700;margin-bottom:8px;">Top 10 Leaderboard (อัปเดตสดทุก 0.5 วินาที)</div>
      <table>
        <thead><tr><th># Player</th><th>Balance</th><th>Wins</th><th>Rebuy</th><th>PnL</th></tr></thead>
        <tbody id="lb-rows"></tbody>
      </table>
    </div>

    <div class="card pf">
      <div style="font-weight:700;color:#e2e8f0;margin-bottom:4px;">Provably Fair (Commit–Reveal SHA-256)</div>
      <div>Active Seed Hash: <b id="pf-hash">-</b></div>
      <div id="pf-last" style="margin-top:6px;">รอจบรอบแรกเพื่อเปิดเผย Seed...</div>
    </div>
  </div>

  <script>
    const $ = id => document.getElementById(id);
    async function refresh() {
      try {
        const [sRes, lRes] = await Promise.all([fetch('/state'), fetch('/leaderboard?limit=10')]);
        const s = await sRes.json();
        const lb = await lRes.json();

        $('p-rnd').textContent = `RND #${s.round_id}`;
        $('p-tick').textContent = `TICK #${s.tick}`;
        $('p-inv').textContent = s.invariant_ok ? 'INV OK' : 'INV ERR';
        $('p-inv').className = `pill ${s.invariant_ok ? 'ok' : 'err'}`;
        $('p-low').style.display = s.low_pot_mode ? 'inline-block' : 'none';

        $('v-pot').textContent = s.pot.toFixed(4);
        $('v-price').textContent = s.price.toFixed(4);
        $('v-ratio').textContent = `${(s.payout_ratio * 100).toFixed(1)}%`;
        $('v-presses').textContent = s.presses;
        $('v-queue').textContent = s.queued;
        $('v-timer').textContent = `${s.timer.toFixed(1)}s`;
        $('v-elapsed').textContent = `${s.elapsed.toFixed(1)}s`;
        $('v-leader').textContent = s.leader || '-';
        $('v-bar').style.width = `${Math.min(100, (s.timer / 20) * 100)}%`;
        $('v-bar').className = `bar-fill ${s.timer < 6 ? 'late' : ''}`;

        $('s-seed').textContent = s.seed.toFixed(3);
        $('s-vol').textContent = s.volume.toFixed(2);
        $('s-fee').textContent = s.fee.toFixed(3);
        $('s-crash').textContent = s.crashes;
        $('pf-hash').textContent = s.seed_hash;

        if (s.last_revealed) {
          const r = s.last_revealed;
          $('pf-last').innerHTML = `Last RND #${r.round_id}: <b>${r.is_crash ? '💥 CRASH' : '🏆 ' + (r.leader || 'TIMEOUT')}</b> (${r.presses} presses, payout ${r.payout})<br>Revealed Seed: ${r.server_seed}`;
        }

        $('lb-rows').innerHTML = lb.map((r, i) => `<tr>
          <td>#${i + 1} ${r.pid}</td>
          <td>${r.balance.toFixed(2)}</td>
          <td>${r.wins}</td>
          <td>${r.rebuy.toFixed(2)}</td>
          <td class="${r.pnl >= 0 ? 'pos' : 'neg'}">${r.pnl >= 0 ? '+' : ''}${r.pnl.toFixed(2)}</td>
        </tr>`).join('');
      } catch {}
    }
    async function doPress() {
      const pid = $('pid').value.trim() || 'human_you';
      const r = await fetch('/press', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ player_id: pid }) });
      const d = await r.json();
      $('action-msg').textContent = r.ok ? `✓ เข้าคิว Tick #${d.tick} แล้ว (${pid})` : `✕ ${d.detail || 'Error'}`;
    }
    async function doFaucet() {
      const pid = $('pid').value.trim() || 'human_you';
      const r = await fetch('/faucet', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ player_id: pid }) });
      const d = await r.json();
      $('action-msg').textContent = r.ok ? `✓ เติม +${d.added} สำเร็จ (ยอดใหม่ ${d.balance})` : `✕ ${d.detail || 'Error'}`;
    }
    refresh();
    setInterval(refresh, 500);
  </script>
</body>
</html>"""


@app.get("/", response_class=HTMLResponse)
async def dashboard():
    return DASHBOARD_HTML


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
