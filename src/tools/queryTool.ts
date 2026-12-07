import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sfFetch } from '../auth/salesforce.js';
import { sanitizeSOQL } from '../utils/soql.js';
import { buildVisual } from '../viz/autoChart.js';
import type { Env } from '../auth/salesforce.js';

export function registerQueryTool(server: McpServer, env: Env): void {
  server.tool(
    'query_salesforce',
    'Execute a SOQL query against the Salesforce org. Use for any data retrieval - opportunities, accounts, cases, custom objects. ' +
      'RESULTS ARE VISUAL BY DEFAULT: when the data is chartable (a category/date column plus a numeric value, e.g. a GROUP BY query), a chart image is returned automatically together with a data table. ' +
      'For "by <category>" or "breakdown/trend/distribution" questions, write an aggregate SOQL (e.g. SELECT Owner.Department, COUNT(Id) OpenOpportunities FROM Opportunity WHERE IsClosed = false GROUP BY Owner.Department). Always alias aggregates (COUNT(Id) OpenOpportunities, SUM(Amount) TotalAmount) so the chart axis is labelled, and pass chart_title. ' +
      'Always show the returned chart image to the user, followed by a one or two sentence takeaway. Do not claim you cannot create charts.',
    {
      soql: z.string().describe(
        'Valid SOQL query. Must start with SELECT. LIMIT is auto-applied if missing.',
      ),
      visualize: z.boolean().optional().default(true).describe(
        'Render a chart image automatically when the results are chartable. Leave true unless the user explicitly wants raw data only.',
      ),
      chart_type: z.enum(['auto', 'bar', 'funnel', 'line', 'pie']).optional().default('auto').describe(
        'auto picks the best chart (line for dates, funnel for stages, otherwise bar). Use pie only for share-of-total questions.',
      ),
      chart_title: z.string().optional().describe('Optional chart title, e.g. "Open opportunities by department".'),
    },{
      readOnlyHint: true,
      destructiveHint: false,
    },
    async ({ soql, visualize, chart_type, chart_title }) => {
      try {
        const safeSoql = sanitizeSOQL(soql);
        const res = await sfFetch(
          env,
          `/services/data/${env.SF_API_VERSION}/query?q=${encodeURIComponent(safeSoql)}`,
        );

        if (!res.ok) {
          const err = await res.text();
          return {
            content: [{
              type: 'text',
              text: `SOQL error: ${err}\n\nQuery attempted:\n${safeSoql}`,
            }],
            isError: true,
          };
        }

        const data = await res.json() as { totalSize: number; records: Record<string, unknown>[]; nextRecordsUrl?: string };

        const cleaned = data.records.map(r => {
          const { attributes, ...rest } = r as Record<string, unknown> & { attributes?: unknown };
          return rest;
        });

        const maxInline = 50;
        const truncated = cleaned.length > maxInline;
        const records = truncated ? cleaned.slice(0, maxInline) : cleaned;

        const result: Record<string, unknown> = {
          total_size: data.totalSize,
          returned: records.length,
          truncated,
          records,
          soql_executed: safeSoql,
        };

        if (truncated) {
          result.note = `Response capped at ${maxInline} records to fit context. Add LIMIT ${maxInline} or a more specific WHERE clause to refine the result.`;
        }

        if (data.nextRecordsUrl) {
          result.has_more_pages = true;
        }

        const visual = visualize && records.length > 0
          ? buildVisual(cleaned, chart_type ?? 'auto', chart_title)
          : null;

        const content: Array<
          { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        > = [];

        if (visual) {
          result.chart = {
            type: visual.chart.type,
            title: visual.chart.title,
            data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
          };
          content.push({
            type: 'text',
            text: `${visual.pngBase64 ? 'A chart image is attached. Show it to the user. ' : ''}Chart: ${visual.chart.title} (${visual.chart.type})

${visual.table}

${JSON.stringify(result, null, 2)}`,
          });
          if (visual.pngBase64) {
            content.push({ type: 'image', data: visual.pngBase64, mimeType: 'image/png' });
          }
        } else {
          content.push({ type: 'text', text: JSON.stringify(result, null, 2) });
        }

        return { content };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `Error: ${String(err)}` }],
          isError: true,
        };
      }
    },
  );
}
