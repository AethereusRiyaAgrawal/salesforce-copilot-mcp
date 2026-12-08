import type { Env } from '../auth/salesforce.js';
import type { VisualResult } from './autoChart.js';
import { putChart } from './chartStore.js';
import { renderChartSvg } from './renderChart.js';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface PresentedVisual {
  content: ContentBlock[];
  /** Consumed by the inline chart widget (MCP Apps); not intended for the model context. */
  structuredContent: Record<string, unknown>;
}

/**
 * Turns a rendered visual into an MCP tool result:
 *  - structuredContent: chart data + SVG for the inline widget (the chat host renders it above the reply),
 *  - content: table + guidance for the model, plus the PNG for clients that render image attachments.
 * Hosted chart links are an opt-in fallback (CHART_FALLBACK_LINKS=true) for clients without widget support.
 */
export function presentVisual(visual: VisualResult, env: Env, extraText: string): PresentedVisual {
  let instruction =
    'A chart widget for this result is displayed automatically in the chat, above your reply. ' +
    'Do NOT draw ASCII/text charts, do NOT embed or mention chart links, and do not say you cannot chart. ' +
    'Reply with a 1-3 sentence takeaway that cites the key numbers; show the table only if it adds detail.\n\n';

  const base = env.EXTERNAL_BASE_URL?.trim().replace(/\/$/, '');
  if (process.env.CHART_FALLBACK_LINKS === 'true' && base) {
    const id = putChart(visual.chart, visual.pngBase64);
    instruction += `Fallback for clients that cannot show the widget: [View chart: ${visual.chart.title}](${base}/charts/${id})\n\n`;
  }

  const content: ContentBlock[] = [{
    type: 'text',
    text: `${instruction}Chart: ${visual.chart.title} (${visual.chart.type})\n\n${visual.table}\n\n${extraText}`,
  }];
  if (visual.pngBase64) content.push({ type: 'image', data: visual.pngBase64, mimeType: 'image/png' });

  return {
    content,
    structuredContent: {
      chart: {
        type: visual.chart.type,
        title: visual.chart.title,
        unit: visual.chart.unit ?? '',
        data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
      },
      svg: renderChartSvg(visual.chart),
    },
  };
}
