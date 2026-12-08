import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sfFetch } from '../auth/salesforce.js';
import { sanitizeSOQL } from '../utils/soql.js';
import { buildVisual } from '../viz/autoChart.js';
import { presentVisual, type ContentBlock } from '../viz/present.js';
import { CHART_TOOL_META } from '../viz/chartApp.js';
import type { Env } from '../auth/salesforce.js';

export function registerQueryTool(server: McpServer, env: Env): void {
  const tool = server.tool(
    'query_salesforce',
    'Execute a SOQL query against the Salesforce org. Use for any data retrieval - opportunities, accounts, cases, custom objects. ' +
      'CHARTS ARE AUTOMATIC: you never need to be asked for a chart. Whenever the user asks for a breakdown, comparison, ranking, trend, distribution, totals or "<records> by <category>", write an AGGREGATE SOQL (GROUP BY) so a chart is produced, alias aggregates (COUNT(Id) RecordCount, SUM(Amount) TotalAmount) and pass chart_title. ' +
      'Pattern: SELECT <CategoryField>, SUM(<NumericField>) Total FROM <Object> WHERE <filters> GROUP BY <CategoryField> ORDER BY SUM(<NumericField>) DESC. ' +
      'Never guess field names: if the wording of the user (e.g. "department", "region", "segment") is not clearly a standard field, call find_fields first and use the field it resolves to; never substitute record-owner attributes for the thing the user asked about. ' +
      'Match record names with LIKE (or follow ParentId hierarchies) because users give partial names. ' +
      'WHEN THE RESULT CONTAINS A CHART: it is shown automatically in the chat as a widget above your reply, so just give a short takeaway with the key numbers and do not mention links. Do NOT draw ASCII/text charts and do NOT replace the chart with only a table. Do not claim you cannot create charts.',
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

        let content: ContentBlock[];
        let structuredContent: Record<string, unknown> | undefined;
        if (visual) {
          result.chart = {
            type: visual.chart.type,
            title: visual.chart.title,
            data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
          };
          const presented = presentVisual(visual, env, JSON.stringify(result, null, 2));
          content = presented.content;
          structuredContent = presented.structuredContent;
        } else {
          content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
        }

        return structuredContent ? { content, structuredContent } : { content };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `Error: ${String(err)}` }],
          isError: true,
        };
      }
    },
  );
  tool._meta = CHART_TOOL_META;
}
