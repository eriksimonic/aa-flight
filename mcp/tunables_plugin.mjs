// Dev-only endpoints for the live tuning panel (docs/features/44-live-tuning-panel.md).
//   POST /__dev/tunables/save      body { values, defaults }  -> writes src/config/tunables.json
//   POST /__dev/tunables/snapshot  body { name?, values }     -> writes .temp/tunables/<stamp>.json
// Writes are atomic (tmp + rename). Only ids present in `defaults` are accepted, and
// values equal to their default are omitted from the committed file.
import fs from 'node:fs';
import path from 'node:path';
import { serializeTunables } from '../src/core/tunables.js';

const OUT_PATH = 'src/config/tunables.json';
const SNAP_DIR = '.temp/tunables';
const MAX_BODY_BYTES = 256 * 1024;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Returns { values, defaults } or throws Error with a client-facing message.
export function validateTunePayload(body) {
  if (!isPlainObject(body)) throw new Error('body must be a JSON object');
  const { values, defaults } = body;
  if (!isPlainObject(values)) throw new Error('values must be an object of id -> number');
  if (!isPlainObject(defaults)) throw new Error('defaults must be an object of id -> number');
  const out = {};
  for (const [id, v] of Object.entries(values)) {
    if (!/^[a-z][a-zA-Z0-9_.]*$/.test(id)) throw new Error(`bad tunable id: ${id}`);
    if (!Object.prototype.hasOwnProperty.call(defaults, id)) throw new Error(`unknown tunable: ${id}`);
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${id}: value must be a finite number`);
    out[id] = v;
  }
  for (const [id, v] of Object.entries(defaults)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${id}: default must be a finite number`);
  }
  return { values: out, defaults };
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export function tunablesDevPlugin() {
  return {
    name: 'tunables-dev',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root || process.cwd();
      const outFile = path.resolve(root, OUT_PATH);
      const snapDir = path.resolve(root, SNAP_DIR);

      server.middlewares.use((req, res, next) => {
        if (req.method !== 'POST') return next();
        const url = (req.url || '').split('?')[0];
        const route = url === '/__dev/tunables/save' ? 'save'
          : url === '/__dev/tunables/snapshot' ? 'snapshot' : null;
        if (!route) return next();

        let settled = false;
        const reply = (status, payload) => {
          if (settled) return;
          settled = true;
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(payload));
        };

        const chunks = [];
        let bytes = 0;
        req.on('data', (chunk) => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > MAX_BODY_BYTES) {
            reply(413, { ok: false, error: 'payload too large (256 KB cap)' });
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on('error', () => reply(500, { ok: false, error: 'request stream failed' }));
        req.on('end', () => {
          if (settled) return;
          let body;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          } catch {
            return reply(400, { ok: false, error: 'body is not valid JSON' });
          }
          let payload;
          try {
            payload = validateTunePayload(body);
          } catch (err) {
            return reply(400, { ok: false, error: err.message });
          }
          try {
            if (route === 'save') {
              const out = serializeTunables(payload.values, payload.defaults);
              writeAtomic(outFile, `${JSON.stringify(out, null, 2)}\n`);
              return reply(200, {
                ok: true,
                file: OUT_PATH,
                count: Object.keys(out).length,
                values: out,
              });
            }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const name = typeof body.name === 'string' && /^[\w-]{1,40}$/.test(body.name)
              ? body.name : `snap-${stamp}`;
            const file = path.join(snapDir, `${name}.json`);
            writeAtomic(file, `${JSON.stringify(payload.values, null, 2)}\n`);
            return reply(200, { ok: true, file: path.relative(root, file).split(path.sep).join('/') });
          } catch (err) {
            return reply(500, { ok: false, error: `write failed: ${err.message}` });
          }
        });
      });
    },
  };
}
