# @yarikmix/omp-ponytail

Private native OMP package, version 5.4.0-omp.1. TypeScript runs directly; no build or runtime dependencies. Target host: OMP 19.8.4. The host API is imported as a TypeScript type only and is not installed by this package.

Adapted from [DietrichGebert/ponytail v5.4.0](https://github.com/DietrichGebert/ponytail/tree/4b36f09c2754e7663f93afe1ee8b79b684e59356), exact SHA 4b36f09c2754e7663f93afe1ee8b79b684e59356, by DietrichGebert. Full upstream MIT is in LICENSE.

## Commands

| Command | Effect |
| --- | --- |
| /ponytail on | Enable Full in this branch |
| /ponytail off | Disable general rules in this branch |
| /ponytail status or /ponytail | Show on/off; no model request |
| /ponytail-review [target] | Read-only diff review; default uncommitted, otherwise last commit |
| /ponytail-audit [scope] | Read-only ranked audit |
| /ponytail-debt [scope or marker] | Read-only shortcut/legacy ponytail ledger |
| /ponytail-help | Command and state reference |

Only explicit on/off changes state. Unknown or extra control arguments show usage. New sessions and new subagents default on. Restored sessions use the last valid custom ponytail-mode entry in the selected branch (full/off; legacy lite/ultra mean on). No history entry is written for status, restoration or repeated settings. off affects future prompts, not earlier conversation or rules the model has already seen. The indicator is present only when instructions are active; headless diagnostics go to stderr, leaving RPC stdout as JSONL.

## Native package and differences

The manifest exposes omp.extensions and omp.skills. Markdown is the sole source of rules: one Full block, no level filtering. There are five skills, no Pi adapter, other platforms, gain, task-to-pr, telemetry, config or orchestration. Explicit report commands deliver the verified bundled skill body, not a /skill string; when busy they queue followUp rather than interrupting. Missing, conflicting or unreadable skills and rejected delivery are visible errors; foreign same-name rules are never substituted.

Do not connect the original Ponytail and this adaptation simultaneously: their skill and command names collide. This task does not install into a profile or publish the package.

## Superpowers compatibility and limits

Designed for @yarikmix/omp-superpowers 7.1.0-omp.3 without depending on it. Ponytail simplifies implementation, never accepted requirements or SDD: all five roles, approvals, independent reviews, checks, output contracts and round limits remain in force. ponytail-review provides criteria to assigned task/final reviewers, not a replacement report template; scoped re-review does not widen its scope. receiving-code-review is not supplied.

Reports remain in the current session and request read-only behavior even if arguments ask for fixes. This is not a security sandbox: tool permissions are unchanged, and no new agent is started. Explicit reports and mandatory reviews remain available with off. Host lifecycle is covered by the isolated real-CLI test below. Fresh-model behavioral acceptance remains a separate controller check: the local scripted transport proves delivery, not model judgment.

## Isolated host acceptance

Requires exactly OMP 19.8.4 and the read-only installed source of `@yarikmix/omp-superpowers` 7.1.0-omp.3. Missing artifacts and version mismatches fail, never skip. With these versions on PATH and in the default installed-plugin location:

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
