import type { Env } from '../auth/salesforce.js';
import type { VisualResult } from './autoChart.js';
import { putChart } from './chartStore.js';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * Turns a rendered visual into MCP content: a text block (with a hosted-image markdown
 * link plus explicit display instructions) and the inline PNG attachment.
 */
export function presentVisual(visual: VisualResult, env: Env, extraText: string): ContentBlock[] {
  const base = env.EXTERNAL_BASE_URL?.trim().replace(/\/$/, '');
  const url = visual.pngBase64 && base ? `${base}/charts/${putChart(visual.pngBase64)}.png` : null;

  const instruction = url
    ? `DISPLAY THE CHART: begin your reply with this exact markdown image line, then a 1-2 sentence takeaway and (if useful) the table. Never draw ASCII or text-block charts.\n\n![${visual.chart.title}](${url})\n\n`
    : visual.pngBase64
      ? 'A chart image is attached; show it to the user. Never draw ASCII or text-block charts.\n\n'
      : '';

  const blocks: ContentBlock[] = [{
    type: 'text',
    text: `${instruction}Chart: ${visual.chart.title} (${visual.chart.type})\n\n${visual.table}\n\n${extraText}`,
  }];
  if (visual.pngBase64) blocks.push({ type: 'image', data: visual.pngBase64, mimeType: 'image/png' });
  return blocks;
}
