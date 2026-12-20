---
name: ponytail-review
description: Use when reviewing a specified change, diff, commit or PR, or when assigned the task-reviewer or final-reviewer role.
license: MIT
---

# Ponytail Review

Read and report only. Never edit files, even when arguments ask for immediate fixes. Answer in the user's language.

## Criteria

Review the named change. With no target, use uncommitted changes, otherwise the last commit. Read the diff and connected code: affected callers, callees, tests, fixtures, configuration and docs. Trace input, storage and output. Use LSP for semantic relationships when available and permitted, otherwise permitted search. Establish expected load from the repository and state assumptions.

Check in order: correctness, safety and data loss, real load and races, meaningful tests for risky logic, speed, then unnecessary code. At every threshold check just below, exactly at and just above, against the actual rule, not only ticket examples. Include empty and zero inputs, final elements, rounding and time zones where relevant. Trace changed signatures and return values through all consumers.

Look for repeated work, unbounded state, per-item queries, quadratic paths and process-local state that should be shared. Prefer deletion, existing helpers and platform facilities to extra layers. Split mixed responsibilities, not long functions merely for length. Large slowdowns are findings; small speedups are suggestions.

Each finding needs a reproducible input or situation, precise location, consequence and smallest complete fix. Verify the caller and assumptions before reporting. No concrete case means no finding. A shortcut: or legacy ponytail: marker is a documented decision only within its stated limit; requirements still apply. No taste-based findings or vague worries.

## Role contract comes first

When assigned a review role or structured schema, use these criteria only. Preserve its scope, independence, tools, mandatory rubrics, verdict, last line (including Mergeable when required) and round limit. A task reviewer stays within the assigned package. A scoped re-review checks only assigned findings and does not broaden scope or auto-load unrelated guidance. Do not adopt the standalone format below in SDD. Do not change ownership of receiving-code-review.

## Standalone report

Only without a role-specific contract: briefly describe the change, then numbered findings grouped as Must fix, Should fix, Nice to have (omit empty groups). For each: location, what happens, a concrete failure, smallest fix, consequence of leaving it. End with a verdict and important unverified work. If clean, say what was checked and that no findings were found; do not invent findings.
