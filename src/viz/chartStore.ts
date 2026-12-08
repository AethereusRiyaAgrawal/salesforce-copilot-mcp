import { randomBytes } from 'node:crypto';
import type { ChartData } from './types.js';

/**
 * Short-lived in-memory store so a chart can be served from a public URL
 * (many chat clients ignore MCP image attachments, so we also host a PNG and an HTML page).
 */
interface Entry { png: Buffer | null; chart: ChartData; exp: number }

const store = new Map<string, Entry>();
const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CHARTS = 300;

function sweep(): void {
  const now = Date.now();
  for (const [id, v] of store) if (v.exp < now) store.delete(id);
  while (store.size >= MAX_CHARTS) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** Stores a chart (and its PNG, when rendered) and returns an unguessable id. */
export function putChart(chart: ChartData, pngBase64: string | null): string {
  sweep();
  const id = randomBytes(16).toString('hex');
  store.set(id, { png: pngBase64 ? Buffer.from(pngBase64, 'base64') : null, chart, exp: Date.now() + TTL_MS });
  return id;
}

export function getChartEntry(id: string): Entry | null {
  const v = store.get(id);
  if (!v) return null;
  if (v.exp < Date.now()) {
    store.delete(id);
    return null;
  }
  return v;
}

export function getChart(id: string): Buffer | null {
  return getChartEntry(id)?.png ?? null;
}
