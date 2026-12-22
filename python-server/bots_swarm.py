"""
Red Button Arena — 100-Bot Concurrent Swarm Tester (bots_swarm.py)

Usage:
    # Run continuously (press Ctrl+C to stop):
    python bots_swarm.py

    # Run a timed stress test (e.g. 100 bots for 45 seconds):
    python bots_swarm.py --bots 100 --duration 45 --url http://127.0.0.1:8000
"""

import argparse
import asyncio
import hashlib
import random
import time
from collections import Counter
import httpx


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def bot_should_press(role: str, state: dict, rng: random.Random) -> bool:
    pot = state["pot"]
    price = state["price"]
    if price <= 0:
        return False

    payout_ratio = state["payout_ratio"]
    roi = (pot * payout_ratio) / price
    timer = state["timer"]
    presses = state["presses"]
    is_late = timer < 6.0

    if role == "div":
        if not is_late and presses == 0:
            return rng.random() < 0.06
        if not is_late and presses < 12 and roi >= 2.0:
            return rng.random() < 0.04
        if is_late and roi >= 3.2:
            return rng.random() < 0.03
        return False

    if role == "pump":
        if not is_late and 1 <= presses <= 12 and roi >= 2.6:
            return rng.random() < 0.05
        if is_late and roi >= 2.8:
            return rng.random() < 0.04
        return False

    # Sniper role
    if is_late and roi >= 2.1:
        return rng.random() < 0.09
    return False


async def run_swarm(base_url: str, num_bots: int, duration_sec: float | None):
    print(f"เริ่มปล่อยบอท {num_bots} ตัวเข้าสู่ {base_url} ...")
    limits = httpx.Limits(max_connections=200, max_keepalive_connections=120)
    timeout = httpx.Timeout(10.0)

    roles = []
    for i in range(num_bots):
        if i % 3 == 0:
            roles.append((f"div_{i+1:03d}", "div"))
        elif i % 3 == 1:
            roles.append((f"pump_{i+1:03d}", "pump"))
        else:
            roles.append((f"snip_{i+1:03d}", "snip"))

    shared_state: dict = {}
    stats = Counter()
    seen_rounds: set[int] = set()
    verified_rounds = 0
    failed_verifications = 0
    invariant_failures = 0
    stop_event = asyncio.Event()
    start_time = time.monotonic()

    async with httpx.AsyncClient(base_url=base_url, limits=limits, timeout=timeout) as client:
        async def state_poller():
            nonlocal verified_rounds, failed_verifications, invariant_failures
            last_printed_tick = -1
            while not stop_event.is_set():
                try:
                    resp = await client.get("/state")
                    if resp.status_code == 200:
                        data = resp.json()
                        shared_state.clear()
                        shared_state.update(data)
                        if not data.get("invariant_ok", True):
                            invariant_failures += 1

                        revealed = data.get("last_revealed")
                        if revealed and revealed["round_id"] not in seen_rounds:
                            seen_rounds.add(revealed["round_id"])
                            calc_hash = sha256_hex(revealed["server_seed"])
                            ok = calc_hash == revealed["seed_hash"]
                            if ok:
                                verified_rounds += 1
                            else:
                                failed_verifications += 1
                            outcome = "💥 CRASH" if revealed["is_crash"] else f"🏆 WIN ({revealed['leader']})"
                            print(
                                f"  [RND #{revealed['round_id']} END] {outcome} | "
                                f"Presses: {revealed['presses']} | Payout: {revealed['payout']:.4f} | "
                                f"Provably Fair SHA-256: {'OK ✓' if ok else 'MISMATCH ✗'}"
                            )

                        tick = data.get("tick", 0)
                        if tick != last_printed_tick:
                            last_printed_tick = tick
                            mode = " [LOW-POT 40%]" if data.get("low_pot_mode") else ""
                            print(
                                f"Tick #{tick:04d} | RND #{data['round_id']} | "
                                f"Pot: {data['pot']:7.3f} | Price: {data['price']:6.4f} | "
                                f"Timer: {data['timer']:5.1f}s | Presses: {data['presses']:2d} | "
                                f"Queue: {data['queued']:2d} | Leader: {str(data['leader'] or '-'):8s} | "
                                f"INV: {'OK' if data.get('invariant_ok', True) else 'ERR'}{mode}"
                            )
                    else:
                        stats["state_err"] += 1
                except Exception:
                    stats["state_exc"] += 1

                if duration_sec is not None and (time.monotonic() - start_time) >= duration_sec:
                    stop_event.set()
                    break
                await asyncio.sleep(0.5)

        async def bot_worker(pid: str, role: str, seed_offset: int):
            rng = random.Random(int(time.time() * 1000) ^ (seed_offset * 2654435761))
            await asyncio.sleep(rng.uniform(0.05, 0.9))
            while not stop_event.is_set():
                st = shared_state
                if st and st.get("leader") != pid and bot_should_press(role, st, rng):
                    try:
                        r = await client.post("/press", json={"player_id": pid})
                        if r.status_code == 200:
                            stats["queued_ok"] += 1
                        elif r.status_code == 402:
                            stats["faucet_calls"] += 1
                            await client.post("/faucet", json={"player_id": pid})
                        elif r.status_code == 429:
                            stats["already_queued"] += 1
                        else:
                            stats[f"http_{r.status_code}"] += 1
                    except Exception:
                        stats["press_exc"] += 1
                await asyncio.sleep(rng.uniform(0.35, 1.15))

        tasks = [asyncio.create_task(state_poller())]
        for idx, (pid, role) in enumerate(roles):
            tasks.append(asyncio.create_task(bot_worker(pid, role, idx + 1)))

        try:
            await tasks[0]
        except asyncio.CancelledError:
            pass
        finally:
            stop_event.set()
            for t in tasks[1:]:
                t.cancel()
            await asyncio.gather(*tasks[1:], return_exceptions=True)

        # Final summary & Top 10 Leaderboard
        st_resp = await client.get("/state")
        lb_resp = await client.get("/leaderboard?limit=10")
        final_state = st_resp.json() if st_resp.status_code == 200 else shared_state
        top10 = lb_resp.json() if lb_resp.status_code == 200 else []

        print("\n=== SWARM STRESS-TEST SUMMARY ===")
        print(
            f"Bots: {num_bots} | Rounds Completed: {len(seen_rounds)} | "
            f"Provably Fair Verified: {verified_rounds}/{len(seen_rounds)} (Failed: {failed_verifications}) | "
            f"Invariant Failures: {invariant_failures}"
        )
        print(
            f"Final State -> RND #{final_state.get('round_id')} | Pot: {final_state.get('pot')} | "
            f"Seed: {final_state.get('seed')} | Fee: {final_state.get('fee')} | "
            f"Volume: {final_state.get('volume')} | Crashes: {final_state.get('crashes')} | "
            f"Invariant: {'OK' if final_state.get('invariant_ok') else 'FAIL'}"
        )
        print(f"HTTP Stats -> {dict(stats)}")
        print("\n=== TOP 10 LEADERBOARD ===")
        for rank, row in enumerate(top10, 1):
            print(
                f"  #{rank:2d} {row['pid']:10s} | PnL: {row['pnl']:+8.2f} | "
                f"Bal: {row['balance']:8.2f} | Wins: {row['wins']:2d} | Rebuy: {row['rebuy']:6.2f}"
            )


def main():
    parser = argparse.ArgumentParser(description="Red Button Arena 100-Bot Swarm Tester")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="Server base URL")
    parser.add_argument("--bots", type=int, default=100, help="Number of concurrent bots")
    parser.add_argument(
        "--duration",
        type=float,
        default=None,
        help="Optional run duration in seconds (default: run until Ctrl+C)",
    )
    args = parser.parse_args()
    try:
        asyncio.run(run_swarm(args.url, args.bots, args.duration))
    except KeyboardInterrupt:
        print("\nหยุดปล่อยบอทเรียบร้อยแล้วครับ")


if __name__ == "__main__":
    main()
