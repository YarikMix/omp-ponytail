import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isAbsolute } from "node:path";
import { version } from "../package.json";
import { scopeFor, confirmedChildren, type AgentScope } from "./agents";
import { historyId, openHistory, type History, type HistorySnapshot } from "./history";
import type { Mode, Observation, Status } from "./evidence";

type Untimed<T> = T extends unknown ? Omit<T, "atMs" | "mode"> : never;

type CoverageMemory = { failed: Map<string, number>; overflowAtMs?: number };
const coverageKey = Symbol.for("ponytail.diagnostics.coverage.v1");
const processState = globalThis as typeof globalThis & { [coverageKey]?: CoverageMemory };
const coverage = processState[coverageKey] ??= { failed: new Map() };
const ttlMs = 168 * 3_600_000;
function coverageComplete(key: string, now: number): boolean {
 const at = coverage.failed.get(key);
 if (at !== undefined && at <= now - ttlMs) coverage.failed.delete(key);
 if (coverage.overflowAtMs !== undefined && coverage.overflowAtMs <= now - ttlMs) coverage.overflowAtMs = undefined;
 return !coverage.failed.has(key) && coverage.overflowAtMs === undefined;
}
function incompleteCoverage(key: string, now: number): void {
 for (const [id, at] of coverage.failed) if (at <= now - ttlMs) coverage.failed.delete(id);
 coverage.failed.set(key, now);
 if (coverage.failed.size > 10_000) {
  coverage.failed.delete(coverage.failed.keys().next().value!);
  coverage.overflowAtMs = now;
 }
}

export interface DiagnosticsSnapshot {
 version: string;
 mode: Mode;
 rulesAvailable: boolean;
 linkReason?: AgentScope["linkReason"];
 coverageComplete: boolean;
 history: HistorySnapshot;
}
const labels: Record<Status, string> = { pending: "Full …", verified: "Full ×1", missing: "Full !0", duplicate: "Full !×", unknown: "Full ?", "rules-error": "Full !rules", off: "off" };
function label(status: Status, observation?: Observation): string {
 if (status === "duplicate" && observation?.result.kind === "known") return `Full !×${observation.result.copies}`;
 return labels[status];
}
function attention(snapshot: DiagnosticsSnapshot): { problems: number; unknown: number } {
 let problems = 0, unknown = 0;
 for (const agent of snapshot.history.agents) {
  if (agent.coverage === "historical") continue;
  const status = agent.current.current.status;
  if (["missing", "duplicate", "rules-error"].includes(status)) problems++;
  else if (status === "unknown" || status === "pending") unknown++;
 }
 return { problems, unknown };
}
export function formatStatus(snapshot: DiagnosticsSnapshot): string | undefined {
 if (snapshot.mode === "off") return undefined;
 const parts: string[] = [];
 const current = snapshot.history.current.current;
 parts.push(label(current.status, current.observation));
 const { problems, unknown } = attention(snapshot);
 if (problems) parts.push(`SDD !${problems}`);
 if (unknown) parts.push(`SDD ?${unknown}`);
 return parts.length ? parts.join(" · ") : undefined;
}
export function formatDoctor(snapshot: DiagnosticsSnapshot): string {
 const { history } = snapshot;
 const current = history.current.current;
 const latest = current.observation;
 const lines = [
  `Ponytail: ${snapshot.mode === "full" ? "on" : "off"} · ${formatStatus(snapshot) ?? "off"} · ${snapshot.version}`,
  `Rules: ${snapshot.rulesAvailable ? "available" : "unavailable"}`,
  `Last observation: ${latest ? `${new Date(latest.atMs).toISOString()} ${latest.stage} ${label(current.status, latest)}` : "none in this OMP run"}`,
 ];
 if (latest?.result.kind === "unknown") lines.push(`Reason: ${latest.result.reason}`);
 lines.push(`Storage: ${history.availability}; ${history.complete ? "complete" : `incomplete (${history.reason ?? "unavailable"})`}`);
 if (snapshot.linkReason) lines.push(`Scope: ${snapshot.linkReason}`);
 if (!snapshot.coverageComplete) lines.push("SDD coverage: incomplete (unconfirmed launch)");
 const window = history.window;
 lines.push(`Session history · rolling 168 hours UTC (not current branch): hook=${window.counts.prepare + window.counts.revive}, insertions=${window.insertions}, context=${window.counts.context}, request=${window.counts.request}`);
 for (const stage of ["context", "request"] as const) {
  const counts = window.checks[stage];
  lines.push(`${stage}: known=${counts.known}, missing=${counts.missing}, duplicates=${counts.duplicates}, unknown=${counts.unknown}`);
  const observed = window.latest[stage];
  if (observed && (observed.stage === "context" || observed.stage === "request")) {
   const result = observed.result;
   lines.push(`${stage} last in session history: ${new Date(observed.atMs).toISOString()} ${result.kind === "known" ? `copies=${result.copies}` : result.reason}`);
  }
 }
 const priority = (status: Status) => {
  if (["missing", "duplicate", "rules-error"].includes(status)) return 0;
  if (status === "pending" || status === "unknown") return 1;
  return 2;
 };
 const agentState = (agent: HistorySnapshot["agents"][number]) => (agent.coverage === "historical" ? agent.window : agent.current).current;
 for (const agent of [...history.agents].sort((a, b) => priority(agentState(a).status) - priority(agentState(b).status))) {
  const state = agentState(agent);
  const time = state.observation ? new Date(state.observation.atMs).toISOString() : "no current observation";
  lines.push(`${agent.role} ${agent.agentId.slice(0, 8)}: ${label(state.status, state.observation)}; ${agent.coverage}; ${time}; history requests=${agent.window.counts.request}`);
 }
 lines.push("Checks observe context and recognized system request fields only; not network delivery, compliance or causal influence. Explicit tool output may remain in ordinary chat history.");
 return lines.join("\n");
}

export function createDiagnostics(state: () => { mode: Mode; rulesAvailable: boolean }, activeProfile: () => string | undefined) {
 let history: History | undefined;
 let scope: AgentScope | undefined;
 let scopeKey: string | undefined;
 function bind(ctx: ExtensionContext): { history: History; scope: AgentScope; key: string } {
  const next = scopeFor(ctx);
  // Профиль разрешает сам хост; даже несохранённые сессии имеют отдельный ID хоста.
  const profile = activeProfile();
  const nextKey = historyId(JSON.stringify([profile, next, ctx.sessionManager.getSessionId()]));
  if (scopeKey !== nextKey) {
   history?.close();
   history = openHistory(profile && isAbsolute(profile) ? profile : undefined, Date.now, ctx.sessionManager.getSessionId());
   scope = next;
   scopeKey = nextKey;
  }
  return { history: history!, scope: scope!, key: nextKey };
 }
 function record(ctx: ExtensionContext, observation: Untimed<Observation>) {
  const bound = bind(ctx);
  bound.history.record(bound.scope, { ...observation, atMs: Date.now(), mode: state().mode });
 }
 function snapshot(ctx: ExtensionContext): DiagnosticsSnapshot {
  const bound = bind(ctx);
  return { version, ...state(), linkReason: bound.scope.linkReason, coverageComplete: coverageComplete(bound.key, Date.now()), history: bound.history.snapshot(bound.scope) };
 }
 return {
  record,
  snapshot,
  status(ctx: ExtensionContext) {
   const value = snapshot(ctx);
   if (ctx.hasUI) ctx.ui.setStatus("ponytail", formatStatus(value));
   return value;
  },
  children(event: unknown, ctx: ExtensionContext) {
   const bound = bind(ctx);
   const children = confirmedChildren(event, ctx);
   if (!children.complete) incompleteCoverage(bound.key, Date.now());
   const observed = children.length ? bound.history.snapshot(bound.scope).agents : [];
   for (const child of children) {
    if (observed.some(agent => agent.agentId === historyId(child.scope.agentId) && agent.current.counts.spawn > 0)) continue;
    bound.history.record(child.scope, { atMs: Date.now(), mode: "full", stage: "spawn", result: { kind: "confirmed" } });
   }
  },
  close() { history?.close(); history = undefined; scope = undefined; scopeKey = undefined; },
 };
}
