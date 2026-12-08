import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getOrCrawlSchema, buildFieldCatalog, findFieldMatches, formatMatches } from '../schema/catalog.js';
import type { Env } from '../auth/salesforce.js';

export function registerFindFieldsTool(server: McpServer, env: Env): void {
  server.tool(
    'find_fields',
    'Resolve the user\'s wording to real Salesforce fields in THIS org. Call it BEFORE writing SOQL whenever the user mentions a concept, grouping or filter that is not obviously a standard field (e.g. "department", "division", "region", "product line", "segment"). ' +
      'It searches field labels, API names, help text and picklist values across the org schema and returns ranked candidates with their picklist values. ' +
      'If nothing matches lexically it returns the org\'s custom-field catalog so you can pick the closest meaning yourself. ' +
      'Never invent a field name. State which field you mapped the user\'s term to; if no field plausibly fits, tell the user and list the closest candidates instead of guessing.',
    {
      terms: z.array(z.string()).min(1).describe('The user\'s words to resolve, e.g. ["department"] or ["vertical", "industry segment"].'),
      objects: z.array(z.string()).optional().describe('Limit to these objects (API names), e.g. ["Opportunity"]. Omit to search all.'),
    },
    { readOnlyHint: true, destructiveHint: false },
    async ({ terms, objects }) => {
      const schema = await getOrCrawlSchema(env);
      if (Object.keys(schema).length === 0) {
        return {
          content: [{ type: 'text', text: 'The org schema is still loading. Retry find_fields in a few seconds, or call describe_object for a specific object.' }],
        };
      }

      const matches = findFieldMatches(schema, terms, objects);
      if (matches.length > 0) {
        return {
          content: [{
            type: 'text',
            text: `Candidate fields for ${JSON.stringify(terms)} (best first). Pick the one whose meaning fits, and tell the user which field you used:\n${formatMatches(matches)}`,
          }],
        };
      }

      const catalog = buildFieldCatalog(schema, 8000);
      return {
        content: [{
          type: 'text',
          text: `No field label, API name, help text or picklist value matched ${JSON.stringify(terms)} directly. ` +
            'Judge by meaning from the custom-field catalog below. If none fits, say so to the user and offer the closest options.\n\n' +
            (catalog || '(no custom fields found; the standard fields on the object may be what the user means)'),
        }],
      };
    },
  );
}
