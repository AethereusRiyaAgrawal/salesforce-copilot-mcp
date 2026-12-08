import type { Env } from '../auth/salesforce.js';
import type { VisualResult } from './autoChart.js';
import { putChart } from './chartStore.js';
import { renderChartSvg } from './renderChart.js';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface PresentedVisual {
  /** Model-visible: a short guidance note, the chart data table and the query summary. Kept small on purpose. */
  content: ContentBlock[];
  /** Chart data for the inline widget (hosts read either this or _meta). */
  structuredContent: Record<string, unknown>;
  /** Widget-only data (hosts pass this to the widget, not the model). */
  _meta: Record<string, unknown>;
}

/**
 * Turns a rendered visual into an MCP tool result for the inline chart widget (MCP Apps).
 * Large payloads are avoided: Microsoft Copilot drops oversized tool results on later turns,
 * so the PNG is NOT attached by default (CHART_ATTACH_IMAGE=true re-enables it for clients that show attachments).
 * A hosted chart link is included as an on-demand fallback: the model shares it only if the user cannot see the widget.
 */
export function presentVisual(visual: VisualResult, env: Env, extraText: string): PresentedVisual {
  const base = env.EXTERNAL_BASE_URL?.trim().replace(/\/$/, '');
  const chartUrl = base ? `${base}/charts/${putChart(visual.chart, null)}` : undefined;

  // Hosts differ in what the model sees (some pass content, some pass structuredContent), so the guidance is in both.
  const guidance =
    'A chart widget for this result is normally shown automatically in the chat, above your reply. ' +
    'Reply with a 1-3 sentence takeaway citing the key numbers and name the measure you used (the field that was summed). ' +
    'Do NOT draw ASCII/text charts and do not claim a chart is visible unless the user confirms it. ' +
    (chartUrl
      ? `If the user says they cannot see the chart, share this link so they can open it: ${chartUrl}`
      : 'If the user says they cannot see the chart, give them the table instead.');

  const content: ContentBlock[] = [{
    type: 'text',
    text: `${guidance}

Chart: ${visual.chart.title} (${visual.chart.type})

${visual.table}

${extraText}`,
  }];
  if (process.env.CHART_ATTACH_IMAGE === 'true' && visual.pngBase64) {
    content.push({ type: 'image', data: visual.pngBase64, mimeType: 'image/png' });
  }

  const svg = renderChartSvg(visual.chart);
  return {
    content,
    structuredContent: {
      note: guidance,
      chart: {
        type: visual.chart.type,
        title: visual.chart.title,
        unit: visual.chart.unit ?? '',
        data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
      },
      chart_url: chartUrl,
      svg,
    },
    _meta: { svg },
  };
}
