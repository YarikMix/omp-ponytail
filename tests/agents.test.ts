import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as agents from "../extensions/agents";
import { historyId, openHistory } from "../extensions/history";

const rootFile = "/synthetic/parent.jsonl";
const role = "sdd-implementer";
function context(file = rootFile, id = "Main", parent?: string, name = role) {
 return {
  agent: { kind: parent ? "sub" : "main", id, parentId: parent ? "Main" : undefined, name: parent ? name : "main", depth: parent ? 1 : 0 },
  sessionManager: {
   getSessionFile: (): string | undefined => file,
   getSessionId: () => "host-session",
   getHeader: (): { type: string; id: string; parentSession?: string; forkTrigger?: string } => ({ type: "session", id: "host-session", parentSession: parent, forkTrigger: parent ? "task" : undefined }),
  },
 };
}
const event = (details: unknown, extra = {}) => ({ type: "tool_result", toolName: "task", isError: false, details, ...extra });
const pending = (id: string, agent = role) => ({ id, agent, status: "pending", requests: 0 });
const asyncDetails = (ids: string[]) => ({ results: [], progress: ids.map(id => pending(id)), async: { type: "task", state: "running", jobId: ids[0], jobIds: ids } });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("SDD keys join independently observed children to their real parent, never another session", () => {
 const main = agents.scopeFor(context());
 const child = agents.scopeFor(context("/synthetic/child.jsonl", "Worker", rootFile));
 const other = agents.scopeFor(context("/synthetic/other.jsonl"));
 const launches = agents.confirmedChildren(event(asyncDetails(["Worker", "Peer"])), context());
 expect(main.sessionId).toBeDefined();
 expect(child.sessionId).toBe(main.sessionId);
 expect(child.parent).toEqual({ sessionId: main.sessionId!, agentId: main.agentId });
 expect(launches.map(l => l.scope.agentId)).toContain(child.agentId);
 expect(launches[0].scope.role).toBe(role);
 expect(other.sessionId).not.toBe(main.sessionId);
 expect(agents.confirmedChildren(event(asyncDetails(["Worker"])), context("/synthetic/other.jsonl"))[0].scope.sessionId).not.toBe(child.sessionId);
 expect(JSON.stringify({ main, child, launches })).not.toContain("/synthetic");
 expect(JSON.stringify({ main, child, launches })).not.toContain("Worker");
});

test("SDD ignores text and spawn intentions, marks unsupported metadata incomplete without fictional children", () => {
 for (const rejected of [
  { type: "before_subagent_spawn", agent: role, id: "Worker" },
  event(undefined, { content: [{ type: "text", text: 'started Worker sdd-implementer parentId=Main' }] }),
  event({ results: [], totalDurationMs: 0 }, { isError: true }),
 ]) expect(agents.confirmedChildren(rejected, context())).toHaveLength(0);
 const unsupported = agents.confirmedChildren(event({ novel: true }), context());
 expect(unsupported.complete).toBe(false);
 const denied = agents.confirmedChildren(event(asyncDetails(["Worker"])), context("/synthetic/child.jsonl", "Child", rootFile));
 expect(denied).toHaveLength(0);
 expect(denied.complete).toBe(false);
});

test("SDD accepts only registered async jobs, handles partial scheduling and duplicate metadata", () => {
 const details = asyncDetails(["Worker", "Peer"]);
 details.progress.push(pending("Unscheduled"), pending("Worker"));
 const launches = agents.confirmedChildren(event(details), context());
 expect(launches).toHaveLength(2);
 expect(launches.complete).toBe(false);
 const noIds = agents.confirmedChildren(event({ results: [], progress: [pending("Worker")] }), context());
 expect(noIds).toHaveLength(0);
 expect(noIds.complete).toBe(false);
 const invalid = agents.confirmedChildren(event({ ...details, async: { ...details.async, jobIds: ["Worker", "Unknown"] } }), context());
 expect(invalid).toHaveLength(1);
 expect(invalid.complete).toBe(false);
});

test("SDD rejects unknown async states rather than confirming unsupported launch metadata", () => {
 const details = asyncDetails(["Worker"]);
 const launches = agents.confirmedChildren(event({ ...details, async: { ...details.async, state: "novel-state" } }), context());
 expect(launches).toHaveLength(0);
 expect(launches.complete).toBe(false);
});

test("SDD sync results prove an executed request, not prestart failures or role names alone", () => {
 const result = agents.confirmedChildren(event({ results: [
  { id: "Started", agent: role, exitCode: 1, requests: 1 },
  { id: "Refused", agent: role, exitCode: 1, requests: 0 },
  { id: "Uncertain", agent: role, exitCode: 0, requests: 0 },
  { id: "Other", agent: "arbitrary-private-role", exitCode: 0, requests: 1 },
 ] }), context());
 expect(result).toHaveLength(1);
 expect(result.complete).toBe(false);
 expect(result[0].scope.agentId).toBe(agents.scopeFor(context("/synthetic/child.jsonl", "Started", rootFile)).agentId);
 expect(JSON.stringify(result)).not.toContain("arbitrary-private-role");
});

test("SDD zero-request failures leave coverage incomplete when start cannot be proven", () => {
 const launches = agents.confirmedChildren(event({ results: [{ id: "Uncertain", agent: role, exitCode: 1, requests: 0 }] }), context());
 expect(launches).toHaveLength(0);
 expect(launches.complete).toBe(false);
});

test("SDD unconfirmed headers and unsaved sessions never acquire a guessed parent", () => {
 const ctx = context("/synthetic/child.jsonl", "Worker", rootFile);
 for (const forkTrigger of [undefined, "linked", "fork"]) {
  ctx.sessionManager.getHeader = () => ({ type: "session", id: "host-session", parentSession: rootFile, forkTrigger });
  const scope = agents.scopeFor(ctx);
  expect(scope.parent).toBeUndefined();
  expect(scope.linkReason).toBe("unconfirmed-parent");
 }
 const memory = context();
 memory.sessionManager.getSessionFile = () => undefined;
 const scope = agents.scopeFor(memory);
 expect(scope.sessionId).toBeUndefined();
 expect(scope.linkReason).toBe("no-session");
 expect(agents.confirmedChildren(event(asyncDetails(["Worker"])), memory)).toHaveLength(0);
});

test("SDD spawn and child events commute; same-role peers, new answers, reload and cold run remain independent", () => {
 const dir = mkdtempSync(join(tmpdir(), "ponytail-agents-")); dirs.push(dir);
 const parent = agents.scopeFor(context());
 const launches = agents.confirmedChildren(event(asyncDetails(["Silent", "Observed"])), context());
 const child = agents.scopeFor(context("/synthetic/child.jsonl", "Observed", rootFile));
 const h = openHistory(dir, () => 1000);
 const c = openHistory(dir, () => 1000);
 try {
  h.snapshot(parent);
  c.record(child, { atMs: 1000, mode: "full", stage: "request", result: { kind: "known", copies: 0 } });
  for (const launch of launches) h.record(launch.scope, { atMs: 1000, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
  const snapshot = h.snapshot(parent);
  expect(snapshot.agents.find(a => a.agentId === historyId(child.agentId))?.current.current.status).toBe("missing");
  expect(snapshot.agents.find(a => a.agentId !== historyId(child.agentId))?.coverage).toBe("no-observations");
  c.record(child, { atMs: 1000, mode: "full", stage: "request", result: { kind: "known", copies: 1 } });
  expect(h.snapshot(parent).agents.find(a => a.agentId === historyId(child.agentId))?.current.current.status).toBe("verified");
  c.record(child, { atMs: 1000, mode: "full", stage: "request", result: { kind: "unknown", reason: "transport-unobserved" } });
  expect(h.snapshot(parent).agents.find(a => a.agentId === historyId(child.agentId))?.current.current.status).toBe("unknown");
  expect(agents.scopeFor(context()).runId).toBe(parent.runId);
  const cold = openHistory(dir, () => 1000);
  try { expect(cold.snapshot({ ...parent, runId: "another-host-process" }).agents.every(a => a.coverage === "historical")).toBe(true); }
  finally { cold.close(); }
 } finally { h.close(); c.close(); }
});
