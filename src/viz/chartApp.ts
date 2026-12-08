import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * MCP Apps widget: renders the chart INSIDE the chat (Microsoft 365 Copilot, Copilot Studio, ChatGPT, Claude, VS Code ...).
 * Tools that produce charts point at this resource via _meta; the host fetches it, renders it in a sandboxed iframe and
 * pushes the tool result (structuredContent.svg) to it over postMessage.
 */
export const CHART_APP_URI = 'ui://salesforce-mcp/chart.html';
export const CHART_APP_MIME = 'text/html;profile=mcp-app';

/** Tool descriptor _meta: MCP Apps format, legacy flat key, and the OpenAI Apps SDK equivalent. */
export const CHART_TOOL_META: Record<string, unknown> = {
  ui: { resourceUri: CHART_APP_URI },
  'ui/resourceUri': CHART_APP_URI,
  'openai/outputTemplate': CHART_APP_URI,
};

// Self-contained: no network, no external scripts (the host sandbox blocks undeclared domains).
const CHART_APP_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chart</title>
<style>
  html,body{margin:0;padding:0;background:transparent;font-family:'Segoe UI',system-ui,Arial,sans-serif}
  #chart{background:#fff;border-radius:12px;overflow:hidden}
  #chart svg{display:block;width:100%;height:auto}
</style></head>
<body><div id="chart"></div>
<script>
(function () {
  var nextId = 1, pending = {}, root = document.getElementById('chart');
  function post(msg) { window.parent.postMessage(msg, '*'); }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending[id] = { resolve: resolve, reject: reject };
      post({ jsonrpc: '2.0', id: id, method: method, params: params });
    });
  }
  function notify(method, params) { post({ jsonrpc: '2.0', method: method, params: params || {} }); }
  function reportSize() {
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    notify('ui/notifications/size-changed', { height: h });
  }
  function render(result) {
    var sc = result && (result.structuredContent || result);
    var svg = sc && sc.svg;
    if (typeof svg === 'string' && svg.indexOf('<svg') === 0) {
      root.innerHTML = svg;
      document.body.style.display = 'block';
    } else {
      root.innerHTML = '';
      document.body.style.display = 'none';
    }
    reportSize();
  }
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m.jsonrpc !== '2.0') return;
    if (m.id !== undefined && m.method === undefined) {
      var p = pending[m.id];
      if (p) { delete pending[m.id]; m.error ? p.reject(m.error) : p.resolve(m.result); }
    } else if (m.method === 'ui/notifications/tool-result') {
      render(m.params);
    } else if (m.id !== undefined && m.method) {
      post({ jsonrpc: '2.0', id: m.id, result: {} });
    }
  });
  // OpenAI Apps SDK style hosts expose the tool output as a global instead.
  function fromGlobals() {
    if (window.openai && window.openai.toolOutput) render({ structuredContent: window.openai.toolOutput });
  }
  window.addEventListener('openai:set_globals', fromGlobals);
  fromGlobals();
  request('ui/initialize', {
    appInfo: { name: 'salesforce-chart', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26'
  }).then(function () {
    notify('ui/notifications/initialized');
    reportSize();
  }).catch(function () {});
  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);
})();
</script></body></html>`;

export function registerChartApp(server: McpServer): void {
  server.registerResource(
    'chart-view',
    CHART_APP_URI,
    { title: 'Chart view', description: 'Inline chart widget for query and pipeline results.', mimeType: CHART_APP_MIME },
    async () => ({
      contents: [{ uri: CHART_APP_URI, mimeType: CHART_APP_MIME, text: CHART_APP_HTML }],
    }),
  );
}
