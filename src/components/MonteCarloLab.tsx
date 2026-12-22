import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc } from 'firebase/firestore';
import { Play, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react';
import {
  BUILTIN_PRESETS,
  DEFAULT_CFG,
  normalizeConfig,
  type ArenaConfig,
  type MyBotConfig,
} from '../../shared/engine.js';
import {
  optimizeMyBot,
  runMonteCarlo,
  type BotOptimizationResult,
  type MonteCarloResult,
} from '../../shared/simulator.js';
import { OperationType, auth, db, handleFirestoreError } from '../lib/firebase';
import { MultiPnlChart } from './HiDpiCharts';

export interface SavedSimRun {
  id: string;
  ownerId: string;
  label: string;
  rounds: number;
  paceMs: number;
  cdEnabled: boolean;
  crashRate: number;
  avgPot: number;
  totalVolume: number;
  houseRake: number;
  invariantOk: boolean;
  topAgent: string;
  summaryJson: string;
  createdAtMs: number;
}

interface MonteCarloLabProps {
  activeConfig: ArenaConfig;
  user: User | null;
  savedRuns: SavedSimRun[];
  onApplyConfig: (cfg: ArenaConfig) => void;
  onApplyBestBot: (cfg: MyBotConfig) => void;
  onRequestSignIn: () => Promise<boolean>;
}

export const MonteCarloLab: React.FC<MonteCarloLabProps> = ({
  activeConfig,
  user,
  savedRuns,
  onApplyConfig,
  onApplyBestBot,
  onRequestSignIn,
}) => {
  const [draftCfg, setDraftCfg] = useState<ArenaConfig>({ ...activeConfig });
  const [rounds, setRounds] = useState(2000);
  const [paceMs, setPaceMs] = useState(900);
  const [cdEnabled, setCdEnabled] = useState(true);
  const [seed, setSeed] = useState(2026);
  const [presetKey, setPresetKey] = useState<'div' | 'pump' | 'snip' | 'bal'>('bal');

  const [simResult, setSimResult] = useState<MonteCarloResult>(() =>
    runMonteCarlo({ rounds: 1000, paceMs: 900, cdEnabled: true, seed: 2026, cfg: activeConfig })
  );
  const [optResults, setOptResults] = useState<BotOptimizationResult[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const shareSumPct = Math.round(
    (draftCfg.POT_SHARE + draftCfg.DIV_SHARE + draftCfg.SEED_SHARE + draftCfg.FEE_SHARE) * 100
  );

  const handleRunSim = () => {
    const cleanCfg = normalizeConfig(draftCfg);
    const res = runMonteCarlo({
      rounds,
      paceMs,
      cdEnabled,
      myBotOn: true,
      myBotCfg: BUILTIN_PRESETS[presetKey],
      cfg: cleanCfg,
      seed,
    });
    setSimResult(res);
    setNotice(`รันจำลอง ${rounds.toLocaleString()} รอบเสร็จสมบูรณ์ — Invariant: ${res.invariantOk ? 'BAL OK' : 'ERROR'}`);
  };

  const handleOptimize = () => {
    const cleanCfg = normalizeConfig(draftCfg);
    const res = optimizeMyBot({
      roundsPerCandidate: 400,
      paceMs,
      cdEnabled,
      cfg: cleanCfg,
      seed,
    });
    setOptResults(res);
    setNotice(`ค้นพบกลยุทธ์เด่นสุด: "${res[0].label}" (EV ${res[0].evPerRound >= 0 ? '+' : ''}฿${res[0].evPerRound.toFixed(2)}/รอบ)`);
  };

  const handleSaveRun = async () => {
    let currentUser = user;
    if (!currentUser) {
      const ok = await onRequestSignIn();
      if (!ok) return;
      currentUser = auth.currentUser;
    }
    if (!currentUser) return;

    const label = `Sim ${simResult.rounds}R • Pot ${(simResult.cfg.POT_SHARE * 100).toFixed(0)}/Div ${(simResult.cfg.DIV_SHARE * 100).toFixed(0)}`.slice(0, 80);
    const summaryJson = JSON.stringify({
      agents: simResult.agents.map((a) => ({
        name: a.name,
        netPnl: Number(a.netPnl.toFixed(1)),
        evPerRound: Number(a.evPerRound.toFixed(2)),
        winRate: Number(a.winRate.toFixed(1)),
        maxDrawdown: Number(a.maxDrawdown.toFixed(1)),
      })),
    }).slice(0, 4000);

    try {
      await addDoc(collection(db, 'simRuns'), {
        ownerId: currentUser.uid,
        label,
        rounds: simResult.rounds,
        paceMs: simResult.paceMs,
        cdEnabled: simResult.cdEnabled,
        crashRate: Number(simResult.crashRate.toFixed(2)),
        avgPot: Number(simResult.avgPot.toFixed(2)),
        totalVolume: Number(simResult.totalVolume.toFixed(2)),
        houseRake: Number(simResult.houseRake.toFixed(2)),
        invariantOk: simResult.invariantOk,
        topAgent: simResult.topAgent,
        summaryJson,
        createdAtMs: Date.now(),
      });
      setNotice(`บันทึกรายงาน "${label}" เรียบร้อยแล้ว`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'simRuns');
    }
  };

  const handleDeleteRun = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'simRuns', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `simRuns/${id}`);
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-blue-500/40 bg-blue-950/40 px-3 py-2 text-xs text-blue-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="ml-2 text-blue-300 hover:text-white">
            ✕
          </button>
        </div>
      )}

      {/* Parameter Sandbox */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-white">Parameter Sandbox (สูตร sim_v10)</h2>
            <p className="text-xs text-slate-400">
              ปรับสัดส่วนและตัวคูณ แล้วกดจำลองหรือส่งไปใช้ในโหมดเล่นเดี่ยว (สัดส่วนรวมปัจจุบัน: {shareSumPct}% — ระบบจะปรับสมดุลเป็น 100% อัตโนมัติ)
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setDraftCfg({ ...DEFAULT_CFG });
                onApplyConfig({ ...DEFAULT_CFG });
                setNotice('คืนค่าสูตรมาตรฐาน sim_v10 แล้ว');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              ค่าเริ่มต้น
            </button>
            <button
              type="button"
              onClick={() => {
                const normalized = normalizeConfig(draftCfg);
                setDraftCfg(normalized);
                onApplyConfig(normalized);
                setNotice('นำสูตรจาก Sandbox ไปใช้ในโหมดเล่นเดี่ยวแล้ว');
              }}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
            >
              ใช้ในโหมดเล่นเดี่ยว
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {[
            { label: 'Pot Share (%)', key: 'POT_SHARE' as const, mult: 100, step: 1 },
            { label: 'Div Share (%)', key: 'DIV_SHARE' as const, mult: 100, step: 1 },
            { label: 'Seed Share (%)', key: 'SEED_SHARE' as const, mult: 100, step: 1 },
            { label: 'Dev Fee (%)', key: 'FEE_SHARE' as const, mult: 100, step: 0.5 },
            { label: 'MID Share (×)', key: 'MID_MULT' as const, mult: 1, step: 0.5 },
            { label: 'LATE Price (×)', key: 'LATE_MULT' as const, mult: 1, step: 0.1 },
            { label: 'Base Crash (%)', key: 'BASE_CRASH' as const, mult: 100, step: 0.2 },
            { label: 'Hard Cap (sec)', key: 'HARD_CAP_SEC' as const, mult: 1, step: 5 },
            { label: 'Min Pot Target (฿)', key: 'MIN_POT_TARGET' as const, mult: 1, step: 50 },
            { label: 'Low-Pot Payout (%)', key: 'LOW_POT_BASE_PAYOUT' as const, mult: 100, step: 5 },
          ].map((item) => (
            <div key={item.key}>
              <label className="block text-[11px] text-slate-400">{item.label}</label>
              <input
                type="number"
                step={item.step}
                value={Number((draftCfg[item.key] * item.mult).toFixed(2))}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (!Number.isFinite(val)) return;
                  setDraftCfg((c) => ({ ...c, [item.key]: Math.max(0, val / item.mult) }));
                }}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white"
              />
            </div>
          ))}
          <div className="col-span-2 flex items-end">
            <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 py-1.5 text-xs font-semibold text-amber-200">
              <input
                type="checkbox"
                checked={draftCfg.ANTI_DEATH_SPIRAL}
                onChange={(e) => setDraftCfg((c) => ({ ...c, ANTI_DEATH_SPIRAL: e.target.checked }))}
                className="accent-amber-500"
              />
              เปิดระบบกันพูลแห้ง (Anti-Death Spiral: พูลต่ำจ่าย 40% / Seed 50%)
            </label>
          </div>
        </div>
      </div>

      {/* Monte Carlo Runner */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white">Monte Carlo Simulator</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleRunSim}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500"
            >
              <Play className="h-3.5 w-3.5" />
              รันจำลอง ({rounds.toLocaleString()} รอบ)
            </button>
            <button
              type="button"
              onClick={handleOptimize}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-violet-500"
            >
              <Sparkles className="h-3.5 w-3.5" />
              หาค่าบอทที่ดีที่สุด
            </button>
            <button
              type="button"
              onClick={handleSaveRun}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Save className="h-3.5 w-3.5" />
              บันทึกรายงาน
            </button>
          </div>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          <div>
            <label className="block text-[11px] text-slate-400">จำนวนรอบ</label>
            <select
              value={rounds}
              onChange={(e) => setRounds(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white"
            >
              <option value={500}>500 รอบ</option>
              <option value={2000}>2,000 รอบ</option>
              <option value={5000}>5,000 รอบ</option>
              <option value={10000}>10,000 รอบ</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400">ความเร็วบอท</label>
            <select
              value={paceMs}
              onChange={(e) => setPaceMs(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white"
            >
              <option value={900}>0.9s</option>
              <option value={1200}>1.2s</option>
              <option value={250}>0.25s</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400">โปรไฟล์ YOU</label>
            <select
              value={presetKey}
              onChange={(e) => setPresetKey(e.target.value as 'div' | 'pump' | 'snip' | 'bal')}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
            >
              <option value="div">สาย DIV</option>
              <option value="pump">สาย PUMP</option>
              <option value="snip">สาย SNIP</option>
              <option value="bal">สมดุล</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400">Random Seed</label>
            <input
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 1)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white"
            />
          </div>
          <div className="flex items-end">
            <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-950 py-1.5 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={cdEnabled}
                onChange={(e) => setCdEnabled(e.target.checked)}
                className="accent-blue-500"
              />
              Global CD
            </label>
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5">
            <div className="text-[10px] text-slate-400">Accounting Invariant</div>
            <div className={`font-mono text-sm font-bold ${simResult.invariantOk ? 'text-emerald-400' : 'text-red-400'}`}>
              {simResult.invariantOk ? 'BAL OK (0 drift)' : `FAIL (${simResult.invariantFailures})`}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5">
            <div className="text-[10px] text-slate-400">Avg / Max Pot</div>
            <div className="font-mono text-sm font-bold text-white">
              ฿{Math.round(simResult.avgPot).toLocaleString()} / ฿{Math.round(simResult.maxPot).toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5">
            <div className="text-[10px] text-slate-400">Crash Rate / Presses</div>
            <div className="font-mono text-sm font-bold text-amber-300">
              {simResult.crashRate.toFixed(1)}% / {simResult.avgPressesPerRound.toFixed(1)} ไม้
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5">
            <div className="text-[10px] text-slate-400">House Rake / Volume</div>
            <div className="font-mono text-sm font-bold text-blue-300">
              ฿{Math.round(simResult.houseRake).toLocaleString()} / ฿{Math.round(simResult.totalVolume).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Agent Metrics Table */}
        <div className="mb-4 overflow-x-auto">
          <table className="w-full min-w-[460px] border-collapse font-mono text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="pb-1.5 text-left">สายผู้เล่น</th>
                <th className="pb-1.5 text-right">Net PnL</th>
                <th className="pb-1.5 text-right">EV/รอบ</th>
                <th className="pb-1.5 text-right">Win %</th>
                <th className="pb-1.5 text-right">ปันผลรวม</th>
                <th className="pb-1.5 text-right">Max DD</th>
                <th className="pb-1.5 text-right">Rebuy</th>
              </tr>
            </thead>
            <tbody>
              {simResult.agents.map((a) => (
                <tr key={a.id} className="border-b border-slate-800/50 last:border-0">
                  <td className={`py-1.5 text-left font-bold ${a.id === 'you' ? 'text-emerald-300' : 'text-slate-200'}`}>
                    {a.name}
                  </td>
                  <td className={`py-1.5 text-right ${a.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {a.netPnl >= 0 ? '+' : ''}฿{Math.round(a.netPnl).toLocaleString()}
                  </td>
                  <td className={`py-1.5 text-right ${a.evPerRound >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {a.evPerRound >= 0 ? '+' : ''}฿{a.evPerRound.toFixed(2)}
                  </td>
                  <td className="py-1.5 text-right">{a.winRate.toFixed(1)}%</td>
                  <td className="py-1.5 text-right text-blue-300">฿{Math.round(a.totalDivs).toLocaleString()}</td>
                  <td className="py-1.5 text-right text-amber-300">-฿{Math.round(a.maxDrawdown).toLocaleString()}</td>
                  <td className="py-1.5 text-right text-slate-400">฿{Math.round(a.rebuy).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Equity Curve */}
        <MultiPnlChart data={simResult.equityCurve} height={140} />
      </div>

      {/* Optimizer Results */}
      {optResults && (
        <div className="rounded-2xl border border-violet-500/40 bg-slate-900 p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-bold text-violet-200">ผลการจัดอันดับกลยุทธ์ Auto-Bot (400 รอบ/สาย)</h3>
            <button
              type="button"
              onClick={() => onApplyBestBot({ ...optResults[0].config, name: optResults[0].label })}
              className="rounded-lg bg-violet-600 px-3 py-1 text-xs font-bold text-white hover:bg-violet-500"
            >
              ส่งอันดับ 1 ไปโหมดเล่นเดี่ยว
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-1.5 text-left">กลยุทธ์</th>
                  <th className="pb-1.5 text-right">EV/รอบ</th>
                  <th className="pb-1.5 text-right">Net PnL</th>
                  <th className="pb-1.5 text-right">Win %</th>
                  <th className="pb-1.5 text-right">Max DD</th>
                  <th className="pb-1.5 text-right">เลือก</th>
                </tr>
              </thead>
              <tbody>
                {optResults.map((r, i) => (
                  <tr key={r.label} className="border-b border-slate-800/50 last:border-0">
                    <td className="py-1.5 text-left font-sans text-slate-200">
                      #{i + 1} {r.label}
                    </td>
                    <td className={`py-1.5 text-right ${r.evPerRound >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {r.evPerRound >= 0 ? '+' : ''}฿{r.evPerRound.toFixed(2)}
                    </td>
                    <td className={`py-1.5 text-right ${r.netPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {r.netPnl >= 0 ? '+' : ''}฿{Math.round(r.netPnl).toLocaleString()}
                    </td>
                    <td className="py-1.5 text-right">{r.winRate.toFixed(1)}%</td>
                    <td className="py-1.5 text-right text-amber-300">-฿{Math.round(r.maxDrawdown).toLocaleString()}</td>
                    <td className="py-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => onApplyBestBot({ ...r.config, name: r.label })}
                        className="rounded border border-violet-500/40 px-2 py-0.5 text-[10px] text-violet-200 hover:bg-violet-600/30"
                      >
                        ใช้
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Saved Simulation Reports */}
      {savedRuns.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <h3 className="mb-2 text-sm font-bold text-slate-200">รายงานจำลองที่บันทึกไว้</h3>
          <div className="space-y-2">
            {savedRuns.map((run) => (
              <div
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-100">{run.label}</div>
                  <div className="font-mono text-[11px] text-slate-400">
                    Top: {run.topAgent} • Avg Pot ฿{Math.round(run.avgPot).toLocaleString()} • Crash {run.crashRate}% •{' '}
                    {run.invariantOk ? 'BAL OK' : 'ERR'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteRun(run.id)}
                  className="text-slate-500 hover:text-red-400"
                  aria-label="ลบรายงาน"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
