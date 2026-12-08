import { randomBytes } from 'node:crypto';

/** Short-lived in-memory store so a chart PNG can be served from a public URL (many chat clients ignore MCP image attachments). */
const store = new Map<string, { png: Buffer; exp: number }>();
const TTL_MS = 60 * 60 * 1000;
const MAX_CHARTS = 200;

function sweep(): void {
  const now = Date.now();
  for (const [id, v] of store) if (v.exp < now) store.delete(id);
  while (store.size >= MAX_CHARTS) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** Stores a base64 PNG and returns an unguessable id. */
export function putChart(pngBase64: string): string {
  sweep();
  const id = randomBytes(16).toString('hex');
  store.set(id, { png: Buffer.from(pngBase64, 'base64'), exp: Date.now() + TTL_MS });
  return id;
}

export function getChart(id: string): Buffer | null {
  const v = store.get(id);
  if (!v) return null;
  if (v.exp < Date.now()) {
    store.delete(id);
    return null;
  }
  return v.png;
}
