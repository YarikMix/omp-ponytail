import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { historyId, type Role, type Scope } from "./history";

export interface HostContext {
 readonly agent: { readonly kind: string; readonly id: string; readonly name: string; readonly depth: number; readonly parentId?: string };
 readonly sessionManager: {
  getSessionFile(): string | undefined;
  getSessionId(): string;
  getHeader(): { readonly id: string; readonly parentSession?: string; readonly forkTrigger?: string } | null | undefined;
 };
}
export type LinkReason = "no-session" | "unconfirmed-parent";
export interface AgentScope extends Scope { readonly linkReason?: LinkReason }
export interface ChildLaunch { readonly scope: Scope }
export type ChildLaunches = ChildLaunch[] & { complete: boolean; reason?: "unconfirmed-launch" };
const roles: readonly Role[] = ["sdd-implementer", "sdd-escalation-implementer", "sdd-reviewer", "sdd-rereviewer", "sdd-final-reviewer"];
const runKey = Symbol.for("ponytail.diagnostics.run");
// Глобальное значение переживает /reload, но не перезапуск OMP.
const processState = globalThis as typeof globalThis & { [runKey]?: string };
const runId = processState[runKey] ??= randomUUID();
const agentId = (id: string) => historyId(`agent:${id}`);
const sessionId = (file: string) => historyId(`session:${file}`);

export function scopeFor(ctx: HostContext): AgentScope {
 const file = ctx.sessionManager.getSessionFile();
 const header = ctx.sessionManager.getHeader();
 const agent = ctx.agent;
 const role: Role = agent.kind === "main" ? "main" : roles.find(role => role === agent.name) ?? "other";
 const scope = { runId, agentId: agentId(agent.id), role };
 if (!file || !isAbsolute(file) || !header || header.id !== ctx.sessionManager.getSessionId()) return { ...scope, linkReason: "no-session" };
 if (agent.kind === "main") return { ...scope, sessionId: sessionId(file) };
 // Путь берём только из заголовка хоста как непрозрачный ключ; файл родителя не читаем.
 if (agent.depth === 1 && agent.parentId && header.forkTrigger === "task" && header.parentSession && isAbsolute(header.parentSession)) {
  const session = sessionId(header.parentSession);
  return { ...scope, sessionId: session, parent: { sessionId: session, agentId: agentId(agent.parentId) } };
 }
 return { ...scope, sessionId: sessionId(file), linkReason: "unconfirmed-parent" };
}

function object(value: unknown): value is Record<string, unknown> {
 return value !== null && typeof value === "object" && !Array.isArray(value);
}
function registryId(value: unknown): value is string {
 return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export function confirmedChildren(event: unknown, ctx: HostContext): ChildLaunches {
 const launches: ChildLaunches = Object.assign([], { complete: true });
 const incomplete = () => { launches.complete = false; launches.reason = "unconfirmed-launch"; };
 if (!object(event) || event.type !== "tool_result" || event.toolName !== "task") return launches;
 const owner = scopeFor(ctx);
 if (owner.role !== "main" || !owner.sessionId || owner.linkReason) { incomplete(); return launches; }
 const details = event.details;
 if (!object(details) || !Array.isArray(details.results)) { incomplete(); return launches; }
 const seen = new Map<string, Role>();
 const ambiguous = new Set<string>();
 function add(row: Record<string, unknown>): void {
  if (!registryId(row.id) || typeof row.agent !== "string") { incomplete(); return; }
  const role = roles.find(role => role === row.agent);
  if (!role) return;
  if (seen.has(row.id) && seen.get(row.id) !== role) { ambiguous.add(row.id); incomplete(); return; }
  seen.set(row.id, role);
 }
 const syncIds = new Set<string>();
 if (details.results.length > 256) incomplete();
 for (let index = 0; index < Math.min(details.results.length, 256); index++) {
  const row = details.results[index];
  if (!object(row) || typeof row.requests !== "number" || !Number.isSafeInteger(row.requests) || row.requests < 0) { incomplete(); continue; }
  if (registryId(row.id)) syncIds.add(row.id);
  if (row.requests > 0) add(row);
  else incomplete();
 }
 if (details.async !== undefined) {
  const async = details.async;
  if (!object(async) || async.type !== "task" || (async.state !== "running" && async.state !== "completed" && async.state !== "failed") || !registryId(async.jobId) || !Array.isArray(details.progress)) incomplete();
  else {
   const ids = async.jobIds === undefined ? [async.jobId] : async.jobIds;
   if (!Array.isArray(ids) || ids.length > 256 || !ids.every(registryId) || !ids.includes(async.jobId) || details.progress.length > 256) incomplete();
   else {
    const registered = new Set(ids);
    const matched = new Set<string>();
    for (const row of details.progress) {
     if (!object(row) || !registryId(row.id)) { incomplete(); continue; }
     if (!registered.has(row.id)) {
      if (!syncIds.has(row.id)) incomplete();
      continue;
     }
     // pending с jobId — принятый хостом запуск; один progress без регистрации им не является.
     matched.add(row.id);
     add(row);
    }
    if (matched.size !== registered.size) incomplete();
   }
  }
 } else if (Array.isArray(details.progress) && details.progress.length) incomplete();
 for (const [id, role] of seen) {
  if (ambiguous.has(id)) continue;
  launches.push({ scope: { sessionId: owner.sessionId, runId: owner.runId, agentId: agentId(id), role, parent: { sessionId: owner.sessionId, agentId: owner.agentId } } });
 }
 return launches;
}
