import type { ChartData } from './types.js';
import { renderChartSvg, fmt } from './renderChart.js';

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Self-contained HTML page for a chart: responsive SVG, data table and PNG download. */
export function renderChartPage(d: ChartData, pngUrl: string | null): string {
  const unit = d.unit ?? '';
  const rows = d.series
    .map(p => `<tr><td>${esc(p.label)}</td><td class="n">${esc(unit + fmt(p.value))}</td></tr>`)
    .join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(d.title)}</title>
<style>
  body{margin:0;background:#F3F4F6;font-family:'Segoe UI',system-ui,Arial,sans-serif;color:#1F2937}
  main{max-width:1000px;margin:24px auto;padding:0 16px}
  .card{background:#fff;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.12);padding:12px;margin-bottom:16px}
  .card svg{width:100%;height:auto;display:block}
  table{border-collapse:collapse;width:100%}
  th,td{padding:8px 12px;border-bottom:1px solid #E5E7EB;text-align:left}
  th{color:#6B7280;font-size:13px;font-weight:600}
  td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
  a.btn{display:inline-block;margin-top:4px;padding:8px 14px;border-radius:8px;background:#2F6FDE;color:#fff;text-decoration:none;font-size:14px}
</style></head>
<body><main>
<div class="card">${renderChartSvg(d)}</div>
<div class="card"><table><thead><tr><th>${esc(d.labelField.replace(/__c$/, '').replace(/_/g, ' '))}</th><th class="n">${esc(d.valueField.replace(/__c$/, '').replace(/_/g, ' '))}</th></tr></thead><tbody>${rows}</tbody></table></div>
${pngUrl ? `<a class="btn" href="${esc(pngUrl)}" download>Download PNG</a>` : ''}
</main></body></html>`;
}
