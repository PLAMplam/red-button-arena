import React, { useState } from 'react';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { verifyRevealedRound, type RevealedRound } from '../../shared/engine.js';

interface ProvablyFairCardProps {
  roundId: number;
  seedHash?: string;
  lastRevealed?: RevealedRound | null;
}

export const ProvablyFairCard: React.FC<ProvablyFairCardProps> = ({
  roundId,
  seedHash,
  lastRevealed,
}) => {
  const [verifiedRoundId, setVerifiedRoundId] = useState<number | null>(null);
  const [verifyRes, setVerifyRes] = useState<{
    valid: boolean;
    computedHash: string;
    crashRoll: number | null;
  } | null>(null);

  const handleVerify = () => {
    if (!lastRevealed) return;
    const res = verifyRevealedRound(lastRevealed);
    setVerifiedRoundId(lastRevealed.roundId);
    setVerifyRes(res);
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3.5 text-xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-bold text-slate-200">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          Provably Fair (Commit–Reveal SHA-256)
        </span>
        <span className="font-mono text-[11px] text-slate-400">RND #{roundId}</span>
      </div>

      <div className="rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px]">
        <div className="text-slate-400">Active Seed Hash (ผูกไว้ก่อนเริ่มรอบ):</div>
        <div className="mt-0.5 break-all text-emerald-300">{seedHash || 'กำลังสร้าง...'}</div>
      </div>

      {lastRevealed && (
        <div className="mt-2 space-y-1.5 rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-300">
              รอบที่จบแล้ว #{lastRevealed.roundId} ({lastRevealed.isCrash ? 'CRASH' : lastRevealed.leader || 'TIMEOUT'} •{' '}
              {lastRevealed.presses} ไม้ • จ่าย ฿{lastRevealed.payout.toFixed(2)})
            </span>
            <button
              type="button"
              onClick={handleVerify}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-sans text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25"
            >
              🔍 ตรวจ SHA-256
            </button>
          </div>
          <div className="break-all text-slate-400">
            Seed: <span className="text-blue-300">{lastRevealed.serverSeed}</span>
          </div>
          <div className="break-all text-slate-500">Hash: {lastRevealed.seedHash}</div>

          {verifyRes && verifiedRoundId === lastRevealed.roundId && (
            <div
              className={`mt-1 flex flex-wrap items-center gap-1.5 rounded px-2 py-1 font-sans text-[11px] ${
                verifyRes.valid
                  ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border border-red-500/40 bg-red-500/10 text-red-300'
              }`}
            >
              {verifyRes.valid ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {verifyRes.valid
                  ? `SHA-256(serverSeed) ตรงกับ Hash ก่อนเริ่มรอบ 100%${
                      verifyRes.crashRoll !== null
                        ? ` • Crash Roll ไม้สุดท้าย = ${(verifyRes.crashRoll * 100).toFixed(2)}%`
                        : ''
                    }`
                  : 'Hash ไม่ตรงกัน!'}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
