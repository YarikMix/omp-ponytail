---
name: ponytail-debt
description: "Use when the user asks for a shortcut debt ledger, deferred work, or an inventory of shortcut: and legacy ponytail: comments."
license: MIT
---

# Ponytail Debt

Read and report only, in the user's language. Do not write a ledger file or fix code, even if arguments request it. Arguments may narrow scope or specify a custom marker.

Search repository comments for shortcut: and older ponytail: markers, excluding .git and ignored dependencies, build output and caches. Use permitted repository search tools; distinguish actual comment deferrals from prose or keyboard shortcuts. Each real deferral gets one row grouped by file:

file:line — what was simplified; ceiling: the named limit; upgrade: the trigger for revisiting.

Take limits and triggers from the comment, do not invent them. Mark missing triggers no-trigger. Optional ownership comes from blame only when requested. A marker is not permission to violate accepted requirements; flag such violations separately. Finish with marker count and count lacking triggers, or say no shortcut debt was found. Preserve a required role schema when present.
