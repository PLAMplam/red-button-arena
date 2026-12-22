import React, { useEffect, useRef } from 'react';

interface PotChartProps {
  data: number[];
  height?: number;
}

export const PotChart: React.FC<PotChartProps> = ({ data, height = 84 }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const rect = cvs.getBoundingClientRect();
    const cssW = Math.max(240, rect.width || 440);
    const cssH = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    cvs.width = Math.round(cssW * dpr);
    cvs.height = Math.round(cssH * dpr);

    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      const y = (cssH / 3) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }

    if (data.length < 2) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('รอข้อมูลอย่างน้อย 2 รอบ...', 10, cssH / 2 + 4);
      return;
    }

    const max = Math.max(...data, 100);
    const min = Math.min(...data, 0);
    const span = Math.max(1, max - min);
    const padX = 8;
    const padY = 10;

    ctx.beginPath();
    data.forEach((v, i) => {
      const x = padX + (i / (data.length - 1)) * (cssW - padX * 2);
      const y = cssH - padY - ((v - min) / span) * (cssH - padY * 2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineTo(cssW - padX, cssH - padY);
    ctx.lineTo(padX, cssH - padY);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, 'rgba(59, 130, 246, 0.32)');
    grad.addColorStop(1, 'rgba(59, 130, 246, 0.0)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Min/Max labels
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`Max ฿${Math.round(max).toLocaleString()}`, 8, 12);
    ctx.fillText(`Min ฿${Math.round(min).toLocaleString()}`, 8, cssH - 4);
  }, [data, data.length, data[data.length - 1], height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: `${height}px` }}
      className="block rounded-lg border border-slate-800 bg-slate-950"
    />
  );
};

export interface PnlPoint {
  round?: number;
  roundId?: number;
  you: number;
  dividend: number;
  pumper: number;
  sniper: number;
}

const SERIES: Array<{ key: 'you' | 'dividend' | 'pumper' | 'sniper'; label: string; color: string }> = [
  { key: 'you', label: 'YOU', color: '#10b981' },
  { key: 'dividend', label: 'DIV', color: '#3b82f6' },
  { key: 'pumper', label: 'PUMP', color: '#f59e0b' },
  { key: 'sniper', label: 'SNIP', color: '#f43f5e' },
];

export const MultiPnlChart: React.FC<{ data: PnlPoint[]; height?: number }> = ({
  data,
  height = 120,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const rect = cvs.getBoundingClientRect();
    const cssW = Math.max(240, rect.width || 440);
    const cssH = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    cvs.width = Math.round(cssW * dpr);
    cvs.height = Math.round(cssH * dpr);

    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    if (data.length < 2) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('รอจบอย่างน้อย 1 รอบเพื่อแสดงกราฟ PnL...', 10, cssH / 2 + 4);
      return;
    }

    let minVal = 0;
    let maxVal = 0;
    for (const pt of data) {
      for (const s of SERIES) {
        const v = pt[s.key];
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    const span = Math.max(100, maxVal - minVal);
    const padX = 10;
    const padY = 14;
    const mapY = (v: number) => cssH - padY - ((v - minVal) / span) * (cssH - padY * 2);

    // Zero baseline
    const zeroY = mapY(0);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.3)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, zeroY);
    ctx.lineTo(cssW - padX, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const s of SERIES) {
      ctx.beginPath();
      data.forEach((pt, i) => {
        const x = padX + (i / (data.length - 1)) * (cssW - padX * 2);
        const y = mapY(pt[s.key]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.key === 'you' ? 2.4 : 1.7;
      ctx.stroke();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`+฿${Math.round(maxVal).toLocaleString()}`, 8, 11);
    ctx.fillText(`฿${Math.round(minVal).toLocaleString()}`, 8, cssH - 4);
  }, [data, data.length, data[data.length - 1], height]);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300">
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: `${height}px` }}
        className="block rounded-lg border border-slate-800 bg-slate-950"
      />
    </div>
  );
};
