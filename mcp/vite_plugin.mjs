// ALPE-ADRIA / FLIGHT — Vite dev-server host for the agent bridge.
//
// Starts one GameBridge inside the Vite process so `npm run dev` alone gives the
// agent a bridge (POST /call, GET /clients) on 127.0.0.1:5179 with no separate
// MCP server. If a standalone mcp/server.mjs already owns the port, the plugin
// stays out of the way and that server is reused (MCP clients proxy to it).
//
//   import { falconDevBridgePlugin } from './mcp/vite_plugin.mjs';
//   plugins: [falconDevBridgePlugin()]

import { GameBridge, SERVER_NAME, probeBridge } from './bridge_core.mjs';

const DEFAULT_PORT = 5179;

export function falconDevBridgePlugin(options = {}) {
  return {
    name: 'falcon-dev-bridge',
    apply: 'serve',
    async configureServer(server) {
      const logger = server.config.logger;
      try {
        // Vite re-imports the config on restart: retire the previous instance first.
        const previous = globalThis.__falconDevBridge;
        globalThis.__falconDevBridge = null;
        if (previous) {
          try {
            await previous.close();
          } catch {
            /* already closed */
          }
        }

        const port = Number.isFinite(options.port)
          ? options.port
          : Number(process.env.MCP_BRIDGE_PORT || DEFAULT_PORT);
        const bridge = new GameBridge({ port, root: server.config.root, hostKind: 'vite' });

        try {
          await bridge.listen();
        } catch (err) {
          if (err && err.code === 'EADDRINUSE') {
            const owner = await probeBridge(port);
            if (owner && owner.name === SERVER_NAME) {
              logger.warn(
                'falcon agent bridge: a standalone MCP server owns 127.0.0.1:' + port +
                  ' — skipping the in-Vite bridge (the MCP server serves this page).',
              );
            } else {
              logger.warn('falcon agent bridge: 127.0.0.1:' + port + ' is in use — bridge not started.');
            }
          } else {
            logger.warn('falcon agent bridge: could not listen on 127.0.0.1:' + port + ' — ' + (err && err.message ? err.message : String(err)));
          }
          return;
        }

        globalThis.__falconDevBridge = bridge;
        const httpServer = server.httpServer;
        if (httpServer && typeof httpServer.once === 'function') {
          httpServer.once('close', () => {
            if (globalThis.__falconDevBridge === bridge) globalThis.__falconDevBridge = null;
            bridge.close().catch(() => {});
          });
        }
        logger.info('falcon agent bridge: http://127.0.0.1:' + bridge.port + ' (POST /call, GET /clients)');
      } catch (err) {
        try {
          logger.warn('falcon agent bridge: not started — ' + (err && err.message ? err.message : String(err)));
        } catch {
          /* logger unavailable */
        }
      }
    },
  };
}
