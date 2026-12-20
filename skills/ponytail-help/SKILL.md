---
name: ponytail-help
description: Use when the user asks for Ponytail help, command reference, or how mode restoration and off work.
license: MIT
---

# Ponytail Help

Explain this reference in the user's language. Read-only, one-shot: do not edit files or change mode even if arguments ask. Keep required role formats.

- /ponytail on — enable Full in this branch.
- /ponytail off — stop adding general Ponytail rules in this branch.
- /ponytail status or /ponytail — display mode and current evidence without changing mode history or calling the model.
- /ponytail doctor — show availability, last check time/reason, version, separate preparation/context/request counts and per-agent evidence; no model call.
- ponytail_diagnostics — read-only tool with no arguments, returning the same summary. Never pass a session/agent ID or automatically call it; role permissions and required output formats still apply.
- /ponytail-review [target] — read-only change review; default uncommitted changes, otherwise last commit.
- /ponytail-audit [scope] — read-only ranked repository audit.
- /ponytail-debt [scope or marker] — read-only shortcut: and legacy ponytail: inventory.
- /ponytail-help — this reference.

New sessions and new subagents start on. A resumed session or branch uses its own last valid ponytail-mode history record: full is on, off is off; legacy lite/ultra mean on. Malformed entries are ignored. State is not inherited from the parent or other branches. Only explicit on/off commands change it; ordinary chat does not.

There is one Full rule set, no levels, environment/config defaults or band. Invalid or extra control arguments show usage. off does not erase prior messages or instructions already seen by the model; it affects future preparation. Explicit reports and mandatory reviews still work while off. Report commands submit the skill body once, queue a follow-up while busy and never change mode.

Reports run in the current session: read-only is a model behavior contract, not a sandbox. Tools and permissions are unchanged. Superpowers SDD retains approvals, verification, independent review, role output and round limits. Do not load the original Ponytail alongside this package: names collide. Missing/conflicting skills or delivery errors are reported, not silently replaced.

Full status means evidence, not model compliance: `Full …` awaits a request observation, `Full ×1` found one complete copy in recognized system request fields, `Full !0` found none, `Full !×N` found duplicates, `Full ?` lacks evidence, and `Full !rules` cannot load the reference. While on, linked-agent warnings appear as `SDD !N` or `SDD ?N`. Off hides the whole footer including those counters; doctor and the tool still show the issues. New preparation, revive, branch/session changes or an unsupported/unobserved primary transport invalidate earlier success. Idle/side events outside the ordinary agent lifecycle do not overwrite the completed primary check. A user quoting Full or a tool description containing it is not system evidence. No result proves network delivery or causal influence on decisions.

Parents see only themselves and directly confirmed SDD children; a child sees only itself. Every confirmed agent remains separate, including a launch with no observations (`?`), even when another agent of its role succeeds. Unconfirmed launches make coverage incomplete. Current results belong to this OMP run; `/reload` is not a restart. Branch changes reset the main check, not current-run child history. After restart old results are historical only. Resume the old session to see it; there is no arbitrary-session lookup.

The native host resolves the active profile, including default HOME and configured profiles; no SDK installation is needed. During a storage failure, bounded TTL memory facts survive A → B → A and `/reload`, without mixing profiles or sessions. Unsaved facts remain visible after disk recovery but are not silently replayed into the database. Truncation remains explicitly incomplete.

History is a rolling 168 hours UTC for the whole session, not the selected branch. Facts exactly 168 hours old are excluded on every read; physical cleanup runs on open and at least hourly during activity, not while OMP is closed. Filesystem journals and backups are not guaranteed erased. Only compact facts and opaque IDs are stored in private profile SQLite, never prompts, task text, requests, secrets or raw errors. Unknown profile, `--no-session` or an unsaved session means memory-only with a visible reason; storage failure means incomplete evidence, not success. Explicit diagnostics tool output may remain in ordinary conversation history outside this TTL. UI updates on events/requests, not polling. Counts describe observations, not network traffic; missing transport hooks produce unknown observations.
