#!/usr/bin/env node
// ALPE-ADRIA / FLIGHT — local MCP server (Feature 11).
//
//   MCP client  ──stdio JSON-RPC 2.0──▶  this process  ──127.0.0.1 HTTP──▶  browser
//
// The stdio side speaks Model Context Protocol (tools/list + tools/call).
// The HTTP side (GameBridge, mcp/bridge_core.mjs) is a per-tab long-poll command
// queue plus telemetry/result sink for src/core/mcp_bridge.js. Commands go to the
// active (visible, most recently used) tab only. No npm dependencies.
//
// If the port is already served by a falcon bridge (the Vite dev server hosts one
// too, see mcp/vite_plugin.mjs), this process runs in PROXY mode: tools/list is
// local and tools/call is forwarded to that bridge's POST /call.
//
// Security: the HTTP bridge binds to 127.0.0.1 only and refuses non-loopback
// browser Origins. stdout is reserved for the MCP wire; diagnostics go to
// stderr so an MCP client's transport is never corrupted.

import process from 'node:process';
import {
  BridgeError,
  GameBridge,
  RpcError,
  SERVER_NAME,
  SERVER_TITLE,
  SERVER_VERSION,
  TOOLS,
  TOOL_NAMES,
  executeTool,
  probeBridge,
  toolError,
  toolResult,
} from './bridge_core.mjs';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const LOOPBACK = '127.0.0.1';
const PROXY_TIMEOUT_MS = 90000;

// ---------------------------------------------------------------------------
// MCP (stdio JSON-RPC 2.0)
// ---------------------------------------------------------------------------

function writeMessage(message) {
  const line = JSON.stringify(message);
  process.stdout.write(line + '\n');
}

function writeError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  writeMessage({ jsonrpc: '2.0', id: id === undefined ? null : id, error });
}

function hasId(message) {
  return message && Object.prototype.hasOwnProperty.call(message, 'id');
}

function protocolVersionFor(params) {
  const requested = params && params.protocolVersion;
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) return requested;
  return DEFAULT_PROTOCOL_VERSION;
}

function initializeResult(params) {
  return {
    protocolVersion: protocolVersionFor(params),
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
    instructions:
      'ALPE-ADRIA / FLIGHT local cockpit bridge. Start the simulator in Vite dev mode (or append ' +
      '?mcp=1) so window.__falcon is bridged, then use get_telemetry to inspect the jet, ' +
      'set_environment to change weather/time/camera, set_flight_state to teleport or configure ' +
      'autopilot, and send_radio to talk to the pilot. Commands go to the active (visible) simulator ' +
      'tab; list_tabs shows which tabs are connected. get_position, probe_screen and measure answer ' +
      'where things are in the world.',
  };
}

class McpServer {
  // bridge: a GameBridge (direct mode) or null when proxyBase is set.
  constructor(bridge, options = {}) {
    this.bridge = bridge;
    this.proxyBase = options.proxyBase || null;
    this.quiet = !!options.quiet;
    this.initialized = false;
    this.clientInfo = null;
  }

  async callTool(name, args) {
    if (!TOOL_NAMES.has(name)) {
      throw new RpcError(-32602, 'Unknown tool: ' + name);
    }
    if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) {
      throw new RpcError(-32602, 'tools/call arguments must be an object');
    }
    if (this.proxyBase) return this._proxyCall(name, args || {});

    try {
      const payload = await executeTool(this.bridge, name, args || {});
      return toolResult(name, payload);
    } catch (err) {
      if (err instanceof BridgeError) return toolError(err.code, err.message, err.data);
      if (err instanceof RpcError) throw err;
      return toolError('INTERNAL_ERROR', err && err.message ? err.message : String(err));
    }
  }

  // Proxy mode: forward to the bridge that already owns the port. inline:true
  // makes capture_screenshot return the PNG so it can become image content.
  async _proxyCall(name, input) {
    let response;
    let body;
    try {
      response = await fetch(this.proxyBase + '/call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: name, args: input, inline: true }),
        signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      });
      body = await response.json().catch(() => null);
    } catch (err) {
      return toolError('BRIDGE_OFFLINE', 'Falcon bridge at ' + this.proxyBase + ' did not answer: ' + (err && err.message ? err.message : String(err)));
    }
    if (body && body.ok === true) return toolResult(name, body.result);
    const error = body && body.error ? body.error : null;
    if (error) return toolError(String(error.code || 'BROWSER_ERROR'), String(error.message || 'Bridge call failed'), error.data);
    return toolError('INTERNAL_ERROR', 'Bridge answered HTTP ' + response.status + ' without an error body');
  }

  async handle(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new RpcError(-32600, 'Invalid Request');
    }
    if (typeof message.method !== 'string') {
      throw new RpcError(-32600, 'Invalid Request: method must be a string');
    }
    if (message.jsonrpc !== undefined && message.jsonrpc !== '2.0') {
      throw new RpcError(-32600, 'Invalid Request: jsonrpc must be "2.0"');
    }

    const id = message.id;
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    switch (message.method) {
      case 'initialize':
        this.initialized = true;
        this.clientInfo = params.clientInfo || null;
        return { jsonrpc: '2.0', id, result: initializeResult(params) };

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };

      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !name) {
          throw new RpcError(-32602, 'tools/call requires a string name');
        }
        const result = await this.callTool(name, params.arguments);
        return { jsonrpc: '2.0', id, result };
      }

      case 'notifications/initialized':
      case 'initialized':
      case 'notifications/cancelled':
      case 'notifications/roots/list_changed':
        return null;

      default:
        if (typeof message.method === 'string' && message.method.startsWith('notifications/')) {
          return null;
        }
        throw new RpcError(-32601, 'Method not found: ' + message.method);
    }
  }
}

class StdioTransport {
  constructor(onLine, onEnd) {
    this.onLine = onLine;
    this.onEnd = onEnd;
    this.buffer = Buffer.alloc(0);
    process.stdin.on('data', (chunk) => this._push(chunk));
    process.stdin.on('end', () => this.onEnd());
    process.stdin.on('close', () => this.onEnd());
    process.stdin.on('error', () => this.onEnd());
    process.stdin.resume();
  }

  _push(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    this._drain();
  }

  _drain() {
    for (;;) {
      if (!this.buffer.length) return;

      // Tolerate leading blank lines between messages.
      while (this.buffer.length && (this.buffer[0] === 10 || this.buffer[0] === 13)) {
        this.buffer = this.buffer.subarray(1);
      }
      if (!this.buffer.length) return;

      const head = this.buffer.subarray(0, Math.min(32, this.buffer.length)).toString('latin1').toLowerCase();
      if (head.startsWith('content-length')) {
        // Optional LSP-style framing used by a few MCP clients.
        let headerEnd = this.buffer.indexOf('\r\n\r\n');
        let sep = 4;
        if (headerEnd === -1) {
          headerEnd = this.buffer.indexOf('\n\n');
          sep = 2;
        }
        if (headerEnd === -1) return;
        const header = this.buffer.subarray(0, headerEnd).toString('latin1');
        const match = /content-length:\s*(\d+)/i.exec(header);
        if (!match) {
          this.buffer = this.buffer.subarray(headerEnd + sep);
          continue;
        }
        const length = Number(match[1]);
        const start = headerEnd + sep;
        if (this.buffer.length < start + length) return;
        const body = this.buffer.subarray(start, start + length).toString('utf8');
        this.buffer = this.buffer.subarray(start + length);
        this.onLine(body);
        continue;
      }

      const newline = this.buffer.indexOf(10);
      if (newline === -1) return;
      const line = this.buffer.subarray(0, newline).toString('utf8').trim();
      this.buffer = this.buffer.subarray(newline + 1);
      if (line) this.onLine(line);
    }
  }
}

function parseArgs(argv) {
  const options = {
    port: Number(process.env.MCP_BRIDGE_PORT || 5179),
    resultTimeoutMs: Number(process.env.MCP_RESULT_TIMEOUT_MS || 8000),
    screenshotTimeoutMs: Number(process.env.MCP_SCREENSHOT_TIMEOUT_MS || 15000),
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith('--') ? arg.split('=') : [arg, undefined];
    const next = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--port') options.port = Number(next());
    else if (flag === '--timeout' || flag === '--result-timeout-ms') options.resultTimeoutMs = Number(next());
    else if (flag === '--screenshot-timeout-ms') options.screenshotTimeoutMs = Number(next());
    else if (flag === '--quiet') options.quiet = true;
    else if (flag === '--help' || flag === '-h') {
      process.stderr.write(
        'ALPE-ADRIA / FLIGHT local MCP server\n\n' +
          'Usage: node mcp/server.mjs [--port 5179] [--timeout 8000] [--quiet]\n\n' +
          'MCP is spoken over stdin/stdout (JSON-RPC 2.0). The browser bridge listens on\n' +
          '127.0.0.1 only. Start the sim with "npm run dev" (or ?mcp=1) to attach it.\n' +
          'If the port is already served by the Vite dev bridge, this process proxies to it.\n',
      );
      process.exit(0);
    } else if (flag === '--version') {
      process.stderr.write(SERVER_VERSION + '\n');
      process.exit(0);
    } else if (arg) {
      process.stderr.write('[falcon-mcp] ignoring unknown argument: ' + arg + '\n');
    }
  }
  if (!Number.isFinite(options.port) || options.port < 0 || options.port > 65535) options.port = 5179;
  if (!Number.isFinite(options.resultTimeoutMs) || options.resultTimeoutMs < 100) options.resultTimeoutMs = 8000;
  if (!Number.isFinite(options.screenshotTimeoutMs) || options.screenshotTimeoutMs < 1000) {
    options.screenshotTimeoutMs = 15000;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const bridge = new GameBridge(options);

  let proxyBase = null;
  try {
    await bridge.listen();
  } catch (err) {
    const owner = err && err.code === 'EADDRINUSE' ? await probeBridge(options.port) : null;
    if (!owner || owner.name !== SERVER_NAME) {
      process.stderr.write(
        '[falcon-mcp] cannot listen on ' + LOOPBACK + ':' + options.port + ' — ' +
          (err && err.message ? err.message : String(err)) + '\n',
      );
      process.exitCode = 1;
      return;
    }
    proxyBase = 'http://' + LOOPBACK + ':' + options.port;
    process.stderr.write('[falcon-mcp] proxy mode -> ' + proxyBase + '\n');
  }

  if (!options.quiet) {
    process.stderr.write('[falcon-mcp] stdio MCP server ready (protocol ' + DEFAULT_PROTOCOL_VERSION + ')\n');
    if (!proxyBase) {
      process.stderr.write('[falcon-mcp] browser bridge listening on http://' + LOOPBACK + ':' + bridge.port + '\n');
      process.stderr.write('[falcon-mcp] open the sim with ?mcp=1 (or in Vite dev mode) to attach it\n');
    }
  }

  const server = new McpServer(proxyBase ? null : bridge, { quiet: options.quiet, proxyBase });
  let shuttingDown = false;

  const shutdown = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await bridge.close();
    } catch {
      /* ignore */
    }
    if (!options.quiet) process.stderr.write('[falcon-mcp] shutdown\n');
    process.exit(code);
  };

  const transport = new StdioTransport(
    (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        writeError(null, -32700, 'Parse error');
        return;
      }
      if (Array.isArray(message)) {
        // JSON-RPC batches are not part of MCP; answer each element anyway.
        Promise.all(
          message.map(async (item) => (hasId(item) ? server.handle(item).catch((err) => rpcFailure(item.id, err)) : null)),
        ).then((responses) => {
          const out = responses.filter(Boolean);
          if (out.length) writeMessage(out);
        });
        return;
      }
      if (!hasId(message)) {
        // Notifications never receive a response, even if the handler throws.
        server.handle(message).catch(() => {});
        return;
      }
      server
        .handle(message)
        .then((response) => {
          if (response) writeMessage(response);
        })
        .catch((err) => writeMessage(rpcFailure(message.id, err)));
    },
    () => {
      shutdown(0);
    },
  );

  // Keep a reference so the linter and GC agree the transport is live.
  void transport;

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });
  process.on('uncaughtException', (err) => {
    process.stderr.write('[falcon-mcp] uncaught: ' + (err && err.stack ? err.stack : String(err)) + '\n');
    shutdown(1);
  });
  process.on('unhandledRejection', (err) => {
    process.stderr.write('[falcon-mcp] unhandled rejection: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  });
}

function rpcFailure(id, err) {
  if (err instanceof RpcError) {
    return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } };
  }
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: { code: -32603, message: 'Internal error: ' + (err && err.message ? err.message : String(err)) },
  };
}

main().catch((err) => {
  process.stderr.write('[falcon-mcp] fatal: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(1);
});
