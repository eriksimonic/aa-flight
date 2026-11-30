#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: surfaces annotations submitted from the game
// since the last message. Prints nothing when there is nothing new.
//
// Never blocks (stdin read is capped at 300 ms) and ALWAYS exits 0.
// Env FALCON_REPO_ROOT overrides the repo root (used by tests).

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HEADER =
  'Falcon annotations submitted from the game since the last message (images can be viewed with the Read tool):';

function drainStdin(ms = 300) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const stdin = process.stdin;
    if (!stdin || stdin.isTTY) {
      finish();
      return;
    }
    try {
      stdin.on('data', () => {});
      stdin.on('end', finish);
      stdin.on('error', finish);
      stdin.resume();
    } catch {
      finish();
      return;
    }
    setTimeout(finish, ms).unref?.();
  });
}

async function main() {
  await drainStdin();
  try {
    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const root = process.env.FALCON_REPO_ROOT || path.resolve(scriptDir, '../..');
    const { undeliveredAnnotations, markDelivered, annotationsDir } = await import(
      new URL('../../mcp/annotations.mjs', import.meta.url).href
    );
    const fresh = undeliveredAnnotations(root);
    if (fresh.length === 0) return;

    const fs = await import('node:fs');
    const blocks = [HEADER, ''];
    for (const e of fresh) {
      let note;
      try {
        note = fs.readFileSync(path.join(annotationsDir(root), e.id, 'note.md'), 'utf8');
      } catch {
        note = `# Annotation ${e.id}\n**Note:** ${e.note ?? ''}\n(note.md missing)\n`;
      }
      blocks.push(note.replace(/\n+$/, ''), '');
    }
    process.stdout.write(blocks.join('\n') + '\n');
    markDelivered(root, fresh[fresh.length - 1].id);
  } catch {
    // never fail the prompt
  }
}

main().then(
  () => {
    process.exitCode = 0;
  },
  () => {
    process.exitCode = 0;
  },
);
