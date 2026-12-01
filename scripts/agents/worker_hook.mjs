#!/usr/bin/env node
// Claude Code hook for tmux workers (scripts/agents/worker.sh). Runs outside the
// worker's sandbox, called by the harness with the hook JSON on stdin.
//
//   node worker_hook.mjs <name> busy   (UserPromptSubmit: the worker got a message)
//   node worker_hook.mjs <name> idle   (Stop: the worker finished its turn)
//
// Writes .temp/tasks/<name>.state ("busy|idle <iso time>") and, on idle, the
// worker's last message to .temp/tasks/<name>.out (its report, or a question).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [name, state] = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tasks = path.join(root, '.temp/tasks');

let input = '';
try {
  input = fs.readFileSync(0, 'utf8');
} catch {}

try {
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(tasks, `${name}.state`), `${state} ${new Date().toISOString()}\n`);
  if (state === 'idle') {
    let text = '';
    const hook = input ? JSON.parse(input) : {};
    if (hook.last_assistant_message) text = String(hook.last_assistant_message);
    if (!text && hook.transcript_path && fs.existsSync(hook.transcript_path)) {
      const lines = fs.readFileSync(hook.transcript_path, 'utf8').trim().split('\n');
      for (let i = lines.length - 1; i >= 0 && !text; i--) {
        try {
          const e = JSON.parse(lines[i]);
          if (e.type !== 'assistant') continue;
          const parts = (e.message?.content || []).filter((c) => c.type === 'text').map((c) => c.text);
          if (parts.length) text = parts.join('\n');
        } catch {}
      }
    }
    fs.writeFileSync(path.join(tasks, `${name}.out`), (text || '(no text in the last turn)') + '\n');
  }
} catch (err) {
  process.stderr.write(`worker_hook: ${err.message}\n`);
}
process.exit(0);
