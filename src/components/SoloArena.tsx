import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc } from 'firebase/firestore';
import { Download, Save, Trash2, Volume2, VolumeX } from 'lucide-react';
import {
  ALL_AGENT_IDS,
  BUILTIN_PRESETS,
  NAMES,
  PACES,
  checkInvariant,
  createInitialState,
  endRound,
  getAgentPnl,
  getCrashProb,
  getCurrentPhase,
  getEffectivePrice,
  getNextShareWeight,
  getPayoutRatio,
  getRealROI,
  isLowPotMode,
  pendingDiv,
  pressButton,
  roundHistoryToCsv,
  stepBots,
  topUpAgent,
  type ArenaConfig,
  type ArenaState,
  type MyBotConfig,
} from '../../shared/engine.js';
import { OperationType, auth, db, handleFirestoreError } from '../lib/firebase';
import { setSfxEnabled, sfx, unlockAudio } from '../lib/sound';
import { MultiPnlChart, PotChart } from './HiDpiCharts';
import { ProvablyFairCard } from './ProvablyFairCard';

export interface SavedBotPreset extends MyBotConfig {
  id: string;
  ownerId: string;
  name: string;
  createdAtMs: number;
}

interface SoloArenaProps {
  activeConfig: ArenaConfig;
  user: User | null;
  savedPresets: SavedBotPreset[];
  externalMyBotCfg: MyBotConfig | null;
  onRequestSignIn: () => Promise<boolean>;
}

const SPEEDS = [1, 2, 5, 10, 50];

export const SoloArena: React.FC<SoloArenaProps> = ({
  activeConfig,
  user,
  savedPresets,
  externalMyBotCfg,
  onRequestSignIn,
}) => {
  const stateRef = useRef<ArenaState>(createInitialState(activeConfig));
  const runningRef = useRef(false);
  const speedRef = useRef(1);
  const paceIdxRef = useRef(0);
  const cdEnabledRef = useRef(true);
  const botRebuyRef = useRef(true);
  const myBotOnRef = useRef(false);
  const intermissionRef = useRef(0);
  const botAccumRef = useRef(0);
  const lastFrameRef = useRef(0);
  const lastLateTickSecRef = useRef(99);

  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [paceIdx, setPaceIdx] = useState(0);
  const [cdEnabled, setCdEnabled] = useState(true);
  const [botRebuy, setBotRebuy] = useState(true);
  const [sfxOn, setSfxOn] = useState(true);
  const [myBotOn, setMyBotOn] = useState(false);
  const [myBotCfg, setMyBotCfg] = useState<MyBotConfig>({
    early: true,
    mid: true,
    normal: false,
    late: false,
    roi: 2.5,
    max: 8,
    prob: 0.12,
    stopLoss: 0,
    takeProfit: 0,
    minPot: 0,
    normalizePace: true,
  });
  const myBotCfgRef = useRef<MyBotConfig>(myBotCfg);
  const [presetName, setPresetName] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [crashShake, setCrashShake] = useState(false);
  const [bannerVisible, setBannerVisible] = useState(true);
  const [, setTick] = useState(0);

  const forceRender = useCallback(() => setTick((t) => (t + 1) % 1_000_000), []);

  useEffect(() => {
    myBotCfgRef.current = myBotCfg;
  }, [myBotCfg]);

  // Apply sandbox config changes cleanly
  useEffect(() => {
    stateRef.current = createInitialState(activeConfig);
    runningRef.current = false;
    intermissionRef.current = 0;
    botAccumRef.current = 0;
    lastFrameRef.current = 0;
    setRunning(false);
    setBannerVisible(true);
    forceRender();
  }, [activeConfig, forceRender]);

  // Apply optimized bot config if sent from Monte Carlo Lab
  useEffect(() => {
    if (externalMyBotCfg) {
      setMyBotCfg(externalMyBotCfg);
      myBotCfgRef.current = externalMyBotCfg;
      setStatusNotice(`นำเข้ากลยุทธ์ "${externalMyBotCfg.name || 'Optimized'}" แล้ว`);
    }
  }, [externalMyBotCfg]);

  const resetGame = useCallback(() => {
    stateRef.current = createInitialState(activeConfig);
    runningRef.current = false;
    intermissionRef.current = 0;
    botAccumRef.current = 0;
    lastFrameRef.current = 0;
    lastLateTickSecRef.current = 99;
    setRunning(false);
    setBannerVisible(true);
    forceRender();
  }, [activeConfig, forceRender]);

  const handleManualPress = useCallback(() => {
    unlockAudio();
    if (!runningRef.current || intermissionRef.current > 0) return;
    const res = pressButton(stateRef.current, 'you', {
      isAuto: false,
      botRebuy: botRebuyRef.current,
      cdEnabled: cdEnabledRef.current,
      useProvablyFairCrash: true,
    });
    if (res.pressed) {
      sfx.pressYou();
      if (res.crashed) {
        sfx.crash();
        setCrashShake(true);
        setTimeout(() => setCrashShake(false), 400);
        intermissionRef.current = stateRef.current.cfg.INTERMISSION_MS / Math.min(speedRef.current, 10);
        setBannerVisible(true);
      }
      forceRender();
    }
  }, [forceRender]);

  // Spacebar shortcut for Red Button
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      handleManualPress();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleManualPress]);

  // Main animation loop
  useEffect(() => {
    let rafId = 0;
    let uiAccum = 0;

    const loop = (now: number) => {
      if (!lastFrameRef.current) lastFrameRef.current = now;
      const dtMs = Math.min(100, now - lastFrameRef.current);
      lastFrameRef.current = now;

      if (runningRef.current) {
        const st = stateRef.current;
        if (intermissionRef.current > 0) {
          intermissionRef.current -= dtMs;
          if (intermissionRef.current <= 0) {
            intermissionRef.current = 0;
            lastLateTickSecRef.current = 99;
            setBannerVisible(false);
            forceRender();
          }
        } else {
          const simDtMs = dtMs * speedRef.current;
          const simDtSec = simDtMs / 1000;
          st.simTimeMs += simDtMs;
          st.timer -= simDtSec;
          st.roundElapsed += simDtSec;
          if (st.globalCdMs > 0) st.globalCdMs = Math.max(0, st.globalCdMs - simDtMs);

          // LATE countdown beep at 1x/2x
          if (speedRef.current <= 2 && st.timer < st.cfg.LATE_WINDOW_SEC && st.timer > 0) {
            const secInt = Math.ceil(st.timer);
            if (secInt < lastLateTickSecRef.current) {
              lastLateTickSecRef.current = secInt;
              sfx.lateTick(secInt);
            }
          } else if (st.timer >= st.cfg.LATE_WINDOW_SEC) {
            lastLateTickSecRef.current = 99;
          }

          if (st.timer <= 0 || st.roundElapsed >= st.cfg.HARD_CAP_SEC) {
            const byHardCap = st.timer > 0;
            const summary = endRound(st, false, byHardCap);
            if (summary.winner === 'you' && speedRef.current <= 5) sfx.win();
            intermissionRef.current =
              speedRef.current >= 10 ? 120 : st.cfg.INTERMISSION_MS / speedRef.current;
            setBannerVisible(true);
            forceRender();
          } else {
            const paceMs = PACES[paceIdxRef.current].ms;
            botAccumRef.current += simDtMs;
            let stepGuard = 0;
            while (botAccumRef.current >= paceMs && intermissionRef.current === 0 && stepGuard < 60) {
              stepGuard += 1;
              botAccumRef.current -= paceMs;
              const { events, riskStop } = stepBots(st, {
                paceMs,
                myBotOn: myBotOnRef.current,
                myBotCfg: myBotCfgRef.current,
                botRebuy: botRebuyRef.current,
                cdEnabled: cdEnabledRef.current,
                useProvablyFairCrash: true,
              });
              if (riskStop?.stopped) {
                myBotOnRef.current = false;
                setMyBotOn(false);
                setStatusNotice(
                  riskStop.reason === 'STOP_LOSS'
                    ? `Auto-Bot หยุดอัตโนมัติ: ถึง Stop-Loss (PnL ฿${Math.round(riskStop.pnl)})`
                    : `Auto-Bot หยุดอัตโนมัติ: ถึงเป้า Take-Profit (PnL +฿${Math.round(riskStop.pnl)})`
                );
              }
              for (const ev of events) {
                if (speedRef.current <= 5) {
                  if (ev.id === 'you') sfx.pressYou();
                  else sfx.pressBot();
                }
                if (ev.crashed) {
                  if (speedRef.current <= 5) {
                    sfx.crash();
                    setCrashShake(true);
                    setTimeout(() => setCrashShake(false), 400);
                  }
                  intermissionRef.current =
                    speedRef.current >= 10 ? 120 : st.cfg.INTERMISSION_MS / speedRef.current;
                  setBannerVisible(true);
                  break;
                }
              }
            }
            uiAccum += dtMs;
            if (uiAccum >= 50) {
              uiAccum = 0;
              forceRender();
            }
          }
        }
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [forceRender]);

  const handleSavePreset = async () => {
    const cleanName = (presetName.trim() || `My Strategy ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`).slice(0, 60);
    let currentUser = user;
    if (!currentUser) {
      const signedIn = await onRequestSignIn();
      if (!signedIn) return;
      currentUser = auth.currentUser;
    }
    if (!currentUser) return;
    try {
      await addDoc(collection(db, 'botPresets'), {
        ownerId: currentUser.uid,
        name: cleanName,
        early: myBotCfg.early,
        mid: myBotCfg.mid,
        normal: myBotCfg.normal,
        late: myBotCfg.late,
        roi: myBotCfg.roi,
        max: myBotCfg.max,
        prob: myBotCfg.prob,
        stopLoss: myBotCfg.stopLoss,
        takeProfit: myBotCfg.takeProfit,
        minPot: myBotCfg.minPot,
        createdAtMs: Date.now(),
      });
      setPresetName('');
      setStatusNotice(`บันทึกกลยุทธ์ "${cleanName}" เรียบร้อยแล้ว`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'botPresets');
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    try {
      await deleteDoc(doc(db, 'botPresets', presetId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `botPresets/${presetId}`);
    }
  };

  const downloadFile = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const st = stateRef.current;
  const phase = getCurrentPhase(st);
  const late = phase === 'LATE';
  const weight = getNextShareWeight(st);
  const effPrice = getEffectivePrice(st);
  const roi = getRealROI(st);
  const lowPot = isLowPotMode(st.pot, st.cfg);
  const payoutRatio = getPayoutRatio(st.totalPresses, st.pot, st.cfg);
  const winAmt = st.pot * payoutRatio;
  const onCd = st.globalCdMs > 0;
  const you = st.agents.you;
  const isLeader = st.leader === 'you';
  const canAfford = you.balance >= effPrice;
  const inv = checkInvariant(st);
  const myDiv = pendingDiv(st, 'you');
  const myPnl = getAgentPnl(st, 'you');
  const shrPct = st.totalShares > 0 ? Math.round((you.shares / st.totalShares) * 100) : 0;

  return (
    <div className="space-y-3">
      {/* Status Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300">
            RND #{st.roundId}
          </span>
          <span
            className={`rounded-full border px-2.5 py-1 ${
              inv.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                : 'border-red-500/50 bg-red-500/10 text-red-400'
            }`}
          >
            {inv.ok ? 'BAL OK' : `DIFF ${inv.diff.toFixed(3)}`}
          </span>
          {lowPot && (
            <span className="rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 font-sans text-[11px] font-bold text-amber-300">
              🛡 โหมดฟื้นฟูพูล ({(st.cfg.LOW_POT_BASE_PAYOUT * 100).toFixed(0)}% / Seed 50%)
            </span>
          )}
        </div>
        <span className="text-slate-400">
          กด <kbd className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200">Space</kbd> เพื่อกดปุ่มแดง
        </span>
      </div>

      {statusNotice && (
        <div className="flex items-center justify-between rounded-xl border border-violet-500/40 bg-violet-950/40 px-3 py-2 text-xs text-violet-200">
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="ml-2 text-violet-300 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Arena Card */}
      <div
        className={`relative overflow-hidden rounded-2xl border bg-slate-900 p-4 text-center transition-colors ${
          crashShake ? 'arena-crash-shake ' : ''
        }${
          phase === 'LATE'
            ? 'arena-late-pulse border-red-500/70'
            : phase === 'MID'
              ? 'border-blue-500/60'
              : phase === 'NORMAL'
                ? 'border-teal-500/50'
                : 'border-slate-800'
        }`}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span
            className={`rounded-md px-2.5 py-1 font-bold tracking-wide ${
              phase === 'LATE'
                ? 'animate-pulse border border-red-500/50 bg-red-500/20 text-red-300'
                : phase === 'MID'
                  ? 'border border-blue-500/40 bg-blue-500/20 text-blue-300'
                  : phase === 'NORMAL'
                    ? 'border border-teal-500/40 bg-teal-500/20 text-teal-300'
                    : 'bg-slate-800 text-slate-200'
            }`}
          >
            {phase === 'LATE'
              ? `LATE • ราคา ×${st.cfg.LATE_MULT} • 0 หุ้น`
              : phase === 'MID'
                ? `MID BONUS • ${weight.toFixed(1)}x หุ้น`
                : phase === 'NORMAL'
                  ? 'NORMAL • 1.0x หุ้น'
                  : 'EARLY • 1.0x หุ้น'}
          </span>
          <span className="font-mono text-slate-400">
            ไม้ที่ {st.totalPresses} | Crash {(getCrashProb(st.totalPresses, st.cfg) * 100).toFixed(1)}%
          </span>
        </div>

        <div className="text-[11px] uppercase tracking-widest text-slate-400">Current Pot</div>
        <div className="my-1 font-mono text-4xl font-extrabold text-white">
          ฿{st.pot.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </div>
        <div className="mb-3 flex flex-wrap justify-center gap-4 text-xs text-slate-400">
          <span>
            รางวัลผู้ชนะ: <b className="font-mono text-slate-100">฿{winAmt.toFixed(2)}</b>
          </span>
          <span>
            Seed: <b className="font-mono text-slate-100">฿{st.nextSeed.toFixed(2)}</b>
          </span>
        </div>

        {/* Timers */}
        <div className="space-y-1.5">
          <div className="flex justify-between font-mono text-xs">
            <span className="text-slate-400">TIME LEFT</span>
            <span className={`text-base font-bold ${late ? 'text-red-400' : 'text-slate-100'}`}>
              {Math.max(0, st.timer).toFixed(1)}s
            </span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full border border-slate-800 bg-slate-950">
            <div
              className={`h-full transition-all duration-75 ${
                late
                  ? 'bg-gradient-to-r from-red-600 to-red-400'
                  : 'bg-gradient-to-r from-blue-600 to-blue-400'
              }`}
              style={{ width: `${Math.max(0, Math.min(100, (st.timer / st.cfg.MAX_TIMER) * 100))}%` }}
            />
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-slate-950" title="Hard Cap Progress">
            <div
              className="h-full bg-amber-500 transition-all duration-100"
              style={{ width: `${Math.min(100, (st.roundElapsed / st.cfg.HARD_CAP_SEC) * 100)}%` }}
            />
          </div>
        </div>

        {/* Leader Pill */}
        <div
          className={`mt-3 inline-flex items-center gap-2 rounded-lg border px-3 py-1 text-xs ${
            isLeader
              ? 'border-emerald-500/60 bg-slate-950 text-emerald-300'
              : 'border-slate-800 bg-slate-950 text-slate-300'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isLeader ? 'bg-emerald-400' : st.leader ? 'bg-amber-400' : 'bg-slate-500'
            }`}
          />
          <span>
            {!st.leader
              ? 'ยังไม่มีผู้นำ — กดเปิดโต๊ะเลย'
              : isLeader
                ? 'ผู้นำปัจจุบัน: คุณ (YOU)'
                : `ผู้นำปัจจุบัน: ${NAMES[st.leader]}`}
          </span>
        </div>

        {/* Overlay Banner */}
        {bannerVisible && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-slate-950/90 p-4 backdrop-blur-sm">
            <h2
              className={`text-2xl font-extrabold ${
                st.lastBanner.cls === 'win'
                  ? 'text-emerald-400'
                  : st.lastBanner.cls === 'crash'
                    ? 'text-red-400'
                    : 'text-blue-400'
              }`}
            >
              {st.lastBanner.title}
            </h2>
            <p className="text-sm text-slate-300">{st.lastBanner.sub}</p>
          </div>
        )}
      </div>

      {/* Big Red Button */}
      <button
        type="button"
        disabled={!running || intermissionRef.current > 0 || isLeader || !canAfford || onCd}
        onClick={handleManualPress}
        className={`flex w-full select-none flex-col items-center gap-1 rounded-2xl px-4 py-4 text-white transition active:translate-y-1 disabled:cursor-not-allowed ${
          isLeader
            ? 'bg-gradient-to-b from-emerald-600 to-emerald-700 shadow-[0_6px_0_#064e3b]'
            : onCd
              ? 'bg-gradient-to-b from-slate-600 to-slate-700 shadow-[0_6px_0_#0f172a]'
              : !running || intermissionRef.current > 0 || !canAfford
                ? 'bg-gradient-to-b from-slate-700 to-slate-800 text-slate-400 shadow-[0_6px_0_#0f172a]'
                : 'bg-gradient-to-b from-red-500 via-red-600 to-red-700 shadow-[0_7px_0_#7f1d1d,0_12px_28px_rgba(239,68,68,0.35)] hover:brightness-110'
        }`}
      >
        <span className="text-xl font-extrabold tracking-wide">
          {isLeader
            ? myBotOn
              ? 'คุณเป็นผู้นำอยู่! 🤖'
              : 'คุณเป็นผู้นำอยู่!'
            : onCd
              ? `COOLDOWN ${(st.globalCdMs / 1000).toFixed(1)}s`
              : !canAfford
                ? `เงินไม่พอ (ต้องใช้ ฿${effPrice.toFixed(2)})`
                : `PRESS — ฿${effPrice.toFixed(2)}`}
        </span>
        <span className="font-mono text-xs opacity-95">
          {isLeader
            ? `รอหมดเวลาเพื่อรับ ฿${winAmt.toFixed(2)}`
            : onCd
              ? 'รอจังหวะก่อนกดสวน...'
              : !canAfford
                ? 'กดปุ่ม +฿1,000 เพื่อเติมเงิน'
                : `ROI ${roi.toFixed(1)}x • ${weight > 0 ? `+${weight.toFixed(1)} หุ้นปันผล` : '0 หุ้น (ลุ้นพูลอย่างเดียว)'}`}
        </span>
      </button>

      {/* Player Quick Stats */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-center">
          <div className="text-[11px] text-slate-400">เงินของคุณ</div>
          <div className="mt-0.5 font-mono text-sm font-bold text-white">
            ฿{Math.round(you.balance).toLocaleString()}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-center">
          <div className="text-[11px] text-slate-400">ปันผลรอรับ</div>
          <div className="mt-0.5 font-mono text-sm font-bold text-blue-300">
            ฿{myDiv.toFixed(1)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-center">
          <div className="text-[11px] text-slate-400">หุ้น (ส่วนแบ่ง)</div>
          <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
            {you.shares.toFixed(0)} ({shrPct}%)
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-center">
          <div className="text-[11px] text-slate-400">กำไรสุทธิ</div>
          <div
            className={`mt-0.5 font-mono text-sm font-bold ${
              myPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {myPnl >= 0 ? '+' : ''}฿{Math.round(myPnl).toLocaleString()}
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="grid grid-cols-4 gap-1.5">
        <button
          type="button"
          onClick={() => {
            unlockAudio();
            const next = !runningRef.current;
            runningRef.current = next;
            setRunning(next);
            if (next && intermissionRef.current === 0) setBannerVisible(false);
            else if (!next && intermissionRef.current === 0) {
              st.lastBanner = { title: 'พักเกม', sub: 'กด "เริ่มเกม" เพื่อเล่นต่อ', cls: 'info' };
              setBannerVisible(true);
            }
            forceRender();
          }}
          className="rounded-lg bg-blue-600 px-2 py-2 text-xs font-bold text-white hover:bg-blue-500"
        >
          {running ? '⏸ พัก' : '▶ เริ่มเกม'}
        </button>
        <button
          type="button"
          onClick={() => {
            const next = (paceIdxRef.current + 1) % PACES.length;
            paceIdxRef.current = next;
            botAccumRef.current = 0;
            setPaceIdx(next);
          }}
          className="rounded-lg border border-slate-800 bg-slate-900 px-2 py-2 text-xs font-semibold text-slate-200 hover:border-slate-700"
        >
          บอท: {PACES[paceIdx].label}
        </button>
        <button
          type="button"
          onClick={() => {
            const next = !cdEnabledRef.current;
            cdEnabledRef.current = next;
            if (!next) st.globalCdMs = 0;
            setCdEnabled(next);
            forceRender();
          }}
          className={`rounded-lg border px-2 py-2 text-xs font-semibold ${
            cdEnabled
              ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
              : 'border-slate-800 bg-slate-900 text-slate-400'
          }`}
        >
          CD 0.8s
        </button>
        <button
          type="button"
          onClick={() => {
            const idx = SPEEDS.indexOf(speedRef.current);
            const next = SPEEDS[(idx + 1) % SPEEDS.length];
            speedRef.current = next;
            setSpeed(next);
          }}
          className={`rounded-lg border px-2 py-2 text-xs font-semibold ${
            speed > 1
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-slate-800 bg-slate-900 text-slate-200'
          }`}
        >
          {speed}x
        </button>

        <button
          type="button"
          onClick={() => {
            const next = !botRebuyRef.current;
            botRebuyRef.current = next;
            setBotRebuy(next);
          }}
          className={`rounded-lg border px-2 py-2 text-xs font-semibold ${
            botRebuy
              ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
              : 'border-slate-800 bg-slate-900 text-slate-400'
          }`}
        >
          Bot Rebuy
        </button>
        <button
          type="button"
          onClick={() => {
            topUpAgent(st, 'you', st.cfg.REBUY_AMOUNT);
            st.logs.unshift({ msg: `YOU เติมเงิน +฿${st.cfg.REBUY_AMOUNT}`, cls: 'you', ts: st.simTimeMs });
            forceRender();
          }}
          className="rounded-lg border border-slate-800 bg-slate-900 px-2 py-2 text-xs font-semibold text-emerald-300 hover:border-emerald-600/50"
        >
          +฿1,000
        </button>
        <button
          type="button"
          onClick={() => {
            const next = !sfxOn;
            setSfxOn(next);
            setSfxEnabled(next);
          }}
          className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs font-semibold ${
            sfxOn
              ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
              : 'border-slate-800 bg-slate-900 text-slate-400'
          }`}
        >
          {sfxOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          เสียง
        </button>
        <button
          type="button"
          onClick={resetGame}
          className="rounded-lg border border-slate-800 bg-slate-900 px-2 py-2 text-xs font-semibold text-slate-200 hover:border-slate-700"
        >
          ↻ รีเซ็ต
        </button>
      </div>

      {/* Auto-Bot v4 Panel */}
      <div
        className={`rounded-2xl border p-3.5 transition ${
          myBotOn
            ? 'border-violet-500/80 bg-violet-950/20 shadow-[0_0_20px_rgba(139,92,246,0.12)_inset]'
            : 'border-violet-500/30 bg-slate-900/80'
        }`}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-bold text-slate-100">🤖 Auto-Bot ของคุณ (v4)</div>
            <div className="text-[11px] text-slate-400">
              ปรับอัตราการกดให้สม่ำเสมอทุกความเร็วบอท (Pace-Normalized)
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const next = !myBotOnRef.current;
              myBotOnRef.current = next;
              setMyBotOn(next);
              forceRender();
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
              myBotOn
                ? 'border-violet-400 bg-violet-600 text-white'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            {myBotOn ? 'เปิดทำงาน' : 'ปิดอยู่'}
          </button>
        </div>

        {/* Built-in presets */}
        <div className="mb-2.5 grid grid-cols-4 gap-1.5">
          {(['div', 'pump', 'snip', 'bal'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setMyBotCfg({ ...BUILTIN_PRESETS[k] })}
              className="rounded-md border border-slate-700 bg-slate-800 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
            >
              {BUILTIN_PRESETS[k].name}
            </button>
          ))}
        </div>

        {/* Phases */}
        <div className="mb-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {(
            [
              ['early', 'EARLY (1–3)'],
              ['mid', 'MID (4–12)'],
              ['normal', 'NORMAL (13+)'],
              ['late', 'LATE (<6s)'],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-xs text-slate-300"
            >
              <input
                type="checkbox"
                checked={myBotCfg[key]}
                onChange={(e) => setMyBotCfg((c) => ({ ...c, [key]: e.target.checked }))}
                className="accent-violet-500"
              />
              {label}
            </label>
          ))}
        </div>

        {/* Core + Risk Inputs */}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-[10px] text-slate-400">Min ROI (×)</label>
            <input
              type="number"
              min={1}
              max={50}
              step={0.5}
              value={myBotCfg.roi}
              onChange={(e) => setMyBotCfg((c) => ({ ...c, roi: Math.max(1, Number(e.target.value) || 1) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400">Max กด/รอบ</label>
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={myBotCfg.max}
              onChange={(e) => setMyBotCfg((c) => ({ ...c, max: Math.max(1, Math.floor(Number(e.target.value) || 1)) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400">โอกาสกด/0.25s (%)</label>
            <input
              type="number"
              min={1}
              max={100}
              step={1}
              value={Math.round(myBotCfg.prob * 100)}
              onChange={(e) =>
                setMyBotCfg((c) => ({
                  ...c,
                  prob: Math.max(0.01, Math.min(1, (Number(e.target.value) || 1) / 100)),
                }))
              }
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400">Stop-Loss (฿, 0=ปิด)</label>
            <input
              type="number"
              min={0}
              step={100}
              value={myBotCfg.stopLoss}
              onChange={(e) => setMyBotCfg((c) => ({ ...c, stopLoss: Math.max(0, Number(e.target.value) || 0) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400">Take-Profit (฿, 0=ปิด)</label>
            <input
              type="number"
              min={0}
              step={100}
              value={myBotCfg.takeProfit}
              onChange={(e) => setMyBotCfg((c) => ({ ...c, takeProfit: Math.max(0, Number(e.target.value) || 0) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400">Min Pot ขั้นต่ำ (฿)</label>
            <input
              type="number"
              min={0}
              step={100}
              value={myBotCfg.minPot}
              onChange={(e) => setMyBotCfg((c) => ({ ...c, minPot: Math.max(0, Number(e.target.value) || 0) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono text-xs text-white"
            />
          </div>
        </div>

        {/* Save / Load Presets */}
        <div className="mt-3 flex gap-2 border-t border-slate-800/80 pt-3">
          <input
            type="text"
            maxLength={60}
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="ตั้งชื่อกลยุทธ์เพื่อบันทึก..."
            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500"
          />
          <button
            type="button"
            onClick={handleSavePreset}
            className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-violet-500"
          >
            <Save className="h-3.5 w-3.5" />
            บันทึก
          </button>
        </div>

        {savedPresets.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {savedPresets.map((p) => (
              <div
                key={p.id}
                className="inline-flex items-center gap-1 rounded-lg border border-violet-500/30 bg-slate-950 px-2 py-1 text-xs"
              >
                <button
                  type="button"
                  onClick={() =>
                    setMyBotCfg({
                      name: p.name,
                      early: p.early,
                      mid: p.mid,
                      normal: p.normal,
                      late: p.late,
                      roi: p.roi,
                      max: p.max,
                      prob: p.prob,
                      stopLoss: p.stopLoss || 0,
                      takeProfit: p.takeProfit || 0,
                      minPot: p.minPot || 0,
                      normalizePace: true,
                    })
                  }
                  className="font-medium text-violet-200 hover:text-white"
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => handleDeletePreset(p.id)}
                  className="text-slate-500 hover:text-red-400"
                  aria-label="ลบกลยุทธ์"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Leaderboard Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3.5">
        <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
          <span className="font-semibold text-slate-200">ตารางผู้เล่น</span>
          <span className="font-mono">Dev Fee: ฿{st.houseRake.toFixed(1)}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[300px] border-collapse font-mono text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="pb-1.5 text-left">ผู้เล่น</th>
                <th className="pb-1.5 text-right">เงินสด</th>
                <th className="pb-1.5 text-right">หุ้น</th>
                <th className="pb-1.5 text-right">ชนะ</th>
                <th className="pb-1.5 text-right">PnL</th>
              </tr>
            </thead>
            <tbody>
              {ALL_AGENT_IDS.map((id) => {
                const a = st.agents[id];
                const pnl = getAgentPnl(st, id);
                return (
                  <tr
                    key={id}
                    className={`border-b border-slate-800/50 last:border-0 ${
                      st.leader === id ? 'bg-amber-500/10' : ''
                    }`}
                  >
                    <td className={`py-1.5 text-left ${id === 'you' ? 'font-bold text-emerald-300' : ''}`}>
                      {NAMES[id]}
                      {id === 'you' && myBotOn ? ' 🤖' : ''}
                      {st.leader === id ? ' 👑' : ''}
                    </td>
                    <td className="py-1.5 text-right">฿{Math.round(a.balance).toLocaleString()}</td>
                    <td className="py-1.5 text-right">{a.shares.toFixed(1)}</td>
                    <td className="py-1.5 text-right">{a.wins}</td>
                    <td className={`py-1.5 text-right ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {pnl >= 0 ? '+' : ''}
                      {Math.round(pnl)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Charts & Export */}
      <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <span className="font-semibold text-slate-200">กราฟ Pot (60 รอบล่าสุด)</span>
          <span className="font-mono">Vol: ฿{Math.round(st.totalVolume).toLocaleString()}</span>
        </div>
        <PotChart data={[...st.potHistory]} />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-400">
          <span className="font-semibold text-slate-200">กราฟ PnL เทียบทั้ง 4 ผู้เล่น</span>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={st.roundHistory.length === 0}
              onClick={() =>
                downloadFile(
                  roundHistoryToCsv(st.roundHistory),
                  `red-button-arena-r${st.roundId - 1}.csv`,
                  'text/csv;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Download className="h-3 w-3" />
              CSV
            </button>
            <button
              type="button"
              disabled={st.roundHistory.length === 0}
              onClick={() =>
                downloadFile(
                  JSON.stringify({ cfg: st.cfg, rounds: st.roundHistory }, null, 2),
                  `red-button-arena-r${st.roundId - 1}.json`,
                  'application/json'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Download className="h-3 w-3" />
              JSON
            </button>
          </div>
        </div>
        <MultiPnlChart data={[...st.pnlHistory]} />

        <div className="flex items-center justify-between pt-1 text-xs text-slate-400">
          <span className="font-semibold text-slate-200">บันทึกการกด</span>
          <span className="font-mono">Crash: {st.crashes}</span>
        </div>
        <div className="h-32 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] leading-relaxed">
          {st.logs.length === 0 ? (
            <div className="text-slate-500">ยังไม่มีประวัติการกด</div>
          ) : (
            st.logs.slice(0, 30).map((l, idx) => (
              <div
                key={`${l.ts}-${idx}`}
                className={
                  l.cls === 'crash'
                    ? 'font-bold text-red-400'
                    : l.cls === 'win'
                      ? 'font-bold text-emerald-400'
                      : l.cls === 'you'
                        ? 'text-blue-300'
                        : 'text-slate-300'
                }
              >
                {l.msg}
              </div>
            ))
          )}
        </div>
      </div>

      <ProvablyFairCard
        roundId={st.roundId}
        seedHash={st.seedHash}
        lastRevealed={st.lastRevealed}
      />

      <p className="pb-2 text-center text-[11px] leading-relaxed text-slate-500">
        สูตรปัจจุบัน: Pot {(st.cfg.POT_SHARE * 100).toFixed(0)}% • Div {(st.cfg.DIV_SHARE * 100).toFixed(0)}% • Seed{' '}
        {(st.cfg.SEED_SHARE * 100).toFixed(0)}% • Fee {(st.cfg.FEE_SHARE * 100).toFixed(0)}%
        <br />
        ไม้ 1–3 = 1 หุ้น | ไม้ 4–12 = <b className="text-slate-300">{st.cfg.MID_MULT} หุ้น</b> | ไม้ 13+ = 1 หุ้น |{' '}
        {st.cfg.LATE_WINDOW_SEC} วิสุดท้าย = <b className="text-slate-300">ราคา ×{st.cfg.LATE_MULT} (0 หุ้น)</b>
        {st.cfg.ANTI_DEATH_SPIRAL ? (
          <>
            <br />
            กันพูลแห้ง: พูลต่ำกว่า ฿{st.cfg.MIN_POT_TARGET} จ่าย {(st.cfg.LOW_POT_BASE_PAYOUT * 100).toFixed(0)}% และดึง Seed 50%
          </>
        ) : null}
      </p>
    </div>
  );
};
