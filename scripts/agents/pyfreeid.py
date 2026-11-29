#!/usr/bin/env python3
"""Undefined-global check for Python refactors (pyflakes-lite, stdlib only).

    python3 -I scripts/agents/pyfreeid.py FILE.py [FILE.py ...]

For every function/class scope, any name resolved as an implicit global must be
defined at module level (assignment, def, class, import, `global` decl) or be a
builtin. Prints suspects and exits 1; prints `PYFREEID: clean` otherwise.
"""
import builtins
import symtable
import sys

BUILTINS = set(dir(builtins)) | {"__file__", "__name__", "__doc__", "__spec__", "__builtins__"}


def check(path):
    src = open(path, encoding="utf-8").read()
    top = symtable.symtable(src, path, "exec")
    defined = {s.get_name() for s in top.get_symbols() if s.is_assigned() or s.is_imported()}
    for child in top.get_children():
        defined.add(child.get_name())
    bad = []

    def walk(t):
        for s in t.get_symbols():
            n = s.get_name()
            if (s.is_global() or (t.get_type() == "module" and s.is_referenced())) \
                    and n not in defined and n not in BUILTINS:
                bad.append((t.get_name(), t.get_lineno(), n))
        for c in t.get_children():
            walk(c)

    walk(top)
    star = "import *" in src
    for scope, line, name in sorted(set(bad), key=lambda b: (b[1], b[2])):
        print(f"{path}:{line} in {scope}: UNDEFINED {name}" + ("  (file has `import *`: verify)" if star else ""))
    return len(set(bad))


total = sum(check(p) for p in sys.argv[1:])
print(f"PYFREEID: {total} suspect(s)" if total else "PYFREEID: clean")
sys.exit(1 if total else 0)
