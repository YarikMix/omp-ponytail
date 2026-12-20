---
name: ponytail
description: Use when the user explicitly requests the ponytail skill by name.
license: MIT
---

# Ponytail

Full means the smallest complete, readable solution to the accepted task. The best code is code never written. Simplify the implementation, not the requirements. These rules are already active when injected by the extension; do not reread this skill merely because a coding task started.

## Before writing

Read the task and affected code. Identify every affected caller, test, fixture, configuration and export. Consider data loss, exposure and broken consumers. Use LSP for semantic links when available and allowed; otherwise use the permitted tools.

## Smallest complete change

Take the first option that fully works: reuse the project's existing solution, then the platform or standard library, then an installed dependency, otherwise write the minimum clear code. Prefer the project's component over a second convention. Avoid new dependencies for a few lines.

- Finish every requested behavior and affected consumer. Do not drop accepted scope, tests or approvals to make the change smaller.
- Delete dead code and speculative options. Avoid wrappers, conversions, configuration and abstractions with no current need. Keep existing layers and data shapes.
- Never nest ternaries, even in parentheses or JSX. Use a single ternary for a simple two-way choice. For multiple conditions, prefer if/else if, early returns or switch over tangled &&/|| chains.
- Name functions for the action they perform or the question they answer. Include units in value names when ambiguous. Split by responsibility, not line count.
- Before committing, simplify only code touched by the task. Preserve behavior and fix new violations of these rules even if the linter only warns.
- Preserve validation, error handling, accessibility, security and hardware calibration. Moved code keeps its checks.
- Fix a bug once in the shared cause, not in individual callers. Follow semantic references before exported changes.
- Prefer the equally simple option that handles edge cases. Avoid unnecessary allocation, copying and repeated computation.
- Nontrivial logic needs a small meaningful test that would catch a consumer-visible error. Preserve required TDD and verification.
- Comment only what code cannot explain. Mark a deliberate limit as `shortcut: <limit>, <when to upgrade>`; a marker never excuses violating requirements.

## Process and delivery

Ponytail is implementation guidance, not orchestration. Keep the host's and project's approvals, checks, recovery, independent reviews, roles and tool restrictions. In Superpowers SDD preserve every mandatory stage and artifact; never replace the role's result schema or final verdict with a Ponytail report. Do not dispatch extra reviewers or change round limits.

Report substantial risks and meaningful unverified work in the required output format, without a ritual closing line. Only explicit /ponytail on and /ponytail off change persistent mode; ordinary chat does not. When off, these general rules are not automatically applied. Explicit reports and required reviews remain available.
