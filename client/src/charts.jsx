import { useState } from 'react';

/** Smooth path through the points without overshooting (horizontal tangents at each point). */
const smooth = (pts) => pts.map(([x, y], i) => {
  if (!i) return `M${x},${y}`;
  const [px, py] = pts[i - 1];
  const mid = (px + x) / 2;
  return `C${mid},${py} ${mid},${y} ${x},${y}`;
}).join('');

const scale = (values, w, h, pad, top = Math.max(1, ...values)) =>
  values.map((v, i) => [values.length < 2 ? w / 2 : pad + (i * (w - 2 * pad)) / (values.length - 1), h - pad - (v / top) * (h - 2 * pad)]);

export function Spark({ values, color }) {
  const pts = scale(values.length < 2 ? [values[0] || 0, values[0] || 0] : values, 120, 48, 3);
  const line = smooth(pts);
  const id = `spark-${color.slice(1)}`;
  return (
    <svg className="spark" viewBox="0 0 120 48" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${line}L${pts.at(-1)[0]},48L${pts[0][0]},48Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const short = (n) => (n >= 1e7 ? `${+(n / 1e7).toFixed(1)}Cr` : n >= 1e5 ? `${+(n / 1e5).toFixed(1)}L` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : `${Math.round(n)}`);

function niceTop(max) {
  if (max <= 0) return 1000;
  const step = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 8, 10].map((m) => m * step).find((v) => v >= max);
}

export function AreaChart({ points, format }) {
  const [hover, setHover] = useState(null);
  const W = 640, H = 220, L = 46, R = 12, T = 12, B = 26;
  const top = niceTop(Math.max(0, ...points.map((p) => p.value)));
  const x = (i) => (points.length < 2 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1));
  const y = (v) => H - B - (v / top) * (H - T - B);
  const pts = points.map((p, i) => [x(i), y(p.value)]);
  const line = smooth(pts);
  const every = Math.ceil(points.length / 7);
  const move = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * W;
    setHover(pts.reduce((best, p, i) => (Math.abs(p[0] - at) < Math.abs(pts[best][0] - at) ? i : best), 0));
  };
  const h = hover !== null && points[hover] ? hover : null;
  return (
    <div className="area">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sales chart. ${points.map((p) => `${p.label}: ${format(p.value)}`).join(', ')}`}
        onPointerMove={move} onPointerLeave={() => setHover(null)}>
        <defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fd7e14" stopOpacity=".35" /><stop offset="1" stopColor="#fd7e14" stopOpacity="0" /></linearGradient></defs>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}><line x1={L} x2={W - R} y1={y(top * f)} y2={y(top * f)} className="grid" /><text x={L - 8} y={y(top * f) + 4} textAnchor="end">{short(top * f)}</text></g>
        ))}
        {points.map((p, i) => i % every === 0 && <text key={p.label} x={x(i)} y={H - 6} textAnchor="middle">{p.label}</text>)}
        {pts.length > 1 && <path d={`${line}L${pts.at(-1)[0]},${H - B}L${pts[0][0]},${H - B}Z`} fill="url(#area)" />}
        <path d={line} fill="none" stroke="#fd7e14" strokeWidth="2.500" />
        {pts.map(([px, py], i) => <circle key={points[i].label} cx={px} cy={py} r={h === i ? 5.500 : points.length > 14 ? 0 : 3} className="dot" />)}
        {h !== null && <line x1={pts[h][0]} x2={pts[h][0]} y1={pts[h][1]} y2={H - B} className="guide" />}
      </svg>
      {h !== null && (
        <div className="tip" style={{ left: `${(pts[h][0] / W) * 100}%`, top: `${(pts[h][1] / H) * 100}%` }}>
          <b>{format(points[h].value)}</b><small>{points[h].label}</small>
        </div>
      )}
    </div>
  );
}

export function Donut({ parts, centre, caption }) {
  const total = parts.reduce((t, p) => t + p.value, 0);
  const r = 62, c = 2 * Math.PI * r;
  let used = 0;
  return (
    <svg className="donut" viewBox="0 0 160 160" role="img" aria-label={parts.map((p) => `${p.label}: ${p.value}`).join(', ')}>
      <circle cx="80" cy="80" r={r} fill="none" stroke="#eef0f4" strokeWidth="22" />
      {total > 0 && parts.map((p) => {
        const len = (p.value / total) * c;
        const arc = <circle key={p.label} cx="80" cy="80" r={r} fill="none" stroke={p.color} strokeWidth="22"
          strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-used} transform="rotate(-90 80 80)" />;
        used += len;
        return arc;
      })}
      <text x="80" y="82" textAnchor="middle" className="big">{centre}</text>
      <text x="80" y="102" textAnchor="middle">{caption}</text>
    </svg>
  );
}
