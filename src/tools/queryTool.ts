import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sfFetch } from '../auth/salesforce.js';
import { sanitizeSOQL } from '../utils/soql.js';
import { buildVisual } from '../viz/autoChart.js';
import { presentVisual, type ContentBlock } from '../viz/present.js';
import type { Env } from '../auth/salesforce.js';

export function registerQueryTool(server: McpServer, env: Env): void {
  server.tool(
    'query_salesforce',
    'Execute a SOQL query against the Salesforce org. Use for any data retrieval - opportunities, accounts, cases, custom objects. ' +
      'CHARTS ARE AUTOMATIC: you never need to be asked for a chart. Whenever the user asks for a breakdown, comparison, ranking, trend, distribution, "by <something>", totals or "show me <records> by <category>", write an AGGREGATE SOQL (GROUP BY) so a chart is produced automatically, and always alias aggregates (COUNT(Id) OpenOpportunities, SUM(Amount) TotalAmount) and pass chart_title. ' +
      'ORG TERMINOLOGY: "department" means the custom picklist Department__c on Opportunity and Account (Beauty, Food & Beverage, Chemical, Paint & Coatings, Pharma & Nutraceutical, Lawn & Garden, Petroleum & Oil, Contract Filling, Automotive, Pet Care, Battery & Electronics). It is NOT Owner.Department or the current user department. ' +
      'Examples: open pipeline by department -> SELECT Department__c, SUM(Amount) TotalAmount FROM Opportunity WHERE IsClosed = false AND Department__c != null GROUP BY Department__c ORDER BY SUM(Amount) DESC. ' +
      'Customers by department and spend -> SELECT Department__c, SUM(Est_Annual_Packaging_Spend__c) TotalSpend FROM Account WHERE Department__c != null GROUP BY Department__c ORDER BY SUM(Est_Annual_Packaging_Spend__c) DESC. ' +
      'Other useful opportunity fields: Packaging_Material__c, Product_Format__c, Novvia_Brand__c, Compliance_Requirement__c, Sustainability_Preference__c, Annual_Volume_Units__c. ' +
      'WHEN THE RESULT CONTAINS A CHART: start your reply with the markdown image exactly as returned, then give a short takeaway (1-3 sentences) with the key numbers. Do NOT draw ASCII/text/code-block charts and do NOT replace the chart with a table. Do not claim you cannot create charts.',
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
        if (visual) {
          result.chart = {
            type: visual.chart.type,
            title: visual.chart.title,
            data: visual.chart.series.map(p => ({ label: p.label, value: p.value })),
          };
          content = presentVisual(visual, env, JSON.stringify(result, null, 2));
        } else {
          content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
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
