import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Clock, Crown, ExternalLink, Plus, RefreshCw, ShieldAlert, Trophy, Users } from 'lucide-react';
import {
  DEFAULT_CFG,
  getCrashProb,
  getPayoutRatio,
  type RevealedRound,
} from '../../shared/engine.js';
import {
  OperationType,
  db,
  getStandaloneUrl,
  handleFirestoreError,
  isEmbeddedPreview,
} from '../lib/firebase';
import { sfx, unlockAudio } from '../lib/sound';
import { PotChart } from './HiDpiCharts';
import { ProvablyFairCard } from './ProvablyFairCard';

interface ParticipantInfo {
  displayName: string;
  presses: number;
  shares: number;
  debt: number;
  lastCallMs: number;
}

interface PendingQueueEntry {
  displayName: string;
  photoURL: string;
  queuedAtMs: number;
}

interface RoomDoc {
  id: string;
  name: string;
  initialPot?: number;
  minPotTarget?: number;
  minPrice?: number;
  roundId: number;
  tick?: number;
  pot: number;
  nextSeed: number;
  basePrice: number;
  price: number;
  lowPotMode?: boolean;
  endsAtMs: number;
  hardCapAtMs: number;
  nextTickAtMs?: number;
  roundStartedAtMs: number;
  leaderUid: string;
  leaderName: string;
  totalPresses: number;
  totalShares: number;
  profitPerShare: number;
  houseRake: number;
  totalVolume: number;
  crashes: number;
  queuedCount?: number;
  status: 'WAITING' | 'ACTIVE';
  participants?: Record<string, ParticipantInfo>;
  pendingQueue?: Record<string, PendingQueueEntry>;
  potHistory?: number[];
  seedHash?: string;
  lastRevealed?: RevealedRound | null;
  lastOutcomeTitle?: string;
  lastOutcomeSub?: string;
  lastOutcomeType?: 'win' | 'crash' | 'info';
  intermissionUntilMs?: number;
  updatedAtMs: number;
}

interface RoomEventDoc {
  id: string;
  roomId: string;
  roundId: number;
  type: 'PRESS' | 'WIN' | 'CRASH' | 'TIMEOUT';
  actorUid: string;
  actorName: string;
  message: string;
  amount: number;
  createdAtMs: number;
}

interface LeaderboardDoc {
  uid: string;
  displayName: string;
  photoURL: string;
  startBalance: number;
  balance: number;
  rebuy: number;
  wins: number;
  totalPresses: number;
  netPnl: number;
  updatedAtMs: number;
}

interface OnlineArenaProps {
  user: User | null;
  authError: string | null;
  needsStandaloneBrowser: boolean;
  onSignIn: () => Promise<boolean>;
}

export const OnlineArena: React.FC<OnlineArenaProps> = ({
  user,
  authError,
  needsStandaloneBrowser,
  onSignIn,
}) => {
  const [rooms, setRooms] = useState<RoomDoc[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('arena-main');
  const [events, setEvents] = useState<RoomEventDoc[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardDoc[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomPot, setNewRoomPot] = useState(1000);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const tickInFlightRef = useRef<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 80);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/bootstrap', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok && active) {
          const data = await res.json().catch(() => ({}));
          setActionError(data.error || 'เชื่อมต่อห้องออนไลน์ไม่สำเร็จ');
        }
      } catch {
        if (active) setActionError('ไม่สามารถติดต่อเซิร์ฟเวอร์เกมได้');
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user) {
      setRooms([]);
      setLeaderboard([]);
      return;
    }

    const unsubRooms = onSnapshot(
      collection(db, 'rooms'),
      (snap) => {
        const list: RoomDoc[] = snap.docs.map((d) => ({
          ...(d.data() as Omit<RoomDoc, 'id'>),
          id: d.id,
        }));
        list.sort((a, b) => a.id.localeCompare(b.id));
        setRooms(list);
        if (list.length > 0 && !list.some((r) => r.id === selectedRoomId)) {
          setSelectedRoomId(list[0].id);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'rooms')
    );

    const unsubLb = onSnapshot(
      query(collection(db, 'leaderboard'), orderBy('netPnl', 'desc'), limit(25)),
      (snap) => {
        setLeaderboard(snap.docs.map((d) => d.data() as LeaderboardDoc));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'leaderboard')
    );

    return () => {
      unsubRooms();
      unsubLb();
    };
  }, [user, selectedRoomId]);

  useEffect(() => {
    if (!user || !selectedRoomId) {
      setEvents([]);
      return;
    }
    const q = query(
      collection(db, 'roomEvents'),
      where('roomId', '==', selectedRoomId),
      limit(40)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({
          ...(d.data() as Omit<RoomEventDoc, 'id'>),
          id: d.id,
        }));
        list.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setEvents(list.slice(0, 25));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'roomEvents')
    );
    return () => unsub();
  }, [user, selectedRoomId]);

  const room = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) || rooms[0] || null,
    [rooms, selectedRoomId]
  );

  // Trigger authoritative Batch Tick or round settlement when due
  useEffect(() => {
    if (!user || !room) return;
    const hasQueueReady =
      (room.queuedCount || 0) > 0 &&
      (!room.nextTickAtMs || nowMs >= room.nextTickAtMs) &&
      (!room.intermissionUntilMs || nowMs >= room.intermissionUntilMs);
    const isExpired =
      room.status === 'ACTIVE' &&
      ((room.endsAtMs > 0 && nowMs >= room.endsAtMs) ||
        (room.hardCapAtMs > 0 && nowMs >= room.hardCapAtMs));

    if (!hasQueueReady && !isExpired) return;

    const tickKey = `${room.id}:${room.roundId}:${room.tick || 0}:${isExpired ? 'exp' : 'q'}`;
    if (tickInFlightRef.current === tickKey) return;
    tickInFlightRef.current = tickKey;

    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/tick`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (data?.crashed) sfx.crash();
        else if (data?.settled && data?.eventType === 'WIN') sfx.win();
      } finally {
        setTimeout(() => {
          if (tickInFlightRef.current === tickKey) tickInFlightRef.current = null;
        }, 700);
      }
    })();
  }, [user, room, nowMs]);

  const callAuthedApi = async (url: string, body?: unknown) => {
    if (!user) return null;
    setBusy(true);
    setActionError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(data.error || 'เกิดข้อผิดพลาดในการดำเนินการ');
        return null;
      }
      return data;
    } catch {
      setActionError('เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handlePress = async () => {
    if (!room) return;
    unlockAudio();
    const data = await callAuthedApi(`/api/rooms/${encodeURIComponent(room.id)}/press`);
    if (data?.queued) {
      sfx.pressYou();
    }
  };

  const handleTopUp = async () => {
    await callAuthedApi('/api/profile/topup');
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const data = await callAuthedApi('/api/rooms', {
      name: newRoomName.trim(),
      initialPot: newRoomPot,
    });
    if (data?.room?.id) {
      setSelectedRoomId(data.room.id);
      setNewRoomName('');
      setShowCreateRoom(false);
    }
  };

  if (!user) {
    const embedded = isEmbeddedPreview();
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-red-500/15 text-red-400">
          <Users className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-bold text-white">ห้องออนไลน์ Batch Tick & Provably Fair</h2>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
          เข้าสู่ระบบด้วยบัญชี Google เพื่อแย่งกดปุ่มแดงแบบเรียลไทม์ ระบบจัดคิว Batch Tick ทุก 1 วินาทีพร้อมสุ่มลำดับและ Crash แบบ Provably Fair SHA-256 และระบบกันพูลแห้ง Anti-Death Spiral
        </p>

        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={onSignIn}
            className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-bold text-white shadow hover:bg-blue-500"
          >
            Sign in with Google
          </button>
          {(embedded || needsStandaloneBrowser) && (
            <a
              href={getStandaloneUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-700"
            >
              <ExternalLink className="h-4 w-4" />
              Open in Browser to Sign In
            </a>
          )}
        </div>

        {authError && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
            {authError}
          </div>
        )}
      </div>
    );
  }

  const me = leaderboard.find((p) => p.uid === user.uid);
  const myPart = room?.participants?.[user.uid];
  const myPendingDiv =
    room && myPart && myPart.shares > 0
      ? Math.max(0, myPart.shares * room.profitPerShare - myPart.debt)
      : 0;
  const timeLeftSec =
    room?.status === 'ACTIVE' ? Math.max(0, (room.endsAtMs - nowMs) / 1000) : DEFAULT_CFG.START_TIMER;
  const capPct =
    room?.status === 'ACTIVE' && room.hardCapAtMs > room.roundStartedAtMs
      ? Math.min(100, Math.max(0, ((nowMs - room.roundStartedAtMs) / (room.hardCapAtMs - room.roundStartedAtMs)) * 100))
      : 0;
  const tickLeftMs = room?.nextTickAtMs ? Math.max(0, room.nextTickAtMs - nowMs) : 0;
  const intermissionLeftMs = room ? Math.max(0, (room.intermissionUntilMs || 0) - nowMs) : 0;
  const isQueued = Boolean(room?.pendingQueue?.[user.uid]);

  const phase =
    room?.status === 'ACTIVE' && timeLeftSec < DEFAULT_CFG.LATE_WINDOW_SEC
      ? 'LATE'
      : (room?.totalPresses || 0) + 1 < DEFAULT_CFG.MID_START
        ? 'EARLY'
        : (room?.totalPresses || 0) + 1 <= DEFAULT_CFG.MID_END
          ? 'MID'
          : 'NORMAL';

  const rCfg = {
    ...DEFAULT_CFG,
    MIN_POT_TARGET: room?.minPotTarget || 500,
    MIN_PRICE: room?.minPrice || 10,
  };
  const lowPot = Boolean(room?.lowPotMode ?? (room ? room.pot < rCfg.MIN_POT_TARGET : false));
  const effPrice = (room?.price || 10) * (phase === 'LATE' ? DEFAULT_CFG.LATE_MULT : 1);
  const payoutRatio = getPayoutRatio(room?.totalPresses || 0, room?.pot ?? 1000, rCfg);
  const winAmt = (room?.pot || 0) * payoutRatio;
  const roi = effPrice > 0 ? winAmt / effPrice : 0;
  const weight = phase === 'LATE' ? 0 : phase === 'MID' ? DEFAULT_CFG.MID_MULT : 1;
  const isLeader = room?.leaderUid === user.uid;
  const canAfford = (me?.balance ?? 3000) >= effPrice;

  return (
    <div className="space-y-3">
      {/* Room Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {rooms.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setSelectedRoomId(r.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                room?.id === r.id
                  ? 'border-red-500/70 bg-red-500/15 text-red-200'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
              }`}
            >
              {r.name}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowCreateRoom((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
        >
          <Plus className="h-3.5 w-3.5" />
          สร้างห้องใหม่
        </button>
      </div>

      {showCreateRoom && (
        <form
          onSubmit={handleCreateRoom}
          className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3"
        >
          <div className="min-w-[160px] flex-1">
            <label className="block text-[11px] text-slate-400">ชื่อห้อง (2–50 ตัวอักษร)</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={50}
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="เช่น ห้องดวลเพื่อน"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          <div className="w-28">
            <label className="block text-[11px] text-slate-400">พูลเริ่ม (฿)</label>
            <input
              type="number"
              min={500}
              max={10000}
              step={500}
              value={newRoomPot}
              onChange={(e) => setNewRoomPot(Number(e.target.value) || 1000)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            สร้างห้อง
          </button>
        </form>
      )}

      {actionError && (
        <div className="rounded-xl border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
          {actionError}
        </div>
      )}

      {!room ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900 p-8 text-xs text-slate-400">
          <RefreshCw className="h-4 w-4 animate-spin" />
          กำลังโหลดห้องออนไลน์...
        </div>
      ) : (
        <>
          {/* Live Room Arena */}
          <div
            className={`relative overflow-hidden rounded-2xl border bg-slate-900 p-4 text-center ${
              phase === 'LATE'
                ? 'arena-late-pulse border-red-500/70'
                : phase === 'MID'
                  ? 'border-blue-500/60'
                  : 'border-slate-800'
            }`}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-slate-800 px-2.5 py-1 font-bold text-slate-200">
                  RND #{room.roundId} • {phase}
                  {phase === 'LATE' ? ' • ×1.8 (0 หุ้น)' : phase === 'MID' ? ' • 2x หุ้น' : ' • 1x หุ้น'}
                </span>
                {lowPot && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-2 py-1 text-[11px] font-bold text-amber-300">
                    <ShieldAlert className="h-3 w-3" />
                    โหมดฟื้นฟูพูล (40% / Seed 50%)
                  </span>
                )}
              </div>
              <span className="font-mono text-slate-400">
                ไม้ที่ {room.totalPresses} | Crash {(getCrashProb(room.totalPresses, rCfg) * 100).toFixed(1)}%
              </span>
            </div>

            <div className="text-[11px] uppercase tracking-widest text-slate-400">{room.name}</div>
            <div className="my-1 font-mono text-4xl font-extrabold text-white">
              ฿{room.pot.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="mb-3 flex flex-wrap justify-center gap-4 text-xs text-slate-400">
              <span>
                รางวัลผู้ชนะ ({(payoutRatio * 100).toFixed(1)}%):{' '}
                <b className="font-mono text-slate-100">฿{winAmt.toFixed(2)}</b>
              </span>
              <span>
                Seed: <b className="font-mono text-slate-100">฿{(room.nextSeed || 0).toFixed(2)}</b>
              </span>
              <span className="inline-flex items-center gap-1 text-violet-300">
                <Clock className="h-3 w-3" />
                Tick #{room.tick || 0} • คิว: {room.queuedCount || 0}
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between font-mono text-xs">
                <span className="text-slate-400">
                  {room.status === 'ACTIVE' ? 'TIME LEFT' : 'WAITING FOR FIRST BATCH TICK'}
                </span>
                <span className={`text-base font-bold ${phase === 'LATE' ? 'text-red-400' : 'text-slate-100'}`}>
                  {timeLeftSec.toFixed(1)}s
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full border border-slate-800 bg-slate-950">
                <div
                  className={`h-full transition-all duration-75 ${
                    phase === 'LATE'
                      ? 'bg-gradient-to-r from-red-600 to-red-400'
                      : 'bg-gradient-to-r from-blue-600 to-blue-400'
                  }`}
                  style={{ width: `${Math.min(100, (timeLeftSec / DEFAULT_CFG.MAX_TIMER) * 100)}%` }}
                />
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-slate-950">
                <div className="h-full bg-amber-500 transition-all duration-100" style={{ width: `${capPct}%` }} />
              </div>
            </div>

            <div
              className={`mt-3 inline-flex items-center gap-2 rounded-lg border px-3 py-1 text-xs ${
                isLeader
                  ? 'border-emerald-500/60 bg-slate-950 text-emerald-300'
                  : 'border-slate-800 bg-slate-950 text-slate-300'
              }`}
            >
              <Crown className={`h-3.5 w-3.5 ${isLeader ? 'text-emerald-400' : 'text-amber-400'}`} />
              <span>
                {!room.leaderUid
                  ? 'ยังไม่มีผู้นำ — กดเข้าคิว Batch Tick เพื่อเปิดรอบได้เลย'
                  : isLeader
                    ? 'ผู้นำปัจจุบัน: คุณ!'
                    : `ผู้นำปัจจุบัน: ${room.leaderName}`}
              </span>
            </div>

            {intermissionLeftMs > 0 && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-slate-950/90 p-4 backdrop-blur-sm">
                <h3
                  className={`text-2xl font-extrabold ${
                    room.lastOutcomeType === 'win'
                      ? 'text-emerald-400'
                      : room.lastOutcomeType === 'crash'
                        ? 'text-red-400'
                        : 'text-blue-400'
                  }`}
                >
                  {room.lastOutcomeTitle}
                </h3>
                <p className="text-sm text-slate-300">{room.lastOutcomeSub}</p>
              </div>
            )}
          </div>

          {/* Batch Tick Press Button */}
          <button
            type="button"
            disabled={busy || isQueued || !canAfford || intermissionLeftMs > 0}
            onClick={handlePress}
            className={`flex w-full flex-col items-center gap-1 rounded-2xl px-4 py-4 text-white transition active:translate-y-1 disabled:cursor-not-allowed ${
              isQueued
                ? 'bg-gradient-to-b from-violet-600 to-violet-700 shadow-[0_6px_0_#4c1d95]'
                : isLeader
                  ? 'bg-gradient-to-b from-emerald-600 to-emerald-700 shadow-[0_6px_0_#064e3b] hover:brightness-110'
                  : intermissionLeftMs > 0 || !canAfford
                    ? 'bg-gradient-to-b from-slate-700 to-slate-800 text-slate-400 shadow-[0_6px_0_#0f172a]'
                    : 'bg-gradient-to-b from-red-500 via-red-600 to-red-700 shadow-[0_7px_0_#7f1d1d,0_12px_28px_rgba(239,68,68,0.35)] hover:brightness-110'
            }`}
          >
            <span className="text-xl font-extrabold">
              {isQueued
                ? `อยู่ในคิว Tick #${(room.tick || 0) + 1} (${(tickLeftMs / 1000).toFixed(1)}s)`
                : intermissionLeftMs > 0
                  ? 'กำลังขึ้นรอบใหม่...'
                  : !canAfford
                    ? `เงินไม่พอ (ต้องใช้ ฿${effPrice.toFixed(2)})`
                    : isLeader
                      ? `คุณเป็นผู้นำ — กดเข้าคิวกันสวน (฿${effPrice.toFixed(2)})`
                      : `QUEUE PRESS — ฿${effPrice.toFixed(2)}`}
            </span>
            <span className="font-mono text-xs opacity-95">
              {isQueued
                ? 'ระบบจะจัดลำดับผู้กดในรอบ Tick นี้อย่างยุติธรรมด้วย SHA-256'
                : `ROI ${roi.toFixed(1)}x • ${weight > 0 ? `+${weight.toFixed(1)} หุ้นปันผล` : '0 หุ้น (LATE)'}`}
            </span>
          </button>

          {/* My Online Stats */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-2.5 text-center">
              <div className="text-[11px] text-slate-400">เงินออนไลน์</div>
              <div className="font-mono text-sm font-bold text-white">
                ฿{Math.round(me?.balance ?? 3000).toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-2.5 text-center">
              <div className="text-[11px] text-slate-400">ปันผลรอรับ</div>
              <div className="font-mono text-sm font-bold text-blue-300">฿{myPendingDiv.toFixed(1)}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-2.5 text-center">
              <div className="text-[11px] text-slate-400">หุ้นรอบนี้</div>
              <div className="font-mono text-sm font-bold text-slate-100">
                {(myPart?.shares || 0).toFixed(0)} / {(room.totalShares || 0).toFixed(0)}
              </div>
            </div>
            <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-900 p-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleTopUp}
                className="w-full rounded-lg border border-emerald-500/40 bg-emerald-500/15 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                เติมเงิน +฿1,000
              </button>
            </div>
          </div>

          {/* Provably Fair Verification Card */}
          <ProvablyFairCard
            roundId={room.roundId}
            seedHash={room.seedHash}
            lastRevealed={room.lastRevealed}
          />

          {/* Room History & Feed */}
          <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-semibold text-slate-200">กราฟพูลของห้องนี้</span>
              <span className="font-mono">Vol: ฿{Math.round(room.totalVolume || 0).toLocaleString()}</span>
            </div>
            <PotChart data={room.potHistory || [room.pot]} />

            <div className="text-xs font-semibold text-slate-200">บันทึกการกดแบบเรียลไทม์</div>
            <div className="h-32 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px]">
              {events.length === 0 ? (
                <div className="text-slate-500">ยังไม่มีรายการกดในห้องนี้</div>
              ) : (
                events.map((ev) => (
                  <div
                    key={ev.id}
                    className={
                      ev.type === 'CRASH'
                        ? 'font-bold text-red-400'
                        : ev.type === 'WIN'
                          ? 'font-bold text-emerald-400'
                          : ev.actorUid === user.uid
                            ? 'text-blue-300'
                            : 'text-slate-300'
                    }
                  >
                    {ev.message}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Global Online Leaderboard */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-slate-200">
              <Trophy className="h-4 w-4 text-amber-400" />
              อันดับผู้เล่นออนไลน์ (Global Leaderboard)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[320px] border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="pb-1.5 text-left"># ผู้เล่น</th>
                    <th className="pb-1.5 text-right">เงินสด</th>
                    <th className="pb-1.5 text-right">ชนะ</th>
                    <th className="pb-1.5 text-right">กดรวม</th>
                    <th className="pb-1.5 text-right">Net PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((p, idx) => (
                    <tr
                      key={p.uid}
                      className={`border-b border-slate-800/50 last:border-0 ${
                        p.uid === user.uid ? 'bg-emerald-500/10' : ''
                      }`}
                    >
                      <td className="py-1.5 text-left font-sans">
                        <span className="mr-1.5 font-mono text-slate-500">{idx + 1}.</span>
                        <span className={p.uid === user.uid ? 'font-bold text-emerald-300' : 'text-slate-200'}>
                          {p.displayName}
                        </span>
                      </td>
                      <td className="py-1.5 text-right">฿{Math.round(p.balance).toLocaleString()}</td>
                      <td className="py-1.5 text-right">{p.wins}</td>
                      <td className="py-1.5 text-right text-slate-400">{p.totalPresses}</td>
                      <td className={`py-1.5 text-right ${p.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {p.netPnl >= 0 ? '+' : ''}฿{Math.round(p.netPnl).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
