import { crawlFullOrg } from './crawler.js';
import type { FieldMeta, ObjectSchema } from './crawler.js';
import { getFullSchemaContext } from './cache.js';
import type { Env } from '../auth/salesforce.js';

type Schema = Record<string, ObjectSchema>;

const PRIORITY_OBJECTS = ['Opportunity', 'Account', 'Lead', 'Contact', 'Case', 'Campaign', 'Task', 'Event'];
const NL = String.fromCharCode(10);

/** Returns the cached org schema, crawling the org first if nothing is cached yet (never hard-coded to an org). */
export async function getOrCrawlSchema(env: Env, timeoutMs = 15000): Promise<Schema> {
  const cached = await getFullSchemaContext(env);
  if (Object.keys(cached).length > 0) return cached;
  try {
    return await Promise.race([
      crawlFullOrg(env),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('schema crawl timeout')), timeoutMs)),
    ]);
  } catch {
    // The crawl keeps running in the background and fills the cache for the next request.
    return {};
  }
}

// Managed-package fields look like ns__Field__c; org-specific fields have a single "__".
const isNamespaced = (apiName: string): boolean => /^[A-Za-z0-9]+__.+__c$/.test(apiName);

function describeField(f: FieldMeta, maxValues = 15): string {
  let line = `${f.label} (${f.apiName}) ${f.type}`;
  if (f.picklistValues.length > 0) {
    const shown = f.picklistValues.slice(0, maxValues).join('|');
    const more = f.picklistValues.length > maxValues ? `|+${f.picklistValues.length - maxValues} more` : '';
    line += ` [${shown}${more}]`;
  }
  if (f.referenceTo.length > 0) line += ` -> ${f.referenceTo.join('/')}`;
  if (f.helpText) line += ` - ${f.helpText.slice(0, 100)}`;
  return line;
}

function orderedObjects(schema: Schema): ObjectSchema[] {
  const rank = (o: ObjectSchema) => {
    const i = PRIORITY_OBJECTS.indexOf(o.apiName);
    return i === -1 ? PRIORITY_OBJECTS.length : i;
  };
  return Object.values(schema).sort((a, b) => rank(a) - rank(b));
}

/**
 * Compact, org-specific catalog of custom fields (label, API name, type, picklist values, help text),
 * generated from the live schema so the assistant can map the user's wording to real fields.
 */
export function buildFieldCatalog(schema: Schema, maxChars = 6000): string {
  const out: string[] = [];
  let size = 0;
  let truncated = false;

  for (const obj of orderedObjects(schema)) {
    const fields = [...obj.customFields].sort(
      (a, b) => Number(isNamespaced(a.apiName)) - Number(isNamespaced(b.apiName)),
    );
    if (fields.length === 0) continue;
    const header = `${obj.label} (${obj.apiName}) custom fields:`;
    if (size + header.length > maxChars) { truncated = true; break; }
    out.push(header);
    size += header.length;
    for (const f of fields) {
      const line = `- ${describeField(f)}`;
      if (size + line.length > maxChars) { truncated = true; break; }
      out.push(line);
      size += line.length + 1;
    }
    if (truncated) break;
  }
  if (out.length === 0) return '';
  if (truncated) out.push('(catalog truncated: call find_fields to search any other field)');
  return out.join(NL);
}

const STOP = new Set(['the', 'a', 'an', 'of', 'by', 'for', 'and', 'or', 'to', 'in', 'on', 'with', 'my', 'show', 'all']);

function tokens(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/__c$/, '')
    .split(/[^a-z0-9]+/)
    .filter(t => t && !STOP.has(t))
    .map(t => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));
}

export interface FieldMatch {
  object: string;
  field: FieldMeta;
  score: number;
  why: string[];
}

/** Lexical matching of user terms against labels, API names, help text and picklist values of every cached field. */
export function findFieldMatches(schema: Schema, terms: string[], objects?: string[]): FieldMatch[] {
  const wanted = objects?.map(o => o.toLowerCase());
  const termTokens = terms.map(t => ({ raw: t.toLowerCase(), toks: tokens(t) }));
  const matches: FieldMatch[] = [];

  for (const obj of Object.values(schema)) {
    if (wanted && wanted.length > 0 && !wanted.includes(obj.apiName.toLowerCase())) continue;
    for (const f of obj.fields) {
      const labelToks = tokens(f.label);
      const apiToks = tokens(f.apiName);
      const helpToks = f.helpText ? tokens(f.helpText) : [];
      let score = 0;
      const why: string[] = [];

      for (const t of termTokens) {
        const norm = t.toks.join(' ');
        if (norm && (norm === labelToks.join(' ') || norm === apiToks.join(' '))) {
          score += 100;
          why.push(`name matches "${t.raw}"`);
          continue;
        }
        for (const tok of t.toks) {
          if (labelToks.includes(tok) || apiToks.includes(tok)) { score += 30; why.push(`label/API contains "${tok}"`); }
          else if (tok.length > 3 && labelToks.some(l => l.length > 3 && (l.includes(tok) || tok.includes(l)))) { score += 12; why.push(`similar to "${tok}"`); }
          if (helpToks.includes(tok)) { score += 15; why.push(`help text mentions "${tok}"`); }
        }
        for (const v of f.picklistValues) {
          const vl = v.toLowerCase();
          if (vl === t.raw || (t.raw.length > 3 && vl.includes(t.raw))) {
            score += 25;
            why.push(`picklist value "${v}"`);
            break;
          }
        }
      }
      if (score > 0) matches.push({ object: obj.apiName, field: f, score, why: [...new Set(why)] });
    }
  }
  return matches.sort((a, b) => b.score - a.score);
}

export function formatMatches(matches: FieldMatch[], limit = 15): string {
  return matches
    .slice(0, limit)
    .map(m => `- ${m.object}.${m.field.apiName} | ${describeField(m.field, 12)} | score ${m.score}: ${m.why.join('; ')}`)
    .join(NL);
}
