---
name: ponytail-audit
description: Use when the user requests a repository-wide or scoped codebase audit, risk inventory, or search for unnecessary code.
license: MIT
---

# Ponytail Audit

One-shot read-only report in the user's language. Do not edit files even if arguments request fixes. Audit the named area, or the whole repository if none is named.

Read README, deployment/build configuration, dependencies, entry points and tests. Establish expected load and trace critical flows end to end: user input, authentication, money, writes, jobs and shared state. For a large repository prioritize costly failures and name unread areas.

Rank correctness and security/data loss first, then failures under expected load, risky untested logic, real slowness and unnecessary code. Check boundaries and consumers, races, unbounded state, repeated work and per-item queries. Look for dead options, duplicate helpers, needless dependencies, speculative abstractions and mixed responsibilities. Before calling code unused, inspect semantic references and dynamic/string references, tests, fixtures and config using permitted tools.

Every finding needs a concrete reproducible case, location, consequence and smallest complete fix. Prefer deletion and reuse. No taste-based findings. shortcut: and older ponytail: comments describe accepted limits only while expected load stays within them; never excuse unmet requirements.

Start with purpose, scope and assumed load. Number findings by severity: Must fix, Should fix, Nice to have, skipping empty groups. Each includes context, problem, minimum fix and impact if left. Report at most 20 findings and disclose omitted lesser findings. End with verdict, any supported deletion/dependency savings and unread or unverified areas. If clean, say so and state what was checked. Preserve any assigned role's required schema instead of this standalone format.
