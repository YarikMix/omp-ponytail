import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { formatDoctor, formatStatus, type DiagnosticsSnapshot } from "../extensions/diagnostics";
import { scopeFor } from "../extensions/agents";
import { historyId, openHistory } from "../extensions/history";

const root = new URL("../", import.meta.url);
const names = ["ponytail", "ponytail-review", "ponytail-audit", "ponytail-debt", "ponytail-help"];
const temporary: string[] = [];
type Delivery = { deliverAs: "followUp" } | undefined;
type Command = { handler: (args: string, ctx: unknown) => Promise<void>; getArgumentCompletions: (prefix: string) => { value: string }[] };
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function host(options: { branch?: unknown[]; ui?: boolean; idle?: boolean; isolated?: boolean; profile?: string; mode?: "rpc" | "print"; prepareDelivery?: () => Promise<void> } = {}) {
 let base = root;
 if (options.isolated) {
  const dir = await mkdtemp(join(tmpdir(), "omp-ponytail-"));
  temporary.push(dir);
  await cp(new URL("extensions", root), join(dir, "extensions"), { recursive: true });
  await cp(new URL("skills", root), join(dir, "skills"), { recursive: true });
  await cp(new URL("package.json", root), join(dir, "package.json"));
  base = pathToFileURL(`${dir}/`);
 }
 const events = new Map<string, Function>();
 const tools = new Map<string, { approval: string; execute(...args: unknown[]): Promise<{ details: DiagnosticsSnapshot; content: { text: string }[] }> }>();
 const statusWrites: (string | undefined)[] = [];
 let effectivePrompt: string[] = [];
 let session: { id: string; file?: string } = { id: randomUUID() };
 const commands = new Map<string, Command>();
 const history: { type: string; customType: string; data: unknown }[] = [];
 const messages: { content: string; options: Delivery }[] = [];
 const notices: { text: string; type: string }[] = [];
 const statuses = new Map<string, string | undefined>();
 let branch = options.branch ?? [];
 let attempts = 0;
 let rejected = false;
 const ctx = {
  mode: options.mode ?? "print",
  hasUI: options.ui !== false,
  ui: { notify(text: string, type: string) { notices.push({ text, type }); }, setStatus(key: string, text: string | undefined) { statuses.set(key, text); statusWrites.push(text); } },
  agent: { kind: "main", id: "Main", name: "Main", depth: 0 },
  getSystemPrompt: () => effectivePrompt,
  sessionManager: { getBranch: () => branch, getSessionFile: (): string | undefined => session.file, getHeader: () => ({ id: session.id }), getSessionId: () => session.id },
  isIdle: () => options.idle !== false,
  skills: names.map(name => ({ name, description: "fixture", filePath: new URL(`skills/${name}/SKILL.md`, base).pathname, baseDir: new URL(`skills/${name}/`, base).pathname, source: "fixture" })),
 };
 const api = {
  pi: { getAgentDir: () => options.profile },
  on(name: string, handler: Function) { events.set(name, handler); },
  registerCommand(name: string, command: Command) { commands.set(name, command); },
  zod: { object: () => ({ strict() { return this; } }) },
  registerTool(tool: { name: string; approval: string; execute(...args: unknown[]): Promise<{ details: DiagnosticsSnapshot; content: { text: string }[] }> }) { tools.set(tool.name, tool); },
  appendEntry(customType: string, data: unknown) { const entry = { type: "custom", customType, data }; history.push(entry); branch = [...branch, entry]; },
  async sendUserMessage(content: string, delivery?: Delivery) { attempts++; if (rejected) throw new Error("delivery refused"); await options.prepareDelivery?.(); messages.push({ content, options: delivery }); },
 };
 // Изолированная копия расширения выбирается во время выполнения теста.
 const module = await import(new URL("extensions/ponytail.ts", base).href);
 module.default(api);
 return { ctx, history, messages, notices, statuses, statusWrites, commands, tools, base,
  attempts: () => attempts, reject() { rejected = true; }, branch(value: unknown[]) { branch = value; },
  session(id: string, file?: string) { session = { id, file }; },
  async reload() { await events.get("session_shutdown")?.({}, ctx); module.default(api); await events.get("session_start")?.({}, ctx); },
  async event(name: string, value: unknown = {}) { return await events.get(name)?.(value, ctx); },
  async startTurn() { await events.get("context")?.({}, ctx); await events.get("turn_start")?.({}, ctx); },
  async prompt(systemPrompt = ["foreign prefix"]) { effectivePrompt = (await events.get("before_agent_start")!({ systemPrompt, reason: "prompt" }, ctx))?.systemPrompt ?? systemPrompt; await events.get("agent_start")?.({}, ctx); return effectivePrompt; },
  async diagnostics(params = {}) { return await tools.get("ponytail_diagnostics")?.execute("test", params, undefined, undefined, ctx); },
  async command(args: string, name = "ponytail") { await commands.get(name)!.handler(args, ctx); },
 };
}

const off = [{ type: "custom", customType: "ponytail-mode", data: { mode: "off" } }];

// Эти проверки ловят ложный успех после revive, смены ветки и потери хука транспорта.
test("diagnostics observes requests without replacement and resets every preparation", async () => {
 const h = await host(); await h.event("session_start");
 expect(h.statuses.get("ponytail")).toContain("Full …");
 const rules = (await h.prompt())[1]; await h.startTurn();
 const payload = Object.freeze({ model: "native", input: [{ role: "developer", content: rules }] });
 let writes = h.statusWrites.length;
 expect(await h.event("before_provider_request", { payload })).toBeUndefined();
 expect(h.statusWrites.length - writes).toBe(1);
 expect(h.statuses.get("ponytail")).toContain("Full ×1");
 for (const [payload, status] of [[{ instructions: "lost" }, "Full !0"], [{ instructions: rules + rules }, "Full !×2"], [{ alien: rules }, "Full ?"]] as const) {
  await h.event("before_provider_request", { payload }); expect(h.statuses.get("ponytail")).toContain(status);
 }
 await h.event("before_provider_request", { payload });
 await h.event("before_agent_start", { systemPrompt: ["base", rules], reason: "revive" });
 expect(h.statuses.get("ponytail")).toContain("Full ?");
 await h.prompt(); await h.startTurn(); await h.event("agent_end");
 expect(h.statuses.get("ponytail")).toContain("Full ?");
 await h.event("before_provider_request", { payload }); await h.event("session_branch");
 expect(h.statuses.get("ponytail")).toContain("Full …");
 await h.command("off"); expect(h.statuses.get("ponytail")).toBeUndefined();
 await h.command("on"); expect(h.statuses.get("ponytail")).toContain("Full …");
});

test("doctor and read-only tool share scoped data without messages or mode entries", async () => {
 const h = await host(); await h.event("session_start");
 const rules = (await h.prompt())[1]; await h.startTurn();
 await h.event("before_provider_request", { payload: { instructions: rules } });
 const result = await h.diagnostics();
 expect(result?.details.mode).toBe("full"); expect(result?.details.history.current.current.status).toBe("verified");
 expect(result?.details.history.reason).toBe("no-session");
 expect(h.tools.get("ponytail_diagnostics").approval).toBe("read");
 await h.command("doctor");
 const text = h.notices.at(-1)!.text;
 expect(text).toBe(result.content[0].text);
 expect(text).toContain("168"); expect(text).toContain("context=1"); expect(text).toContain("request=1");
 expect(JSON.stringify(result)).not.toContain(rules);
 await expect(h.diagnostics({ sessionId: "other" })).rejects.toThrow();
 expect(h.history).toEqual([]); expect(h.messages).toEqual([]); expect(h.attempts()).toBe(0);
 await h.event("session_shutdown");
});

test("doctor and the tool explain malformed tool output without exposing the payload", async () => {
 const directory = await mkdtemp(join(tmpdir(), "ponytail-output-")); temporary.push(directory);
 const h = await host({ profile: directory }); h.session("output", join(directory, "session.jsonl"));
 await h.event("session_start"); const rules = (await h.prompt())[1]; await h.startTurn();
 const output = [{ type: "PRIVATE_MARKER" }];
 await h.event("before_provider_request", { payload: { model: "native", instructions: rules, input: [{ type: "function_call_output", call_id: "x", output }] } });
 await h.event("agent_end"); await h.command("doctor");
 expect(h.notices.at(-1)!.text).toContain("Reason: invalid-tool-output");
 await h.reload();
 const report = await h.diagnostics();
 expect(report.details.history.window.latest.request.result).toEqual({ kind: "unknown", reason: "invalid-tool-output" });
 expect(JSON.stringify(report)).not.toContain("PRIVATE_MARKER");
 await h.event("session_shutdown");
 expect((await readFile(join(directory, "ponytail-diagnostics/history.sqlite"))).includes(Buffer.from("PRIVATE_MARKER"))).toBe(false);
});

// Генерация заголовка во время ответа и обработка контекста перед agent_end не открывают ход.
test("a title request and a trailing context cannot replace the last primary request", async () => {
 const h = await host(); await h.event("session_start");
 const rules = (await h.prompt())[1];
 const primary = { payload: { instructions: rules } };
 await h.startTurn(); await h.event("message_start", { message: { role: "user" } });
 await h.event("before_provider_request", primary);
 await h.event("message_start", { message: { role: "assistant" } });
 await h.event("context"); await h.event("before_provider_request", { payload: { instructions: "title" } });
 expect((await h.diagnostics()).details.history.current.current.status).toBe("verified");
 await h.event("turn_end");
 await h.startTurn(); await h.event("before_provider_request", primary);
 await h.event("message_start", { message: { role: "assistant" } });
 await h.event("turn_end"); await h.event("context"); await h.event("agent_end");
 await h.command("doctor");
 expect(h.statuses.get("ponytail")).toContain("Full ×1");
 expect(h.notices.at(-1)!.text).toContain("context=2, request=2");
 expect((await h.diagnostics()).details.history.window.checks.request).toEqual({ known: 2, missing: 0, duplicates: 0, unknown: 0 });
});

test("a real continuation without a payload invalidates success once, even with later side traffic", async () => {
 const h = await host(); await h.event("session_start");
 const rules = (await h.prompt())[1];
 const primary = { payload: { instructions: rules } };
 await h.startTurn(); await h.event("before_provider_request", primary); await h.event("turn_end");
 await h.startTurn();
 expect(h.statuses.get("ponytail")).toContain("Full …");
 await h.event("message_start", { message: { role: "assistant" } });
 await h.event("context"); await h.event("before_provider_request", primary);
 await h.event("turn_end"); await h.event("agent_end");
 const summary = (await h.diagnostics()).details.history.window;
 expect(summary.checks.request).toEqual({ known: 1, missing: 0, duplicates: 0, unknown: 1 });
 expect(summary.latest.request?.result).toEqual({ kind: "unknown", reason: "transport-unobserved" });
 expect(h.statuses.get("ponytail")).toContain("Full ?");
});

test.each([["missing", "Full !0"], ["duplicate", "Full !×2"]])("trailing context preserves a real %s failure", async (kind, marker) => {
 const h = await host(); await h.event("session_start");
 const rules = (await h.prompt())[1];
 await h.startTurn(); await h.event("before_provider_request", { payload: { instructions: kind === "duplicate" ? rules + rules : "" } });
 await h.event("context"); await h.event("agent_end");
 expect(h.statuses.get("ponytail")).toContain(marker);
 expect((await h.diagnostics()).details.history.window.counts.request).toBe(1);
});

// Фоновый запрос после agent_end не относится к завершившемуся основному циклу.
test("idle side context and missing duplicate payloads cannot replace primary evidence", async () => {
 const h = await host(); await h.event("session_start");
 const rules = (await h.prompt())[1]; await h.startTurn();
 await h.event("before_provider_request", { payload: { instructions: rules } }); await h.event("agent_end");
 const before = (await h.diagnostics()).details.history.current;
 const writes = h.statusWrites.length;
 for (const payload of [{ instructions: "" }, { instructions: rules + rules }, { alien: rules }]) {
  await h.event("context"); await h.event("before_provider_request", { payload });
 }
 expect(h.statusWrites).toHaveLength(writes);
 expect(h.statuses.get("ponytail")).toContain("Full ×1");
 expect((await h.diagnostics()).details.history.current).toEqual(before);
 await h.prompt(); await h.startTurn();
 await h.event("before_provider_request", { payload: { alien: rules } }); await h.event("agent_end");
 expect(h.statuses.get("ponytail")).toContain("Full ?");
});

test("memory child warnings survive A B A and reload while off hides the entire footer", async () => {
 const directory = await mkdtemp(join(tmpdir(), "ponytail-unavailable-")); temporary.push(directory);
 const h = await host({ profile: join(directory, "missing-profile") });
 h.session("A", join(directory, "A.jsonl")); await h.event("session_start");
 const launch = { type: "tool_result", toolName: "task", details: { results: [{ id: "Silent", agent: "sdd-implementer", requests: 1 }] } };
 await h.event("tool_result", launch);
 expect(h.statuses.get("ponytail")).toContain("SDD ?1");
 expect((await h.diagnostics()).details.history.availability).toBe("memory");
 expect((await h.diagnostics()).details.history.complete).toBe(false);
 await h.event("tool_result", { type: "tool_result", toolName: "task", details: { results: [{ id: "Unconfirmed", agent: "sdd-reviewer", requests: 0 }] } });
 expect((await h.diagnostics()).details.coverageComplete).toBe(false);
 h.session("B", join(directory, "B.jsonl")); await h.event("session_switch");
 expect((await h.diagnostics()).details.history.agents).toEqual([]);
 h.session("A", join(directory, "A.jsonl")); await h.event("session_switch");
 expect(h.statuses.get("ponytail")).toContain("SDD ?1");
 expect((await h.diagnostics()).details.coverageComplete).toBe(false);
 await h.reload(); expect(h.statuses.get("ponytail")).toContain("SDD ?1");
 expect((await h.diagnostics()).details.coverageComplete).toBe(false);
 await h.event("tool_result", launch);
 const current = (await h.diagnostics()).details.history.agents;
 expect(current).toHaveLength(1); expect(current[0].current.counts.spawn).toBe(1);
 await h.command("off"); expect(h.statuses.get("ponytail")).toBeUndefined();
 expect((await h.diagnostics()).details.history.agents[0].coverage).toBe("no-observations");
 await h.command("doctor"); expect(h.notices.at(-1)!.text).toContain("sdd-implementer");
});

test("doctor displays historical child results and times without reviving footer warnings", async () => {
 const directory = await mkdtemp(join(tmpdir(), "ponytail-historical-")); temporary.push(directory);
 const h = await host({ profile: directory }); h.session("resumed", join(directory, "session.jsonl"));
 const scope = scopeFor(h.ctx);
 const old = openHistory(directory, Date.now);
 const atMs = Date.now() - 1000;
 try {
  old.snapshot({ ...scope, runId: "previous-process" });
  for (const [id, copies] of [["good", 1], ["missing", 0]] as const) {
   old.record({ ...scope, runId: "previous-process", agentId: id, role: "sdd-implementer", parent: { sessionId: scope.sessionId!, agentId: scope.agentId } }, { atMs, mode: "full", stage: "request", result: { kind: "known", copies } });
  }
 } finally { old.close(); }
 await h.event("session_start"); await h.command("doctor");
 const text = h.notices.at(-1)!.text;
 const missing = `sdd-implementer ${historyId("missing").slice(0, 8)}: Full !0; historical; ${new Date(atMs).toISOString()}`;
 const good = `sdd-implementer ${historyId("good").slice(0, 8)}: Full ×1; historical; ${new Date(atMs).toISOString()}`;
 expect(text).toContain(missing); expect(text).toContain(good);
 expect(text.indexOf(missing)).toBeLessThan(text.indexOf(good));
 expect(h.statuses.get("ponytail")).not.toContain("SDD");
 await h.event("session_shutdown");
});

for (const read of ["doctor", "status", "tool"] as const) test(`explicit ${read} refreshes idle child evidence in the footer`, async () => {
 const directory = await mkdtemp(join(tmpdir(), "ponytail-idle-child-")); temporary.push(directory);
 const h = await host({ profile: directory }); h.session("idle", join(directory, "session.jsonl"));
 await h.event("session_start");
 await h.event("tool_result", { type: "tool_result", toolName: "task", details: { results: [{ id: "Child", agent: "sdd-implementer", requests: 1 }] } });
 expect(h.statuses.get("ponytail")).toContain("SDD ?1");
 const scope = scopeFor(h.ctx);
 const child = openHistory(directory, Date.now);
 try {
  for (const [copies, warning] of [[0, true], [1, false]] as const) {
   child.record({ ...scope, agentId: historyId("agent:Child"), role: "sdd-implementer", parent: { sessionId: scope.sessionId!, agentId: scope.agentId } }, { atMs: Date.now(), mode: "full", stage: "request", result: { kind: "known", copies } });
   if (read === "tool") {
    const result = await h.diagnostics();
    expect(h.statuses.get("ponytail")).toBe(formatStatus(result.details));
    expect(result.content[0].text).toContain(warning ? "SDD !1" : "history requests=2");
   } else {
    await h.command(read);
    if (warning) expect(h.notices.at(-1)!.text).toContain("SDD !1");
    else expect(h.notices.at(-1)!.text).not.toContain("SDD !");
   }
   if (warning) expect(h.statuses.get("ponytail")).toContain("SDD !1");
   else expect(h.statuses.get("ponytail")).not.toContain("SDD");
  }
 } finally { child.close(); await h.event("session_shutdown"); }
});

test("unsaved sessions remain separate and recover only their own volatile history", async () => {
 const h = await host(); h.session("volatile-A"); await h.event("session_start");
 const rules = (await h.prompt())[1]; await h.startTurn();
 await h.event("before_provider_request", { payload: { instructions: rules } }); await h.event("agent_end");
 h.session("volatile-B"); await h.event("session_switch");
 expect((await h.diagnostics()).details.history.window.counts.request).toBe(0);
 h.session("volatile-A"); await h.event("session_switch");
 expect((await h.diagnostics()).details.history.window.counts.request).toBe(1);
});

test("off hides child problem and unknown counters without hiding doctor evidence", async () => {
 const h = await host(); await h.event("session_start");
 const snapshot = (await h.diagnostics()).details;
 const unknown = structuredClone(snapshot.history.current);
 const missing = structuredClone(unknown);
 missing.current = { status: "missing", observation: { stage: "request", atMs: Date.now(), mode: "full", result: { kind: "known", copies: 0 } } };
 snapshot.history.agents = [{ agentId: "a", role: "sdd-implementer", coverage: "observed", window: missing, current: missing }, { agentId: "b", role: "sdd-reviewer", coverage: "no-observations", window: unknown, current: unknown }];
 snapshot.mode = "off";
 expect(formatStatus(snapshot)).toBeUndefined();
 expect(formatDoctor(snapshot)).toContain("sdd-implementer"); expect(formatDoctor(snapshot)).toContain("Full !0");
 expect(formatDoctor(snapshot)).toContain("no-observations");
});

test("mode changes and restoration never inflate actual preparation hook counts", async () => {
 const h = await host({ branch: off }); await h.event("session_start");
 expect((await h.diagnostics()).details.history.window.counts.prepare).toBe(0);
 await h.command("on"); await h.command("off");
 expect((await h.diagnostics()).details.history.window.counts.prepare).toBe(0);
 await h.prompt();
 expect((await h.diagnostics()).details.history.window.counts.prepare).toBe(1);
});

test("diagnostics displays rules errors instead of an unconditional active indicator", async () => {
 const h = await host({ isolated: true }); await rm(new URL("skills/ponytail/SKILL.md", h.base));
 await h.event("session_start");
 expect(h.statuses.get("ponytail")).toContain("Full !rules");
 expect((await h.diagnostics())?.details.rulesAvailable).toBe(false);
});

test("a role skill allowlist does not disable the extension-owned general rules", async () => {
 const h = await host(); h.ctx.skills = [];
 await h.event("session_start");
 expect((await h.prompt())[1]).toContain("# Ponytail");
 expect(h.notices.filter(n => n.type === "error")).toEqual([]);
 await h.command("", "ponytail-review");
 expect(h.messages).toEqual([]);
 expect(h.notices.some(n => n.type === "error")).toBe(true);
});

test("new session adds one canonical block and preserves other prompt blocks", async () => {
 const h = await host(); await h.event("session_start");
 const prompt = await h.prompt();
 expect(prompt[0]).toBe("foreign prefix"); expect(prompt).toHaveLength(2);
 expect(prompt[1]).toContain("# Ponytail"); expect(prompt[1]).not.toContain("description:");
 expect(await h.prompt(prompt)).toEqual(prompt);
 expect([...h.statuses.values()].some(Boolean)).toBe(true);
 await h.command("off");
 expect(await h.prompt(prompt)).toEqual(["foreign prefix"]);
 expect([...h.statuses.values()].some(Boolean)).toBe(false);
 await h.command("on"); expect(await h.prompt()).toEqual(prompt);
 expect(h.history.map(e => e.data)).toEqual([{ mode: "off" }, { mode: "full" }]);
});

test("instances and selected branches remain independent across all restoration events", async () => {
 const a = await host({ branch: off }); const b = await host();
 for (const name of ["session_start", "session_switch", "session_tree", "session_branch"]) {
  await a.event(name); await b.event(name);
  expect(await a.prompt()).toEqual(["foreign prefix"]); expect(await b.prompt()).toHaveLength(2);
 }
 a.branch([]); await a.event("session_switch"); expect(await a.prompt()).toHaveLength(2);
 b.branch(off); await b.event("session_tree"); expect(await b.prompt()).toHaveLength(1);
 expect(a.history).toEqual([]); expect(b.history).toEqual([]);
});

test("management commands report without model calls or redundant history", async () => {
 const h = await host(); await h.event("session_start");
 for (const args of ["on", "", "status", "wat", "off extra"]) await h.command(args);
 expect(h.history).toEqual([]);
 expect(h.notices.some(n => n.text.includes("on"))).toBe(true);
 expect(h.notices.some(n => n.text.includes("/ponytail"))).toBe(true);
 await h.command("off"); await h.command("off"); await h.command("status");
 expect(h.history).toHaveLength(1); expect(h.attempts()).toBe(0);
 expect(h.commands.get("ponytail")!.getArgumentCompletions("").map((v: { value: string }) => v.value)).toEqual(["on", "off", "status", "doctor"]);
 expect(h.commands.get("ponytail")!.getArgumentCompletions("o").map((v: { value: string }) => v.value)).toEqual(["on", "off"]);
});

test("headless management remains observable and never calls UI or model", async () => {
 const h = await host({ ui: false });
 h.ctx.ui.notify = () => { throw new Error("UI unavailable"); }; h.ctx.ui.setStatus = () => { throw new Error("UI unavailable"); };
 const output: string[] = [];
 const original = console.error;
 try {
  console.error = message => { output.push(String(message)); };
  await h.event("session_start"); await h.command("status"); await h.command("off"); await h.command("invalid");
 } finally { console.error = original; }
 expect(output.some(line => line.includes("on"))).toBe(true);
 expect(output.some(line => line.includes("off"))).toBe(true);
 expect(output.some(line => line.includes("/ponytail"))).toBe(true);
 expect(await h.prompt()).toEqual(["foreign prefix"]); expect(h.attempts()).toBe(0);
});

test("headless RPC reports diagnostics without corrupting JSONL stdout", async () => {
 const h = await host({ ui: false, mode: "rpc" });
 const output: string[] = [];
 const info = console.info, error = console.error;
 try {
  console.info = () => { throw new Error("RPC stdout must contain JSONL only"); };
  console.error = message => { output.push(String(message)); };
  await h.event("session_start"); await h.command("status"); await h.command("off"); await h.command("invalid");
 } finally { console.info = info; console.error = error; }
 expect(output[0]).toContain("Ponytail: on");
 expect(output[1]).toContain("Ponytail: off");
 expect(output[2]).toContain("doctor");
 expect(h.attempts()).toBe(0);
});

for (const name of names.slice(1)) for (const idle of [true, false]) for (const enabled of [true, false]) {
 test(`${name} delivers its actual body and exact arguments once while ${enabled ? "on" : "off"} (${idle ? "idle" : "busy"})`, async () => {
  const h = await host({ branch: enabled ? [] : off, idle }); await h.event("session_start");
  const args = "src/edge.ts --fix-now ARGUMENT_SENTINEL";
  await h.command(args, name);
  expect(h.messages).toHaveLength(1);
  const { content, options } = h.messages[0];
  const raw = await readFile(new URL(`skills/${name}/SKILL.md`, root), "utf8");
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  expect(content).toContain(body); expect(content.split(args)).toHaveLength(2);
  expect(content).not.toContain("description:"); expect(content).not.toContain(`/skill:${name}`);
  expect(options).toEqual({ deliverAs: "followUp" });
  expect(await h.prompt()).toHaveLength(enabled ? 2 : 1); expect(h.history).toEqual([]);
 });
}

test("a report prepared while idle remains a follow-up when another turn starts", async () => {
 const preparing = Promise.withResolvers<void>();
 const release = Promise.withResolvers<void>();
 const h = await host({ prepareDelivery: async () => { preparing.resolve(); await release.promise; } });
 await h.event("session_start");
 expect(h.ctx.isIdle()).toBe(true);
 const pending = h.command("RACE_SCOPE", "ponytail-review");
 await preparing.promise;
 h.ctx.isIdle = () => false;
 release.resolve();
 await pending;
 expect(h.messages).toHaveLength(1);
 expect(h.messages[0].options).toEqual({ deliverAs: "followUp" });
 expect(h.messages[0].content).toContain("RACE_SCOPE");
 expect(h.attempts()).toBe(1);
});

test("rejected delivery is surfaced without a second attempt", async () => {
 const h = await host(); await h.event("session_start"); h.reject();
 await h.command("", "ponytail-review");
 expect(h.attempts()).toBe(1); expect(h.messages).toEqual([]);
 expect(h.notices.some(n => n.type === "error" && n.text.includes("delivery refused"))).toBe(true);
});

for (const collision of [false, true]) test(`${collision ? "foreign" : "missing"} same-name skill cannot supply instructions`, async () => {
 const h = await host(); await h.event("session_start");
 h.ctx.skills = h.ctx.skills.filter(s => s.name !== "ponytail-review");
 if (collision) h.ctx.skills.push({ name: "ponytail-review", description: "foreign", filePath: "/foreign/SKILL.md", baseDir: "/foreign", source: "foreign" });
 await h.command("", "ponytail-review");
 expect(h.attempts()).toBe(0); expect(h.notices.some(n => n.type === "error")).toBe(true);
});

test("missing canonical rules report an error without fallback or model request", async () => {
 const h = await host({ isolated: true });
 await rm(new URL("skills/ponytail/SKILL.md", h.base));
 await h.event("session_start");
 expect(await h.prompt()).toEqual(["foreign prefix"]);
 expect(h.notices.some(n => n.type === "error")).toBe(true); expect(h.attempts()).toBe(0);
});

test("foreign canonical skill never becomes active rules", async () => {
 const h = await host(); h.ctx.skills[0].filePath = "/foreign/SKILL.md";
 await h.event("session_start"); expect(await h.prompt()).toEqual(["foreign prefix"]);
 expect(h.notices.some(n => n.type === "error")).toBe(true);
});

test("one-shot missing file and malformed document do not send a fallback", async () => {
 const h = await host({ isolated: true }); await h.event("session_start");
 await rm(new URL("skills/ponytail-audit/SKILL.md", h.base));
 await writeFile(new URL("skills/ponytail-debt/SKILL.md", h.base), "not a skill");
 await h.command("", "ponytail-audit"); await h.command("", "ponytail-debt");
 expect(h.attempts()).toBe(0); expect(h.notices.filter(n => n.type === "error")).toHaveLength(2);
});
