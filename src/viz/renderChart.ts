import { Resvg } from '@resvg/resvg-js';
import type { ChartData } from './types.js';

const W = 960;
const H = 540;
const FONT = "'Segoe UI', 'DejaVu Sans', Arial, sans-serif";
const PALETTE = ['#2F6FDE', '#F2994A', '#27AE60', '#9B51E0', '#EB5757', '#00A3A3', '#F2C94C', '#6C757D'];
const INK = '#1F2937';
const MUTED = '#6B7280';
const GRID = '#E5E7EB';

const money = (d: ChartData, n: number): string => `${d.unit ?? ''}${fmt(n)}`;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function fmt(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${trim(n / 1e9)}B`;
  if (a >= 1e6) return `${trim(n / 1e6)}M`;
  if (a >= 1e4) return `${trim(n / 1e3)}K`;
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1);
}

function trim(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '');
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

function frame(title: string, subtitle: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}">
<rect width="${W}" height="${H}" fill="#FFFFFF"/>
<text x="32" y="44" font-size="24" font-weight="700" fill="${INK}">${esc(clip(title, 70))}</text>
<text x="32" y="68" font-size="14" fill="${MUTED}">${esc(subtitle)}</text>
${body}
</svg>`;
}

function verticalBars(d: ChartData): string {
  const left = 72, right = 32, top = 96, bottom = 96;
  const pw = W - left - right, ph = H - top - bottom;
  const max = niceMax(d.meta.max);
  const n = d.series.length;
  const slot = pw / n;
  const bw = Math.min(72, slot * 0.64);
  let s = '';
  for (let i = 0; i <= 4; i++) {
    const y = top + ph - (ph * i) / 4;
    s += `<line x1="${left}" y1="${y}" x2="${W - right}" y2="${y}" stroke="${GRID}"/>`;
    s += `<text x="${left - 8}" y="${y + 4}" font-size="12" fill="${MUTED}" text-anchor="end">${money(d, (max * i) / 4)}</text>`;
  }
  d.series.forEach((p, i) => {
    const h = Math.max(0, (Math.max(p.value, 0) / max) * ph);
    const x = left + slot * i + (slot - bw) / 2;
    const y = top + ph - h;
    s += `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="4" fill="${PALETTE[0]}"/>`;
    s += `<text x="${x + bw / 2}" y="${y - 6}" font-size="12" font-weight="600" fill="${INK}" text-anchor="middle">${money(d, p.value)}</text>`;
    const cx = x + bw / 2, cy = top + ph + 16;
    const label = esc(clip(p.label, n > 8 ? 12 : 18));
    s += n > 6
      ? `<text x="${cx}" y="${cy}" font-size="12" fill="${MUTED}" text-anchor="end" transform="rotate(-35 ${cx} ${cy})">${label}</text>`
      : `<text x="${cx}" y="${cy + 4}" font-size="12" fill="${MUTED}" text-anchor="middle">${label}</text>`;
  });
  return s;
}

function horizontalBars(d: ChartData): string {
  const top = 92, bottom = 28, right = 80;
  const longest = Math.max(...d.series.map(p => Math.min(p.label.length, 28)));
  const left = Math.min(260, Math.max(110, longest * 7.4 + 24));
  const pw = W - left - right, ph = H - top - bottom;
  const max = niceMax(d.meta.max);
  const n = d.series.length;
  const slot = ph / n;
  const bh = Math.min(34, slot * 0.68);
  let s = '';
  for (let i = 0; i <= 4; i++) {
    const x = left + (pw * i) / 4;
    s += `<line x1="${x}" y1="${top}" x2="${x}" y2="${H - bottom}" stroke="${GRID}"/>`;
  }
  d.series.forEach((p, i) => {
    const w = Math.max(0, (Math.max(p.value, 0) / max) * pw);
    const y = top + slot * i + (slot - bh) / 2;
    s += `<text x="${left - 10}" y="${y + bh / 2 + 4}" font-size="13" fill="${INK}" text-anchor="end">${esc(clip(p.label, 28))}</text>`;
    s += `<rect x="${left}" y="${y}" width="${w}" height="${bh}" rx="4" fill="${PALETTE[0]}"/>`;
    s += `<text x="${left + w + 8}" y="${y + bh / 2 + 4}" font-size="13" font-weight="600" fill="${INK}">${money(d, p.value)}</text>`;
  });
  return s;
}

function line(d: ChartData): string {
  const left = 72, right = 40, top = 96, bottom = 80;
  const pw = W - left - right, ph = H - top - bottom;
  const max = niceMax(d.meta.max);
  const n = d.series.length;
  const xAt = (i: number) => left + (n === 1 ? pw / 2 : (pw * i) / (n - 1));
  const yAt = (v: number) => top + ph - (Math.max(v, 0) / max) * ph;
  let s = '';
  for (let i = 0; i <= 4; i++) {
    const y = top + ph - (ph * i) / 4;
    s += `<line x1="${left}" y1="${y}" x2="${W - right}" y2="${y}" stroke="${GRID}"/>`;
    s += `<text x="${left - 8}" y="${y + 4}" font-size="12" fill="${MUTED}" text-anchor="end">${money(d, (max * i) / 4)}</text>`;
  }
  const pts = d.series.map((p, i) => `${xAt(i)},${yAt(p.value)}`).join(' ');
  const area = `${xAt(0)},${top + ph} ${pts} ${xAt(n - 1)},${top + ph}`;
  s += `<polygon points="${area}" fill="${PALETTE[0]}" opacity="0.12"/>`;
  s += `<polyline points="${pts}" fill="none" stroke="${PALETTE[0]}" stroke-width="3" stroke-linejoin="round"/>`;
  const every = Math.ceil(n / 12);
  d.series.forEach((p, i) => {
    s += `<circle cx="${xAt(i)}" cy="${yAt(p.value)}" r="4" fill="#fff" stroke="${PALETTE[0]}" stroke-width="2.5"/>`;
    if (i % every === 0) {
      s += `<text x="${xAt(i)}" y="${yAt(p.value) - 10}" font-size="12" font-weight="600" fill="${INK}" text-anchor="middle">${money(d, p.value)}</text>`;
      const cy = top + ph + 20;
      s += `<text x="${xAt(i)}" y="${cy}" font-size="12" fill="${MUTED}" text-anchor="end" transform="rotate(-30 ${xAt(i)} ${cy})">${esc(clip(p.label, 12))}</text>`;
    }
  });
  return s;
}

function pie(d: ChartData): string {
  const cx = 300, cy = 310, R = 170, r = 88;
  const total = d.series.reduce((a, p) => a + Math.max(p.value, 0), 0) || 1;
  let a0 = -Math.PI / 2;
  let s = '';
  d.series.forEach((p, i) => {
    const frac = Math.max(p.value, 0) / total;
    if (frac === 0) return;
    const a1 = a0 + frac * Math.PI * 2;
    const color = PALETTE[i % PALETTE.length];
    if (frac >= 0.9999) {
      s += `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="${color}" stroke-width="${R - r}"/>`;
    } else {
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p1 = [cx + R * Math.cos(a0), cy + R * Math.sin(a0)];
      const p2 = [cx + R * Math.cos(a1), cy + R * Math.sin(a1)];
      const p3 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
      const p4 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
      s += `<path d="M${p1} A${R},${R} 0 ${large} 1 ${p2} L${p3} A${r},${r} 0 ${large} 0 ${p4} Z" fill="${color}" stroke="#fff" stroke-width="2"/>`;
    }
    a0 = a1;
  });
  s += `<text x="${cx}" y="${cy - 2}" font-size="26" font-weight="700" fill="${INK}" text-anchor="middle">${money(d, total)}</text>`;
  s += `<text x="${cx}" y="${cy + 20}" font-size="13" fill="${MUTED}" text-anchor="middle">total</text>`;
  d.series.slice(0, 12).forEach((p, i) => {
    const y = 120 + i * 32;
    const pct = Math.round((Math.max(p.value, 0) / total) * 100);
    s += `<rect x="560" y="${y - 12}" width="16" height="16" rx="3" fill="${PALETTE[i % PALETTE.length]}"/>`;
    s += `<text x="586" y="${y + 1}" font-size="14" fill="${INK}">${esc(clip(p.label, 26))}</text>`;
    s += `<text x="${W - 32}" y="${y + 1}" font-size="14" font-weight="600" fill="${INK}" text-anchor="end">${money(d, p.value)} (${pct}%)</text>`;
  });
  return s;
}

function funnel(d: ChartData): string {
  const top = 96, bottom = 24;
  const n = d.series.length;
  const slot = (H - top - bottom) / n;
  const bh = Math.min(52, slot * 0.84);
  const max = d.meta.max || 1;
  const labelCol = 230, rightCol = 110;
  const maxW = W - labelCol - rightCol - 32;
  const cx = labelCol + 16 + maxW / 2;
  let s = '';
  d.series.forEach((p, i) => {
    const w = Math.max(40, (Math.max(p.value, 0) / max) * maxW);
    const y = top + slot * i + (slot - bh) / 2;
    s += `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${bh}" rx="6" fill="${PALETTE[i % PALETTE.length]}" opacity="${1 - i * 0.04}"/>`;
    s += w >= 96
      ? `<text x="${cx}" y="${y + bh / 2 + 5}" font-size="14" font-weight="700" fill="#fff" text-anchor="middle">${money(d, p.value)}</text>`
      : `<text x="${cx + w / 2 + 8}" y="${y + bh / 2 + 5}" font-size="14" font-weight="700" fill="${INK}">${money(d, p.value)}</text>`;
    s += `<text x="32" y="${y + bh / 2 + 5}" font-size="14" fill="${INK}">${esc(clip(p.label, 24))}</text>`;
    if (p.secondary !== undefined) {
      s += `<text x="${W - 32}" y="${y + bh / 2 + 5}" font-size="13" fill="${MUTED}" text-anchor="end">${fmt(p.secondary)} deals</text>`;
    }
  });
  return s;
}

export function renderChartSvg(d: ChartData): string {
  const subtitle = `${d.meta.count} item${d.meta.count === 1 ? '' : 's'} | total ${money(d, d.meta.total)}`;
  let body: string;
  switch (d.type) {
    case 'line': body = line(d); break;
    case 'pie': body = pie(d); break;
    case 'funnel': body = funnel(d); break;
    default: {
      const longLabels = d.series.some(p => p.label.length > 14);
      body = d.series.length > 6 || longLabels ? horizontalBars(d) : verticalBars(d);
    }
  }
  return frame(d.title, subtitle, body);
}

/** Renders the chart to a PNG and returns it base64-encoded, or null if rendering is unavailable. */
export function renderChartPng(d: ChartData): string | null {
  if (d.series.length === 0 || d.type === 'table') return null;
  try {
    const svg = renderChartSvg(d);
    const png = new Resvg(svg, {
      fitTo: { mode: 'width', value: 1280 },
      font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' },
    }).render().asPng();
    return Buffer.from(png).toString('base64');
  } catch {
    return null;
  }
}
