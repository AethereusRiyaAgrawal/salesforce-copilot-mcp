import type { Env } from '../auth/salesforce.js';
import type { VisualResult } from './autoChart.js';
import { putChart } from './chartStore.js';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * Turns a rendered visual into MCP content: a text block (hosted chart page + image links and
 * display instructions) and the inline PNG attachment for clients that do render images.
 */
export function presentVisual(visual: VisualResult, env: Env, extraText: string): ContentBlock[] {
  const base = env.EXTERNAL_BASE_URL?.trim().replace(/\/$/, '');
  let instruction = '';

  if (base) {
    const id = putChart(visual.chart, visual.pngBase64);
    const page = `${base}/charts/${id}`;
    const png = `${base}/charts/${id}.png`;
    instruction =
      'CHART READY. Your reply MUST start with this clickable link on its own line, exactly as written, then the data table, then a 1-3 sentence takeaway with the key numbers. ' +
      'Do not draw ASCII/text charts, do not say you cannot chart, and do not replace the link with only a table.\n\n' +
      `[View chart: ${visual.chart.title}](${page})\n\n` +
      `(Image version for clients that display images: ![${visual.chart.title}](${png}))\n\n`;
  } else if (visual.pngBase64) {
    instruction = 'A chart image is attached; show it to the user. Never draw ASCII or text-block charts.\n\n';
  }

  const blocks: ContentBlock[] = [{
    type: 'text',
    text: `${instruction}Chart: ${visual.chart.title} (${visual.chart.type})\n\n${visual.table}\n\n${extraText}`,
  }];
  if (visual.pngBase64) blocks.push({ type: 'image', data: visual.pngBase64, mimeType: 'image/png' });
  return blocks;
}
