# @yarikmix/omp-ponytail

Private native OMP package, version 5.4.0-omp.5. Ponytail targets the installed OMP. TypeScript runs directly; no build or runtime dependencies. The host API is imported as a TypeScript type only and is not installed by this package.

Adapted from [DietrichGebert/ponytail v5.4.0](https://github.com/DietrichGebert/ponytail/tree/4b36f09c2754e7663f93afe1ee8b79b684e59356), exact SHA 4b36f09c2754e7663f93afe1ee8b79b684e59356, by DietrichGebert. Full upstream MIT is in LICENSE.

## Commands

| Command | Effect |
| --- | --- |
| /ponytail on | Enable Full in this branch |
| /ponytail off | Disable general rules in this branch |
| /ponytail status or /ponytail | Show mode and current evidence; no model request |
| /ponytail doctor | Detailed current evidence and seven-day session history; no model request |
| /ponytail-review [target] | Read-only diff review; default uncommitted, otherwise last commit |
| /ponytail-audit [scope] | Read-only ranked audit |
| /ponytail-debt [scope or marker] | Read-only shortcut/legacy ponytail ledger |
| /ponytail-help | Command and state reference |

Only explicit on/off changes state. Unknown or extra control arguments show usage. New sessions and new subagents default on. Restored sessions use the last valid custom ponytail-mode entry in the selected branch (full/off; legacy lite/ultra mean on). No mode history entry is written for status, doctor, restoration or repeated settings. off affects future prompts, not earlier conversation or rules the model has already seen. Headless command diagnostics go to stderr, leaving RPC stdout as JSONL.

## Diagnostics and limits

The Full indicator distinguishes preparation (`Full …`), one complete copy in recognized system request fields (`Full ×1`), missing rules (`Full !0`), duplicates (`Full !×N`), insufficient evidence (`Full ?`) and unavailable rules (`Full !rules`). New preparation, revive, branch/session changes and an unsupported or unobserved primary transport invalidate earlier success. Context is sampled once at the start of each primary turn. The request check closes when the assistant starts replying, or when the turn ends without a reply. Background context processing and requests after that point do not overwrite the result or add phantom requests. OMP does not identify the source of overlapping payloads within that window. While on, child warnings appear as `SDD !N` and `SDD ?N`; off hides the entire Ponytail footer, including these counters, but doctor/tool still show child issues. These are observations, **not proof of network delivery, model compliance or causal influence**.

`/ponytail doctor` and the read-only, argument-free `ponytail_diagnostics` tool use the same summary: availability, latest observation time/reason, package version, separate hook/context/request observations, misses, duplicates and one row per linked SDD agent. A confirmed launch with no observations remains unknown; another agent of the same role cannot hide it. Parent scope is its session plus directly confirmed SDD children; children see only themselves. No session/agent ID lookup is offered. Open an old session with resume to inspect its history. Role permissions remain authoritative; the tool is not a permissions bypass or an automatic prompt report. An explicit tool call/output can remain in ordinary OMP conversation history.

History stores only compact facts and opaque IDs in a private `ponytail-diagnostics/history.sqlite` directory inside the active profile resolved by OMP's injected native SDK (`omp.pi.getAgentDir()`), including the ordinary default HOME layout and configured profiles. The extension does not import or install an SDK package. Without a trustworthy profile or a persisted session, including `--no-session`, it stays in memory and doctor explains why. Storage failures preserve available in-process evidence through session switches and `/reload`, isolated by hashed profile/session/agent identities; no corrupt/foreign database is reset. Process memory is TTL-filtered and bounded to 10,000 facts; truncation is explicitly incomplete. Unsaved facts remain visible if disk access recovers, without automatic replay or duplicate writes. No prompt, request, task text, secret or raw error is stored there.

The rolling window is **168 hours UTC**; the exact boundary is excluded on every read. Physical cleanup occurs on open and at least hourly during activity, not while OMP is closed. No promise of physical erasure from filesystem journals/backups. Doctor labels seven-day totals as whole-session history, not the current branch; current agent results belong to this OMP run, survive `/reload`, and do not become current again after a process restart. UI refreshes on events and explicit reads, with bounded indexed history reads and no polling timer. Request observations include an explicit unknown when the transport hook was not observed; counts are not network request counts.

Recognized full payloads include Responses `instructions` plus native `input` system/developer strings or `input_text` blocks, Chat Completions system/developer messages, and Messages system text. Copies across Responses fields are added together. User text, tools and `additional_tools` never count. Responses history can contain custom calls, text/image/file tool outputs, replayed reasoning and compaction items. These never count as instructions. Partial, referenced, ambiguous or malformed requests remain unknown. Doctor reports a fixed reason such as `response-reference`, `invalid-tool-output`, `invalid-system-content` or `unsupported-input-item` without storing the offending value. Older history may still show `incomplete-payload`. Observers never replace the payload.

## Native package and differences

The manifest exposes omp.extensions and omp.skills. Markdown is the sole source of rules: one Full block, no level filtering. There are five skills, no Pi adapter, other platforms, gain, task-to-pr, telemetry, config or orchestration. Explicit report commands deliver the verified bundled skill body, not a /skill string; when busy they queue followUp rather than interrupting. Missing, conflicting or unreadable skills and rejected delivery are visible errors; foreign same-name rules are never substituted.

Do not connect the original Ponytail and this adaptation simultaneously: their skill and command names collide. This task does not install into a profile or publish the package.

## Superpowers compatibility and limits

Ponytail works without `@yarikmix/omp-superpowers`. When used together, Ponytail simplifies implementation, never accepted requirements or SDD: all five roles, approvals, independent reviews, checks, output contracts and round limits remain in force. ponytail-review provides criteria to assigned task/final reviewers, not a replacement report template; scoped re-review does not widen its scope. receiving-code-review is not supplied.

Reports remain in the current session and request read-only behavior even if arguments ask for fixes. This is not a security sandbox: tool permissions are unchanged, and no new agent is started. Explicit reports and mandatory reviews remain available with off. Host lifecycle is covered by the isolated real-CLI test below. Fresh-model behavioral acceptance remains a separate controller check: the local scripted transport proves delivery, not model judgment.

## Isolated host acceptance

The tests exercise the `omp` executable on `PATH` rather than checking version numbers. Only SDD scenarios need the installed `@yarikmix/omp-superpowers` package. Missing requirements, a wrong package name or failed behavior checks fail the test instead of skipping it. To run all scenarios with the default paths:

```sh
bun test tests/omp.test.ts
```

For another location, supply absolute paths:

```sh
OMP_BIN="/absolute/path/to/omp" \
SUPERPOWERS_DIR="$HOME/.omp/plugins/node_modules/@yarikmix/omp-superpowers" \
bun test tests/omp.test.ts
```

The test links packages only inside disposable HOME/config/XDG directories and cwd, with a clean environment and no copied credentials or history. A test-only in-process provider observes actual requests and supplies scripted tool calls; native discovery, commands, queues, task roles, autoload, branches and resume stay real. Five actual Superpowers roles are loaded without role overrides; fixture termination is not a review or implementation verdict. Temporary state is removed after each test. No build, network model or profile installation is required.
