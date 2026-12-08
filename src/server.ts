import { getChartEntry } from './viz/chartStore.js';
import { renderChartPage } from './viz/chartPage.js';
import { getOrCrawlSchema, buildFieldCatalog } from './schema/catalog.js';
import express, { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAllTools } from './tools/index.js';
import {
  buildOAuthUrl,
  exchangeCodeForTokens,
  generatePKCE,
  kv,
  InMemoryKV,
} from './auth/salesforce.js';
import type { Env } from './auth/salesforce.js';
import {
  createOrUpdateSession,
  getSession,
  deleteSession,
  createPendingAuth,
  getPendingAuth,
  deletePendingAuth,
  SessionBackedKV,
} from './auth/sessions.js';
import { log } from './utils/logger.js';
import crypto from 'node:crypto';

interface Principal {
  provider: 'salesforce-oauth' | 'anonymous';
  tenantId: string;
  userId: string;
  username?: string;
  displayName?: string;
}

function toPrincipalKey(principal: Principal): string {
  return `${principal.tenantId}:${principal.userId}`;
}

function buildEnv(): Env {
  const required = ['SF_LOGIN_URL', 'SF_API_VERSION', 'SF_CLIENT_ID'];
  for (const name of required) {
    if (!process.env[name]) {
      console.error(`Missing required env var: ${name}`);
      process.exit(1);
    }
  }

  return {
    SF_LOGIN_URL: process.env.SF_LOGIN_URL!,
    SF_API_VERSION: process.env.SF_API_VERSION!,
    SF_CLIENT_ID: process.env.SF_CLIENT_ID!,
    SF_CLIENT_SECRET: process.env.SF_CLIENT_SECRET,
    EXTERNAL_BASE_URL: process.env.EXTERNAL_BASE_URL,
    MCP_API_KEY: process.env.MCP_API_KEY,
    KV: kv,
  };
}

const env = buildEnv();

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
};

const MCP_PROTOCOL_VERSION = '2024-11-05';

class StatelessTransport {
  private outbox: unknown[] = [];
  private waiters: Array<(msgs: unknown[]) => void> = [];

  onmessage?: (message: unknown) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;

  async start(): Promise<void> {}

  async close(): Promise<void> {
    this.onclose?.();
  }

  async send(message: unknown): Promise<void> {
    this.outbox.push(message);
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(this.outbox.splice(0));
    }
  }

  private waitForAny(): Promise<unknown[]> {
    if (this.outbox.length > 0) {
      return Promise.resolve(this.outbox.splice(0));
    }
    return new Promise(resolve => this.waiters.push(resolve));
  }

  async inject(message: unknown, timeoutMs = 55000): Promise<unknown[]> {
    const hasId =
      typeof message === 'object' &&
      message !== null &&
      'id' in message &&
      (message as Record<string, unknown>).id != null;

    if (!hasId) {
      this.onmessage?.(message);
      return [];
    }

    const waitPromise = this.waitForAny();
    this.onmessage?.(message);

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`MCP request timed out after ${timeoutMs}ms`)), timeoutMs),
    );

    return Promise.race([waitPromise, timeoutPromise]);
  }
}

interface AuthedRequest extends Request {
  userEnv: Env;
  principal: Principal;
  principalKey: string;
}

const NL = String.fromCharCode(10);

const BASE_INSTRUCTIONS = [
  'You are connected to a live Salesforce org through this connector. Everything about the org (objects, fields, picklist values) must come from the schema, never from assumptions.',
  'FIELD RESOLUTION: when the user uses a word that is not clearly a standard field (for example "department", "division", "region", "segment", "product line"), call find_fields with their wording BEFORE writing SOQL. Map it to the real field it matches in meaning (label, API name, help text or picklist values), tell the user which field you used, and if nothing plausible exists say so and offer the closest candidates. Never invent field names and never silently substitute a different field (for example attributes of the record owner) for what the user asked about.',
  'RECORD NAMES: users give short or partial names. Match names with LIKE %term% (or follow the hierarchy through ParentId) rather than exact equality, and report any name that matched nothing instead of treating it as having no data.',
  'VISUALS ARE AUTOMATIC: for any breakdown, comparison, ranking, trend, distribution or "by <category>" question, call query_salesforce with an aggregate (GROUP BY) SOQL, or get_pipeline_summary for pipeline questions. The tool returns a chart that the chat shows automatically as a widget above your reply; add a short takeaway with the key numbers and say which field you summed (for example Amount versus a probability-weighted field), because similar measures give different totals. Share the chart link from the tool result only if the user says they cannot see the chart. Never wait to be asked for a chart, never draw ASCII/text charts, and never replace the chart with only a table.',
  'Use business labels when talking to the user and API names in SOQL.',
].join(NL);

/** Static rules plus a catalog of this org custom fields, generated from the live schema (nothing org-specific is hard-coded). */
async function buildInstructions(reqEnv: Env): Promise<string> {
  try {
    const catalog = buildFieldCatalog(await getOrCrawlSchema(reqEnv, 8000), 5000);
    return catalog ? `${BASE_INSTRUCTIONS}${NL}${NL}ORG FIELD CATALOG (label (API) type [picklist values]):${NL}${catalog}` : BASE_INSTRUCTIONS;
  } catch {
    return BASE_INSTRUCTIONS;
  }
}

async function processMcpRequest(body: unknown, reqEnv: Env): Promise<unknown> {
  const transport = new StatelessTransport();
  const server = new McpServer(
    { name: 'salesforce-mcp', version: '1.0.0' },
    { instructions: await buildInstructions(reqEnv) },
  );
  registerAllTools(server, reqEnv);
  await server.connect(transport);

  try {
    const method =
      typeof body === 'object' && body !== null && 'method' in body
        ? (body as Record<string, unknown>).method
        : undefined;

    if (method !== 'initialize') {
      await transport.inject({
        jsonrpc: '2.0',
        id: '__init__',
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'ec2-mcp-proxy', version: '1.0.0' },
        },
      });
      await transport.inject({ jsonrpc: '2.0', method: 'notifications/initialized' });
    }

    const responses = await transport.inject(body);
    if (responses.length === 0) return null;
    return responses.length === 1 ? responses[0] : responses;
  } finally {
    await server.close().catch(() => {});
  }
}

function getBase(req: Request): string {
  return env.EXTERNAL_BASE_URL?.trim() || `${req.protocol}://${req.get('host')}`;
}

function requirePrincipal(req: Request, res: Response): { principal: Principal; principalKey: string } | null {
  if (env.MCP_API_KEY) {
    const authHeader = req.header('authorization');
    const supplied = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    // Accept either the static API key or a valid OAuth session token minted by /token.
    const isOAuthSession = supplied !== undefined && !!getSession(`mcpclient:${supplied}`);
    if (supplied !== env.MCP_API_KEY && !isOAuthSession) {
      res.status(401).json({
        error: 'invalid_api_key',
        error_description: 'A valid MCP_API_KEY is required. Set Authorization: Bearer <key> on your request.',
      });
      return null;
    }
  }

  const authHeader = req.header('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
  if (bearerToken) {
    const mcpPrincipalKey = `mcpclient:${bearerToken}`;
    if (getSession(mcpPrincipalKey)) {
      return {
        principal: {
          provider: 'salesforce-oauth',
          tenantId: 'mcpclient',
          userId: bearerToken,
          username: 'salesforce-user',
          displayName: 'Salesforce User',
        },
        principalKey: mcpPrincipalKey,
      };
    }
  }

  const principal: Principal = {
    provider: 'anonymous',
    tenantId: 'default',
    userId: req.ip ?? 'unknown',
    username: 'anonymous',
    displayName: 'Anonymous',
  };

  return {
    principal,
    principalKey: toPrincipalKey(principal),
  };
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.options('*', (_req, res) => {
  res.set(CORS_HEADERS).status(204).end();
});

app.use((_req, res, next) => {
  res.set(CORS_HEADERS);
  next();
});

// Public, unguessable, short-lived charts: /charts/<id> (HTML page) and /charts/<id>.png (image).
app.get('/charts/:file', (req: Request, res: Response) => {
  const file = req.params.file;
  const isPng = /\.png$/i.test(file);
  const id = file.replace(/\.png$/i, '');
  const entry = /^[a-f0-9]{32}$/.test(id) ? getChartEntry(id) : null;
  if (!entry) {
    res.status(404).send('Chart expired or not found');
    return;
  }
  if (isPng) {
    if (!entry.png) {
      res.status(404).send('Image not available');
      return;
    }
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }).send(entry.png);
    return;
  }
  const pngUrl = entry.png ? `${getBase(req)}/charts/${id}.png` : null;
  res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).send(renderChartPage(entry.chart, pngUrl));
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', ts: Date.now(), version: '1.0.0' });
});
app.get('/.well-known/oauth-authorization-server', (req: Request, res: Response) => {
  const base = getBase(req);
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
  });
});
app.get('/authorize', async (req: Request, res: Response) => {
  const base = getBase(req);
  const { redirect_uri, state } = req.query as Record<string, string>;
  const sfRedirectUri = `${base}/oauth/callback`;

  // We run our OWN, independent PKCE exchange with Salesforce, fully decoupled
  // from whatever PKCE the calling MCP client (e.g. Claude's mcp-remote) uses
  // with us. Mixing the two caused "invalid code verifier" errors, since the
  // client and Salesforce never actually need to agree on the same pair.
  const pendingKey = crypto.randomBytes(24).toString('hex');
  const { verifier, challenge } = await generatePKCE();

  await env.KV.put(
    `oauth_pending_${pendingKey}`,
    JSON.stringify({ verifier, original_redirect_uri: redirect_uri, original_state: state }),
    { expirationTtl: 600 },
  );

  const sfUrl = new URL(`${env.SF_LOGIN_URL}/services/oauth2/authorize`);
  sfUrl.searchParams.set('response_type', 'code');
  sfUrl.searchParams.set('client_id', env.SF_CLIENT_ID);
  sfUrl.searchParams.set('redirect_uri', sfRedirectUri);
  sfUrl.searchParams.set('state', pendingKey);
  sfUrl.searchParams.set('code_challenge', challenge);
  sfUrl.searchParams.set('code_challenge_method', 'S256');
  sfUrl.searchParams.set('scope', 'api refresh_token offline_access');
  sfUrl.searchParams.set('prompt', 'login consent');
  res.redirect(302, sfUrl.toString());
});

app.get('/oauth/callback', async (req: Request, res: Response) => {
  const { code, state: pendingKey, error, error_description } = req.query as Record<string, string>;
  const base = getBase(req);

  if (error) {
    res.status(400).type('text').send(`OAuth error: ${error} - ${error_description ?? ''}`);
    return;
  }

  const pendingRaw = await env.KV.get(`oauth_pending_${pendingKey}`);
  if (!pendingRaw) {
    res.status(400).type('text').send('Invalid or expired authorization attempt. Please try connecting again.');
    return;
  }
  await env.KV.delete(`oauth_pending_${pendingKey}`);

  let verifier: string;
  let original_redirect_uri: string;
  let original_state: string;
  try {
    ({ verifier, original_redirect_uri, original_state } = JSON.parse(pendingRaw) as {
      verifier: string;
      original_redirect_uri: string;
      original_state: string;
    });
  } catch {
    res.status(400).type('text').send('Corrupted authorization state. Please try connecting again.');
    return;
  }

  try {
    const tempKV = new InMemoryKV();
    const tempEnv: Env = { ...env, KV: tempKV };
    const sfToken = await exchangeCodeForTokens(tempEnv, code, `${base}/oauth/callback`, verifier);

    // Mint a short-lived, single-use opaque auth code for the calling MCP
    // client to redeem at /token. This keeps the client's own PKCE entirely
    // separate from the PKCE we just used with Salesforce above.
    const authCode = crypto.randomBytes(24).toString('hex');
    await env.KV.put(
      `oauth_authcode_${authCode}`,
      JSON.stringify({
        sfAccessToken: sfToken.access_token,
        sfRefreshToken: sfToken.refresh_token,
        sfInstanceUrl: sfToken.instance_url,
      }),
      { expirationTtl: 300 },
    );

    const callbackUrl = new URL(original_redirect_uri);
    callbackUrl.searchParams.set('code', authCode);
    callbackUrl.searchParams.set('state', original_state);
    res.redirect(302, callbackUrl.toString());
  } catch (err) {
    log('error', 'Salesforce token exchange failed', String(err));
    res.status(500).type('text').send(`Authentication failed: ${String(err)}`);
  }
});

app.post('/token', async (req: Request, res: Response) => {
  const { code, grant_type, refresh_token } = req.body as Record<string, string>;

  if (grant_type === 'refresh_token' && refresh_token) {
    const principalKey = `mcpclient:${refresh_token}`;
    const existing = getSession(principalKey);
    if (!existing) {
      res.status(400).json({
        error: 'invalid_grant',
        error_description: 'Session expired or not found. Please re-authorize.',
      });
      return;
    }
    res.json({
      access_token: refresh_token,
      refresh_token,
      token_type: 'Bearer',
      expires_in: 60 * 60 * 24 * 7,
    });
    return;
  }

  // authorization_code grant: we intentionally ignore any code_verifier the
  // client sends here — PKCE with Salesforce already happened server-side
  // in /oauth/callback above. This "code" is our own opaque, single-use token.
  try {
    const stored = await env.KV.get(`oauth_authcode_${code}`);
    if (!stored) {
      res.status(400).json({
        error: 'invalid_grant',
        error_description: 'Authorization code is invalid, expired, or already used.',
      });
      return;
    }
    await env.KV.delete(`oauth_authcode_${code}`);

    const { sfAccessToken, sfRefreshToken, sfInstanceUrl } = JSON.parse(stored) as {
      sfAccessToken: string;
      sfRefreshToken?: string;
      sfInstanceUrl: string;
    };

    const mcpClientId = crypto.randomBytes(24).toString('hex');
    const principalKey = `mcpclient:${mcpClientId}`;
    createOrUpdateSession(principalKey, {
      sfAccessToken,
      sfRefreshToken,
      sfInstanceUrl,
    });

    res.json({
      access_token: mcpClientId,
      refresh_token: mcpClientId,
      token_type: 'Bearer',
      expires_in: 60 * 60 * 24 * 7,
    });
  } catch (err) {
    res.status(500).json({ error: 'token_exchange_failed', error_description: String(err) });
  }
});
app.post('/register', (req: Request, res: Response) => {
  res.status(201).json({
    client_id: env.SF_CLIENT_ID,
    client_secret: env.SF_CLIENT_SECRET ?? '',
    redirect_uris: req.body?.redirect_uris ?? [],
  });
});
app.get('/auth/status', (req: Request, res: Response) => {
  const auth = requirePrincipal(req, res);
  if (!auth) return;

  const session = getSession(auth.principalKey);
  res.json({
    salesforce_connected: Boolean(session),
    user: auth.principal,
    authorization_url: `${getBase(req)}/auth/salesforce/start`,
    mcp_endpoint: `${getBase(req)}/mcp`,
  });
});

app.get('/auth/salesforce/start', async (req: Request, res: Response) => {
  const auth = requirePrincipal(req, res);
  if (!auth) return;

  try {
    const state = createPendingAuth(auth.principalKey);
    const { verifier, challenge } = await generatePKCE();
    const redirectUri = `${getBase(req)}/auth/salesforce/callback`;

    await env.KV.put(
      `oauth_pkce_${state}`,
      JSON.stringify({ verifier, redirectUri, principalKey: auth.principalKey }),
      { expirationTtl: 600 },
    );

    res.redirect(302, buildOAuthUrl(env, redirectUri, state, challenge));
  } catch (err) {
    log('error', 'auth/salesforce/start failed', String(err));
    res.status(500).type('text').send(String(err));
  }
});

app.get('/auth/salesforce/callback', async (req: Request, res: Response) => {
  const { code, state, error, error_description } = req.query as Record<string, string>;

  if (error) {
    res.status(400).type('text').send(`Salesforce OAuth error: ${error} - ${error_description ?? ''}`);
    return;
  }
  if (!code || !state) {
    res.status(400).type('text').send('Missing code or state parameter.');
    return;
  }

  const pendingAuth = getPendingAuth(state);
  if (!pendingAuth) {
    res.status(400).type('text').send('Invalid or expired state. Please restart Salesforce sign-in.');
    return;
  }

  const pkceStored = await env.KV.get(`oauth_pkce_${state}`);
  if (!pkceStored) {
    res.status(400).type('text').send('Missing PKCE session. Please restart Salesforce sign-in.');
    return;
  }

  await env.KV.delete(`oauth_pkce_${state}`);
  deletePendingAuth(state);

  let codeVerifier: string;
  let redirectUri: string;
  let principalKey: string;
  try {
    ({ verifier: codeVerifier, redirectUri, principalKey } = JSON.parse(pkceStored) as {
      verifier: string;
      redirectUri: string;
      principalKey: string;
    });
  } catch {
    res.status(400).type('text').send('Corrupted OAuth state. Please restart Salesforce sign-in.');
    return;
  }

  if (principalKey !== pendingAuth.principalKey) {
    res.status(400).type('text').send('Principal mismatch detected. Please restart Salesforce sign-in.');
    return;
  }

  try {
    const tempKV = new InMemoryKV();
    const tempEnv: Env = { ...env, KV: tempKV };
    const sfToken = await exchangeCodeForTokens(tempEnv, code, redirectUri, codeVerifier);

    createOrUpdateSession(principalKey, {
      sfAccessToken: sfToken.access_token,
      sfRefreshToken: sfToken.refresh_token,
      sfInstanceUrl: sfToken.instance_url,
    });

    res.type('html').send(
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
      '<title>Salesforce Connected</title>' +
      '<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:80px auto;padding:0 20px;line-height:1.5}' +
      '.badge{display:inline-block;background:#2563eb;color:#fff;border-radius:6px;padding:4px 12px;font-weight:600}' +
      'code{background:#f1f5f9;padding:2px 6px;border-radius:4px;font-size:.9em}</style></head><body>' +
      '<p><span class="badge">Connected</span></p>' +
      '<h2>Salesforce is now connected</h2>' +
      `<p>Instance: <code>${sfToken.instance_url}</code></p>` +
      '<p>You can close this tab and return to your app.</p>' +
      `<hr><p style="color:#64748b;font-size:.85em">MCP endpoint: <code>${getBase(req)}/mcp</code></p>` +
      '</body></html>',
    );
  } catch (err) {
    log('error', 'Salesforce callback failed', String(err));
    res.status(500).type('text').send(`Authentication failed: ${String(err)}`);
  }
});

app.get('/auth/salesforce/disconnect', (req: Request, res: Response) => {
  const auth = requirePrincipal(req, res);
  if (!auth) return;

  deleteSession(auth.principalKey);
  res.type('html').send(
    '<html><body><h2>Disconnected</h2><p>Salesforce has been disconnected for this session.</p></body></html>',
  );
});

app.use((req: Request, res: Response, next) => {
  if (req.path !== '/mcp' && req.path !== '/sse' && req.path !== '/message') {
    return next();
  }

  const auth = requirePrincipal(req, res);
  if (!auth) return;

  const sfTokens = getSession(auth.principalKey);
  if (!sfTokens) {
    res
      .status(401)
      .set('WWW-Authenticate', 'Bearer realm="salesforce", error="invalid_token"')
      .json({
        error: 'invalid_token',
        error_description: 'Salesforce login required. Please authorize this client.',
      });
    return;
  }

  const userKV = new SessionBackedKV(auth.principalKey, env.KV, sfTokens);
  const authedReq = req as AuthedRequest;
  authedReq.principal = auth.principal;
  authedReq.principalKey = auth.principalKey;
  authedReq.userEnv = { ...env, KV: userKV, EXTERNAL_BASE_URL: env.EXTERNAL_BASE_URL?.trim() || getBase(req) };
  next();
});

app.post('/mcp', async (req: Request, res: Response) => {
  try {
    const result = await processMcpRequest(req.body, (req as AuthedRequest).userEnv);
    if (result === null) {
      res.status(202).end();
      return;
    }
    res.json(result);
  } catch (err) {
    log('error', 'MCP request failed', String(err));
    res.status(500).json({
      jsonrpc: '2.0',
      error: { code: -32603, message: String(err) },
      id: null,
    });
  }
});

app.get('/sse', (req: Request, res: Response) => {
  const base = getBase(req);
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`event: endpoint\ndata: ${base}/mcp\n\n`);
  setTimeout(() => res.end(), 300);
});

app.post('/message', (req: Request, res: Response) => {
  req.url = '/mcp';
  app(req, res);
});

app.use((_req, res) => res.status(404).send('Not Found'));

const PORT = parseInt(process.env.PORT ?? '3000', 10);
app.listen(PORT, () => {
  console.log(`Salesforce MCP server listening on port ${PORT}`);
  console.log(`  Health:         http://localhost:${PORT}/health`);
  console.log(`  Auth status:    http://localhost:${PORT}/auth/status`);
  console.log(`  Salesforce:     http://localhost:${PORT}/auth/salesforce/start`);
  console.log(`  MCP:            http://localhost:${PORT}/mcp`);
});