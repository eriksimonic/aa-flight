// Dev-only client log relay (I-C72), for debugging a phone that cannot show a console.
//   POST /__dev/clientlog        JSON (or text/plain via sendBeacon) -> .temp/clientlog/<yyyymmdd>.jsonl
//   GET  /__dev/clientlog?tail=N last N lines as text
//   HEAD /__dev/clientlog        200 (the client probes this once)
import fs from 'node:fs';
import path from 'node:path';

const MAX_BODY = 64 * 1024;

export function clientLogDevPlugin() {
  return {
    name: 'client-log-relay',
    apply: 'serve',
    configureServer(server) {
      const dir = path.resolve(server.config.root || process.cwd(), '.temp/clientlog');
      const fileFor = () => {
        const d = new Date();
        const s = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        return path.join(dir, `${s}.jsonl`);
      };
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] !== '/__dev/clientlog') return next();
        res.setHeader('Cache-Control', 'no-store');
        if (req.method === 'HEAD') { res.statusCode = 200; return res.end(); }
        if (req.method === 'GET') {
          const n = Math.min(2000, Math.max(1, Number(new URL(req.url, 'http://x').searchParams.get('tail')) || 50));
          let text = '';
          try { text = fs.readFileSync(fileFor(), 'utf8').trim().split('\n').slice(-n).join('\n'); } catch { /* none yet */ }
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.end(text + '\n');
        }
        if (req.method !== 'POST') return next();
        const chunks = [];
        let bytes = 0;
        req.on('data', (c) => { bytes += c.length; if (bytes <= MAX_BODY) chunks.push(c); });
        req.on('end', () => {
          res.statusCode = 204;
          res.end();
          if (bytes > MAX_BODY) return;
          let o;
          try { o = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
          if (!o || typeof o !== 'object') return;
          o.rx = Date.now();
          try {
            fs.mkdirSync(dir, { recursive: true });
            fs.appendFileSync(fileFor(), JSON.stringify(o) + '\n');
          } catch { /* ignore */ }
          if (o.kind !== 'alive') {
            console.log(`[clientlog] ${o.kind || '?'} stage=${o.stage || '-'} ${String(o.msg || '').slice(0, 160)}`);
          }
        });
        req.on('error', () => { try { res.statusCode = 400; res.end(); } catch { /* ignore */ } });
      });
    },
  };
}
