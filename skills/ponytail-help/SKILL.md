---
name: ponytail-help
description: Use when the user asks for Ponytail help, command reference, or how mode restoration and off work.
license: MIT
---

# Ponytail Help

Explain this reference in the user's language. Read-only, one-shot: do not edit files or change mode even if arguments ask. Keep required role formats.

- /ponytail on — enable Full in this branch.
- /ponytail off — stop adding general Ponytail rules in this branch.
- /ponytail status or /ponytail — display on or off without changing history or calling the model.
- /ponytail-review [target] — read-only change review; default uncommitted changes, otherwise last commit.
- /ponytail-audit [scope] — read-only ranked repository audit.
- /ponytail-debt [scope or marker] — read-only shortcut: and legacy ponytail: inventory.
- /ponytail-help — this reference.

New sessions and new subagents start on. A resumed session or branch uses its own last valid ponytail-mode history record: full is on, off is off; legacy lite/ultra mean on. Malformed entries are ignored. State is not inherited from the parent or other branches. Only explicit on/off commands change it; ordinary chat does not.

There is one Full rule set, no levels, environment/config defaults or band. Invalid or extra control arguments show usage. off does not erase prior messages or instructions already seen by the model; it affects future preparation. Explicit reports and mandatory reviews still work while off. Report commands submit the skill body once, queue a follow-up while busy and never change mode.

Reports run in the current session: read-only is a model behavior contract, not a sandbox. Tools and permissions are unchanged. Superpowers SDD retains approvals, verification, independent review, role output and round limits. Do not load the original Ponytail alongside this package: names collide. Missing/conflicting skills or delivery errors are reported, not silently replaced.
