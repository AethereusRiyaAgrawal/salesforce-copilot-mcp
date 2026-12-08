import type { ChartData, ChartType } from './types.js';
import { renderChartPng, fmt } from './renderChart.js';

export type Row = Record<string, unknown>;

const MAX_POINTS = 15;

/** Flattens Salesforce records: drops `attributes`, lifts nested relationship fields (Owner.Department -> Department). */
export function flattenRecord(r: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === 'attributes') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(flattenRecord(v as Row))) {
        out[k2 in out ? `${k}.${k2}` : k2] = v2;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isIdLike = (k: string) => /(^|\.)Id$/.test(k) || /Id$/.test(k);
const looksTemporal = (k: string, v: unknown) =>
  /(date|month|year|quarter|week|day)/i.test(k) || (typeof v === 'string' && /^\d{4}-\d{2}(-\d{2})?/.test(v));

function pretty(k: string): string {
  if (/^expr\d+$/.test(k)) return 'Value';
  return k.replace(/__c$/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
}

const PERIOD_KEY = /(^|[._])(calendar_?)?(year|month|quarter|week|day_?in_?month|fiscal_?(year|quarter))/i;

/**
 * SOQL date functions (CALENDAR_MONTH, CALENDAR_YEAR ...) return plain numbers. Turn them into a text label column
 * (e.g. "2026-12", "2026 Q4") so they become the chart axis instead of being mistaken for the measure.
 */
function addPeriodLabel(rows: Row[]): { rows: Row[]; periodKeys: string[] } {
  const keys = Object.keys(rows[0] ?? {});
  const find = (re: RegExp) => keys.find(k => re.test(k) && rows.every(r => isNum(r[k])));
  const y = find(/year/i), m = find(/month/i), q = find(/quarter/i);
  const periodKeys = [y, m, q].filter((k): k is string => !!k);
  if (periodKeys.length === 0 || !keys.some(k => PERIOD_KEY.test(k))) return { rows, periodKeys: [] };
  const label = (r: Row): string => {
    const yy = y ? String(r[y]) : '';
    if (m) return `${yy ? yy + '-' : ''}${String(r[m]).padStart(2, '0')}`;
    if (q) return `${yy ? yy + ' ' : ''}Q${r[q]}`;
    return yy;
  };
  const name = m ? 'Month' : q ? 'Quarter' : 'Year';
  if (periodKeys.length === 1 && !m && !q) return { rows, periodKeys: [] }; // a lone year stays numeric
  return { rows: rows.map(r => ({ [name]: label(r), ...r })), periodKeys };
}

function pickValueKey(keys: string[], rows: Row[]): string | undefined {
  const numeric = keys.filter(k => !isIdLike(k) && rows.some(r => isNum(r[k])));
  if (numeric.length === 0) return undefined;
  const pref = numeric.find(k => /^(expr\d+|count|cnt|total|sum|amount|revenue|value)/i.test(k));
  return pref ?? numeric[0];
}

/**
 * Builds chart data from query rows, choosing the label field, value field and
 * chart type automatically. Returns null when the data isn't chartable.
 */
export function autoChart(
  records: Row[],
  requested: ChartType | 'auto' = 'auto',
  titleHint?: string,
): ChartData | null {
  const flat = records.map(flattenRecord);
  if (flat.length === 0) return null;
  const { rows, periodKeys } = addPeriodLabel(flat);

  const keys = Object.keys(rows[0]);
  const valueKey = pickValueKey(keys.filter(k => !periodKeys.includes(k)), rows);
  if (!valueKey) return null;

  const labelKeys = keys.filter(k => k !== valueKey && !periodKeys.includes(k) && !isIdLike(k) && !rows.every(r => isNum(r[k])));
  const labelKey = labelKeys.find(k => /name|stage|department|type|status|source|region|industry|month|date|quarter|year/i.test(k))
    ?? labelKeys[0];
  if (!labelKey) return null;

  let series = rows.map(r => ({
    label: r[labelKey] === null || r[labelKey] === undefined || r[labelKey] === '' ? '(none)' : String(r[labelKey]),
    value: isNum(r[valueKey]) ? (r[valueKey] as number) : 0,
    raw: r,
  }));
  if (series.length < 2 && requested === 'auto') return null;

  const temporal = looksTemporal(labelKey, rows[0][labelKey]);
  let type: ChartType;
  if (requested !== 'auto') type = requested;
  else if (temporal) type = 'line';
  else if (/stage/i.test(labelKey)) type = 'funnel';
  else type = 'bar';

  if (temporal) {
    series.sort((a, b) => a.label.localeCompare(b.label));
  } else {
    series.sort((a, b) => b.value - a.value);
  }
  if (series.length > MAX_POINTS) {
    if (temporal) {
      series = series.slice(-MAX_POINTS);
    } else {
      const rest = series.slice(MAX_POINTS - 1).reduce((s, p) => s + p.value, 0);
      series = [...series.slice(0, MAX_POINTS - 1), { label: 'Other', value: rest, raw: {} }];
    }
  }

  const values = series.map(p => p.value);
  const unit = /(amount|revenue|spend|pipeline|price|cost|sales|acv|arr)/i.test(valueKey) ? '$' : undefined;
  return {
    type,
    unit,
    title: titleHint ?? `${pretty(valueKey)} by ${pretty(labelKey)}`,
    labelField: labelKey,
    valueField: valueKey,
    series,
    meta: {
      total: values.reduce((a, b) => a + b, 0),
      max: Math.max(...values),
      min: Math.min(...values),
      count: series.length,
    },
  };
}

/** Markdown table of the charted series, so a text-only client still shows the data. */
export function chartTable(d: ChartData): string {
  const head = `| ${pretty(d.labelField)} | ${pretty(d.valueField)} |\n|---|---:|`;
  const body = d.series.map(p => `| ${p.label} | ${d.unit ?? ''}${fmt(p.value)} |`).join('\n');
  return `${head}\n${body}`;
}

export interface VisualResult {
  chart: ChartData;
  pngBase64: string | null;
  table: string;
}

export function buildVisual(
  records: Row[],
  requested: ChartType | 'auto' = 'auto',
  titleHint?: string,
): VisualResult | null {
  const chart = autoChart(records, requested, titleHint);
  if (!chart) return null;
  return { chart, pngBase64: renderChartPng(chart), table: chartTable(chart) };
}
