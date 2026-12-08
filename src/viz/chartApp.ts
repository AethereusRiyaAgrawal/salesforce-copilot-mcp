import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * MCP Apps widget: renders the chart INSIDE the chat (Microsoft 365 Copilot, Copilot Studio, ChatGPT, Claude, VS Code ...).
 * Tools that produce charts point at this resource via _meta; the host fetches it, renders it in a sandboxed iframe and
 * pushes the tool result to it over postMessage. The chart SVG arrives in structuredContent.svg or _meta.svg.
 */
export const CHART_APP_URI = 'ui://salesforce-mcp/chart.html';
export const CHART_APP_MIME = 'text/html;profile=mcp-app';

/** Tool descriptor _meta: MCP Apps format, legacy flat key, and the OpenAI Apps SDK equivalent. */
export const CHART_TOOL_META: Record<string, unknown> = {
  ui: { resourceUri: CHART_APP_URI, visibility: ['model', 'app'] },
  'ui/resourceUri': CHART_APP_URI,
  'openai/outputTemplate': CHART_APP_URI,
};

// Self-contained: no network, no external scripts (the host sandbox blocks undeclared domains).
const CHART_APP_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chart</title>
<style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden;font-family:'Segoe UI',system-ui,Arial,sans-serif}
  #chart{background:#fff;border-radius:12px;overflow:hidden;min-height:300px;display:flex;align-items:center;justify-content:center;color:#9CA3AF;font-size:14px}
  #chart svg{display:block;width:100%;height:auto}
  #note{display:none;padding:12px 16px;font-size:13px;color:#6B7280;background:#F9FAFB;border-radius:12px}
</style></head>
<body><div id="chart">Loading chart...</div><div id="note"></div>
<script>
(function () {
  var nextId = 1, pending = {}, gotResult = false;
  var root = document.getElementById('chart'), note = document.getElementById('note');

  function post(msg) { try { window.parent.postMessage(msg, '*'); } catch (e) {} }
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

  // The chart SVG can arrive in several places depending on the host.
  function findSvg(r) {
    if (!r) return null;
    var places = [r.structuredContent, r._meta, r];
    for (var i = 0; i < places.length; i++) {
      var o = places[i];
      if (o && typeof o.svg === 'string' && o.svg.indexOf('<svg') === 0) return o.svg;
    }
    return null;
  }

  function render(result) {
    gotResult = true;
    note.style.display = 'none';
    var svg = findSvg(result);
    if (svg) {
      root.innerHTML = svg;
      root.style.display = 'block';
      root.style.minHeight = '0';
    } else {
      root.innerHTML = '';
      root.style.display = 'none';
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

  // OpenAI Apps SDK style hosts expose the tool output as globals instead of messages.
  function fromGlobals() {
    var o = window.openai;
    if (!o) return;
    var merged = { structuredContent: o.toolOutput, _meta: o.toolResponseMetadata };
    if (findSvg(merged)) render(merged);
  }
  window.addEventListener('openai:set_globals', fromGlobals);
  fromGlobals();

  // Always finish the handshake, even if the host answers the initialize request with an error or another version.
  function ready() { notify('ui/notifications/initialized'); reportSize(); }
  request('ui/initialize', {
    appInfo: { name: 'salesforce-chart', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26'
  }).then(ready, ready);

  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);

  // If the host never delivers a result, say so instead of leaving a blank frame.
  setTimeout(function () {
    if (!gotResult) {
      note.textContent = 'Chart data was not received from the host.';
      note.style.display = 'block';
      reportSize();
    }
  }, 8000);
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
