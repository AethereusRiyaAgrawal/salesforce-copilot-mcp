import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sfFetch } from '../auth/salesforce.js';
import { sanitizeSOQL } from '../utils/soql.js';
import { buildVisual, flattenRecord } from '../viz/autoChart.js';
import { presentVisual, type ContentBlock } from '../viz/present.js';
import { CHART_TOOL_META } from '../viz/chartApp.js';
import type { Env } from '../auth/salesforce.js';

export function registerQueryTool(server: McpServer, env: Env): void {
  const tool = server.tool(
    'query_salesforce',
    'Run a SOQL query on the Salesforce org (any object). Charts are automatic: for breakdowns, rankings, trends, totals or "<records> by <category>", write an aggregate SOQL with aliased aggregates, e.g. SELECT <CategoryField>, SUM(<NumericField>) Total FROM <Object> WHERE <filters> GROUP BY <CategoryField> ORDER BY SUM(<NumericField>) DESC, and pass chart_title. ' +
      'The chart appears in the chat as a widget above your reply, so reply with a short takeaway citing key numbers and name the field you summed; no ASCII charts, never say you cannot chart. ' +
      'If the wording of the user (department, region, segment...) is not clearly a standard field, call find_fields first; never invent fields. Match names with LIKE %term% (or ParentId hierarchy) because users give partial names. Run a fresh query for every new question (never reuse earlier results); alias date buckets, e.g. CALENDAR_MONTH(CloseDate) CloseMonth.',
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
        let presented: ReturnType<typeof presentVisual> | null = null;
        if (visual) {
          result.chart = {
            type: visual.chart.type,
            title: visual.chart.title,
            data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
          };
          // The table already carries the charted data; leaving raw records out keeps results small for multi-turn chats.
          const { records: _omit, ...slim } = result;
          presented = presentVisual(visual, env, JSON.stringify(slim, null, 2));
          content = presented.content;
        } else {
          content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
        }

        const out = presented ? { content, structuredContent: presented.structuredContent, _meta: presented._meta } : { content };
        console.log(`[query_salesforce] rows=${records.length} chart=${visual ? visual.chart.type : 'none'} bytes=${JSON.stringify(out).length}`);
        if (!visual) console.log(`[query_salesforce] no chart: visualize=${visualize} cols=${Object.keys(flattenRecord(cleaned[0] ?? {})).join(',')} sample=${JSON.stringify(cleaned[0] ?? {}).slice(0, 300)} soql=${safeSoql.slice(0, 400)}`);
        return out;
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
