# Claude Code — Falcon Infinite

Project agent rules live in `AGENTS.md`; follow them. This file adds rules for how to talk with the user.

## Wait for the go

The user writes in many short messages and uses Enter like a newline, so one message is rarely the finished request.

- When the user types, reply with just **"ok"**. Add one short line only if something is blocked or ambiguous.
- Do **not** start any work (launching workers, editing code, running bakes, landing) until the user explicitly gives the go (e.g. "go").
- While waiting, you may record their notes: the `docs/ISSUES.md` entry and the task spec in `.temp/tasks/`. That is bookkeeping, not work.
- A direct question ("what do we need to implement now?") gets a real answer, but still no work until the go.
