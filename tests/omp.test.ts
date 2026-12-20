import { afterEach, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Frame = { type: string; id?: string; success?: boolean; error?: string; method?: string; key?: string; text?: string; message?: string; data?: Record<string, unknown>; payload?: { id: string; status?: string; event?: { type: string } }; [key: string]: unknown };
const root = fileURLToPath(new URL("../", import.meta.url));
const omp = process.env.OMP_BIN ? resolve(process.env.OMP_BIN) : Bun.which("omp");
const superpowers = resolve(process.env.SUPERPOWERS_DIR ?? join(homedir(), ".omp/plugins/node_modules/@yarikmix/omp-superpowers"));
const devHost = process.env.PONYTAIL_TEST_HOST === "dev";
if (process.env.PONYTAIL_TEST_HOST && !devHost) throw new Error("Unknown PONYTAIL_TEST_HOST");
const names = ["ponytail", "ponytail-review", "ponytail-audit", "ponytail-debt", "ponytail-help"];
const temporary: string[] = [];
const clients: Client[] = [];
afterEach(async () => {
 const outcomes = await Promise.allSettled(clients.splice(0).map(c => c.close()));
 await Promise.all(temporary.splice(0).map(p => rm(p, { recursive: true, force: true })));
 for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
});

class Client {
 frames: Frame[] = [];
 stderr = "";
 private changed = Promise.withResolvers<void>();
 private serial = 0;
 private readonly output: Promise<void>;
 private readonly errors: Promise<void>;
 constructor(readonly child: Subprocess<"pipe", "pipe", "pipe">, readonly profile: Profile) {
  clients.push(this);
  this.output = this.consume();
  this.errors = new Response(child.stderr).text().then(text => { this.stderr = text; });
 }
 private async consume() {
  let pending = "";
  const decoder = new TextDecoder();
  for await (const chunk of this.child.stdout) {
   pending += decoder.decode(chunk, { stream: true });
   const lines = pending.split("\n"); pending = lines.pop()!;
   for (const line of lines) {
    if (!line.trim()) continue;
    try { this.frames.push(JSON.parse(line)); }
    catch { this.frames.push({ type: "non_rpc", message: line }); }
   }
   this.changed.resolve(); this.changed = Promise.withResolvers<void>();
  }
  pending += decoder.decode();
  if (pending.trim()) this.frames.push({ type: "non_rpc", message: pending });
  this.changed.resolve();
 }
 async wait(predicate: (frame: Frame) => boolean, from = 0) {
  const deadline = Promise.withResolvers<never>();
  // Это срок отказа внешнего процесса, не задержка для синхронизации теста.
  const timer = setTimeout(() => deadline.reject(new Error(`RPC timeout: ${JSON.stringify(this.frames.slice(-8))}\n${this.stderr}`)), 15000);
  try {
   while (true) {
    const found = this.frames.slice(from).find(predicate);
    if (found) return found;
    if (this.child.exitCode !== null) throw new Error(`OMP exited ${this.child.exitCode}: ${this.stderr}\n${JSON.stringify(this.frames.slice(-8))}`);
    await Promise.race([this.changed.promise, this.child.exited, deadline.promise]);
   }
  } finally { clearTimeout(timer); }
 }
 async command(type: string, values: Record<string, unknown> = {}) {
  const id = String(++this.serial);
  this.child.stdin.write(`${JSON.stringify({ type, id, ...values })}\n`);
  const reply = await this.wait(f => f.type === "response" && f.id === id);
  if (!reply.success) throw new Error(`${type}: ${JSON.stringify(reply)}`);
  return reply;
 }
 async prompt(message: string) {
  const reply = await this.command("prompt", { message });
  if (reply.data?.agentInvoked !== false) await this.wait(f => f.type === "prompt_result" && f.id === reply.id);
  return reply;
 }
 async close() {
  if (this.child.exitCode === null) {
   this.child.stdin.end();
   const deadline = setTimeout(() => this.child.kill(), 3000);
   try { await this.child.exited; } finally { clearTimeout(deadline); }
  }
  await Promise.all([this.output, this.errors]);
  expect(this.child.exitCode, this.stderr).toBe(0);
  expect(this.frames.filter(f => f.type === "extension_error")).toEqual([]);
  expect(this.frames.filter(f => f.type === "non_rpc")).toEqual([]);
  expect(this.frames.filter(f => f.method === "notify" && String(f.message).includes("Ponytail:") && f.level === "error")).toEqual([]);
  expect(this.stderr).not.toContain("Missing or conflicting skill: ponytail");
 }
}

type Profile = { home: string; cwd: string; agent: string; env: Record<string, string>; observations: string };
async function run(profile: Profile, args: string[]) {
 if (!omp) throw new Error("OMP 19.8.4 not found; set absolute OMP_BIN");
 const proc = Bun.spawn([omp, ...args], { cwd: profile.cwd, env: profile.env, stdout: "pipe", stderr: "pipe" });
 const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
 if (exit !== 0) throw new Error(`${args.join(" ")}: exit ${exit}\n${stdout}\n${stderr}`);
 return stdout;
}
async function profile(withSuperpowers = false, withPackage = false, silentChild = false, defaultProfile = false) {
 const dir = await mkdtemp(join(tmpdir(), "ponytail-real-omp-")); temporary.push(dir);
 const home = join(dir, "home"), cwd = join(dir, "work"), config = join(home, ".omp"), agent = join(config, "agent");
 await Promise.all([mkdir(agent, { recursive: true }), mkdir(cwd)]);
 const observations = join(dir, "observations.jsonl"); await writeFile(observations, "");
 const env: Record<string, string> = { HOME: home, PATH: `${dirname(omp ?? "/missing/omp")}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, PI_CONFIG_DIR: config, PI_CODING_AGENT_DIR: agent, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_CACHE_HOME: join(home, ".cache"), TMPDIR: dir, PONYTAIL_OBSERVATIONS: observations, NO_COLOR: "1", TERM: "dumb" };
 if (defaultProfile) for (const key of ["PI_CONFIG_DIR", "PI_CODING_AGENT_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) delete env[key];
 const p = { home, cwd, agent, env, observations };
 expect((await run(p, ["--version"])).trim()).toBe(devHost ? "omp/19.8.6" : "omp/19.8.4");
 await writeFile(join(agent, "config.yml"), "offline: true\nmodelRoles:\n  default: ponytail-fixture/scripted\n  task: ponytail-fixture/scripted\n  slow: ponytail-fixture/scripted\nadvisor:\n  enabled: false\ntask:\n  prewalk: false\n  batch: true\n");
 if (withSuperpowers) {
  const manifest = JSON.parse(await readFile(join(superpowers, "package.json"), "utf8"));
  expect(manifest.version).toBe(devHost ? "7.1.0-omp.4" : "7.1.0-omp.3");
  await run(p, ["plugin", "link", superpowers]);
 }
 if (withPackage) {
  let packageRoot = root;
  if (silentChild) {
   packageRoot = join(dir, "package"); await mkdir(packageRoot);
   for (const path of ["extensions", "skills", "package.json"]) await cp(join(root, path), join(packageRoot, path), { recursive: true });
   const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
   manifest.omp.extensions = ["./silent.ts"];
   await writeFile(join(packageRoot, "package.json"), JSON.stringify(manifest));
   // Только тестовая копия имитирует незагрузившийся наблюдатель у реально запущенного агента.
   await writeFile(join(packageRoot, "silent.ts"), `import ponytail from "./extensions/ponytail";
export default function(api) { ponytail(new Proxy(api, { get(target, key) {
 if (key === "on") return (event, handler) => target.on(event, (value, ctx) => ctx.agent.id === "Silent" ? undefined : handler(value, ctx));
 const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
} })); }`);
  }
  await run(p, ["plugin", "link", packageRoot]);
 }
 return p;
}
async function launch(p: Profile, resume?: string, headless = false, noSession = false) {
 if (!omp) throw new Error("OMP 19.8.4 not found");
 const c = new Client(Bun.spawn([omp, "--mode", "rpc", ...(headless ? ["--no-ui"] : []), ...(noSession ? ["--no-session"] : []), "--model", "ponytail-fixture/scripted", "-e", join(root, "tests/fixtures/observe.ts"), ...(resume ? ["--resume", resume] : [])], { cwd: p.cwd, env: p.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" }), p);
 await c.wait(f => f.type === "ready"); await c.command("get_state");
 return c;
}
async function observations(p: Profile) {
 return (await readFile(p.observations, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

test("negative control: a clean real OMP has no Ponytail skill or command", async () => {
 const p = await profile(); const c = await launch(p);
 const commands = await c.command("get_available_commands");
 expect(JSON.stringify(commands.data)).not.toContain("ponytail");
 expect((await observations(p)).filter(o => o.type === "session")[0].skills).not.toContain("ponytail");
}, 30000);

test("native package discovery delivers all five separate skills and commands", async () => {
 const p = await profile(false, true); const c = await launch(p);
 const commands = await c.command("get_available_commands");
 for (const name of names) expect(JSON.stringify(commands.data)).toContain(name);
 expect((await observations(p)).filter(o => o.type === "session")[0].skills.filter((n: string) => n.startsWith("ponytail")).sort()).toEqual([...names].sort());
 await c.prompt("standalone probe");
 const request = (await observations(p)).filter(o => o.type === "request").at(-1);
 expect(JSON.stringify(request.context.systemPrompt)).toContain("# Ponytail");
}, 30000);

test("diagnostics headless RPC keeps commands out of JSONL stdout", async () => {
 const p = await profile(false, true); const c = await launch(p, undefined, true);
 for (const message of ["/ponytail status", "/ponytail doctor", "/ponytail off", "/ponytail nonsense"]) await c.prompt(message);
 expect((await observations(p)).filter(o => o.type === "request")).toEqual([]);
 await c.close();
 expect(c.stderr).toContain("Ponytail: on"); expect(c.stderr).toContain("Ponytail: off"); expect(c.stderr).toContain("Usage:");
 expect(c.stderr).toContain("rolling 168 hours");
}, 30000);

async function diagnosticTool(c: Client) {
 await c.prompt('FIXTURE {"calls":[{"name":"ponytail_diagnostics","arguments":{}}]}');
 const result = (await observations(c.profile)).filter(o => o.type === "tool-result" && o.name === "ponytail_diagnostics").at(-1);
 expect(result, "tool returns the current session summary").toBeDefined();
 return result.details;
}

test("diagnostics native provider hook proves lost duplicate unknown and leaves payload untouched", async () => {
 const p = await profile(false, true); const c = await launch(p);
 for (const [payload, marker] of [["native", "Full ×1"], ["mixed", "Full ×1"], ["lost", "Full !0"], ["duplicate", "Full !×2"], ["partial", "Full ?"], ["unsupported", "Full ?"], ["unobserved", "Full ?"]]) {
  const start = c.frames.length;
  await c.prompt(`FIXTURE ${JSON.stringify({ payload })}`);
  expect(c.frames.slice(start).filter(f => f.method === "setStatus" && f.statusKey === "ponytail").at(-1)?.statusText).toContain(marker);
 }
 const observed = await observations(p);
 const firstEnd = observed.findIndex(o => o.type === "lifecycle" && o.event === "agent_end");
 const firstLoop = observed.slice(0, firstEnd + 1).filter(o => ["lifecycle", "context", "request", "payload"].includes(o.type));
 expect(firstLoop.map(o => o.event ?? o.type)).toEqual(["before_agent_start", "agent_start", "context", "request", "payload", "agent_end"]);
 const payloads = observed.filter(o => o.type === "payload");
 expect(payloads).toHaveLength(6);
 expect(payloads.every(o => o.unchanged && !o.replacement)).toBe(true);
 expect(payloads[0].payload.input.some((item: { role: string }) => item.role === "developer")).toBe(true);
 const before = observed.filter(o => o.type === "request").length;
 await c.prompt("/ponytail doctor"); await c.prompt("/ponytail status");
 const doctor = c.frames.filter(f => f.method === "notify" && String(f.message).includes("Session history")).at(-1);
 expect(doctor).toBeDefined(); console.info(`DIAGNOSTICS_REPORT\n${doctor!.message}`);
 expect((await observations(p)).filter(o => o.type === "request")).toHaveLength(before);
 const summary = await diagnosticTool(c);
 expect(summary.mode).toBe("full"); expect(summary.history.window.checks.request.missing).toBe(1);
 expect(summary.history.window.checks.request.duplicates).toBe(1);
 expect(summary.history.window.checks.request.unknown).toBeGreaterThanOrEqual(3);
 const entries = (await c.command("get_entries")).data!.entries as { customType?: string }[];
 expect(entries.filter(e => e.customType === "ponytail-mode")).toEqual([]);
 const database = await readFile(join(p.env.PI_CODING_AGENT_DIR, "ponytail-diagnostics/history.sqlite"));
 for (const marker of ["# Ponytail", "FOREIGN_EXTENSION_SENTINEL", "FIXTURE", '"developer"']) expect(database.includes(Buffer.from(marker))).toBe(false);
}, 30000);

test("diagnostics clean HOME uses the native default profile on disk and resumes history", async () => {
 const p = await profile(false, true, false, true); const c = await launch(p);
 expect(p.env.PI_CODING_AGENT_DIR).toBeUndefined(); expect(p.env.PI_CONFIG_DIR).toBeUndefined();
 await c.prompt('FIXTURE {"payload":"native"}');
 const summary = await diagnosticTool(c);
 expect(summary.history.availability).toBe("disk"); expect(summary.history.complete).toBe(true);
 expect(summary.history.window.checks.request.known).toBeGreaterThan(0);
 const path = join(p.agent, "ponytail-diagnostics/history.sqlite");
 expect((await readFile(path)).length).toBeGreaterThan(0);
 const file = String((await c.command("get_state")).data!.sessionFile);
 await c.close(); const resumed = await launch(p, file);
 const restored = await diagnosticTool(resumed);
 expect(restored.history.availability).toBe("disk");
 expect(restored.history.window.checks.request.known).toBe(summary.history.window.checks.request.known);
 expect(restored.history.current.checks.request.known).toBe(0);
}, 30000);

test("diagnostics no-session uses memory without creating profile history", async () => {
 const p = await profile(false, true); const c = await launch(p, undefined, false, true);
 await c.prompt('FIXTURE {"payload":"native"}');
 const summary = await diagnosticTool(c);
 expect(summary.history.availability).toBe("memory"); expect(summary.history.reason).toBe("no-session");
 expect(summary.history.complete).toBe(false);
 await expect(readFile(join(p.env.PI_CODING_AGENT_DIR, "ponytail-diagnostics/history.sqlite"))).rejects.toHaveProperty("code", "ENOENT");
}, 30000);

test("diagnostics live roles remain distinct and another session cannot read them", async () => {
 const p = await profile(true, true, true); const a = await launch(p); const b = await launch(p);
 const roles = ["sdd-implementer", "sdd-escalation-implementer", "sdd-reviewer", "sdd-rereviewer", "sdd-final-reviewer"];
 const calls = roles.map((agent, index) => ({ name: "task", arguments: { name: `Diag${index}`, agent, task: `FIXTURE ${JSON.stringify({ payload: index === 0 ? "lost" : "native", calls: [{ name: "yield", arguments: { error: "Synthetic diagnostic observation" } }] })}`, solutionSpace: "Observe only; no project work." } }));
 const start = a.frames.length;
 await a.prompt(`FIXTURE ${JSON.stringify({ calls })}`); await a.wait(f => f.type === "session_settled", start);
 const summary = await diagnosticTool(a);
 expect(summary.history.agents.map((agent: { role: string }) => agent.role).sort()).toEqual([...roles].sort());
 expect(summary.history.agents.find((agent: { role: string }) => agent.role === "sdd-implementer").current.checks.request.missing).toBeGreaterThan(0);
 expect(summary.history.agents.filter((agent: { current: { checks: { request: { known: number } } } }) => agent.current.checks.request.known > 0)).toHaveLength(5);
 expect(summary.history.agents.filter((agent: { current: { current: { status: string } } }) => agent.current.current.status === "verified")).toHaveLength(4);
 const other = await diagnosticTool(b); expect(other.history.agents).toEqual([]);
 expect(a.frames.some(f => f.method === "setStatus" && String(f.statusText).includes("SDD !1"))).toBe(true);
 const silentStart = a.frames.length;
 await a.prompt(`FIXTURE ${JSON.stringify({ calls: [{ name: "task", arguments: { name: "Silent", agent: "sdd-implementer", task: 'FIXTURE {"calls":[{"name":"yield","arguments":{"error":"Synthetic silent observer"}}]}', solutionSpace: "Observe only." } }] })}`);
 await a.wait(f => f.type === "session_settled", silentStart);
 const withSilent = await diagnosticTool(a);
 expect(withSilent.history.agents).toHaveLength(6);
 const silent = withSilent.history.agents.filter((agent: { coverage: string }) => agent.coverage === "no-observations");
 expect(silent).toHaveLength(1); expect(silent[0].current.current.status).toBe("unknown");
 expect(a.frames.slice(silentStart).some(f => f.method === "setStatus" && String(f.statusText).includes("SDD ?1"))).toBe(true);
 expect((await diagnosticTool(b)).history.agents).toEqual([]);
 const beforeDenied = (await observations(p)).length;
 await b.prompt('FIXTURE {"calls":[{"name":"ponytail_diagnostics","arguments":{"sessionId":"foreign","agentId":"Diag0"}}]}');
 const denied = (await observations(p)).slice(beforeDenied).find(o => o.type === "tool-result" && o.name === "ponytail_diagnostics");
 // Хост нормализует аргументы по пустой схеме; произвольные ID всё равно не дают чужую область.
 expect(denied).toBeDefined();
 expect(denied.details.history.agents).toEqual([]);
 expect(JSON.stringify(denied.details)).not.toContain("sdd-implementer");
 const file = String((await a.command("get_state")).data!.sessionFile);
 await a.close(); const resumed = await launch(p, file);
 const restored = await diagnosticTool(resumed);
 expect(restored.history.agents).toHaveLength(6);
 expect(restored.history.agents.every((agent: { coverage: string }) => agent.coverage === "historical")).toBe(true);
 expect(restored.history.current.current.status).not.toBe("verified");
 expect((await diagnosticTool(b)).history.agents).toEqual([]);
}, 60000);

function ruleCount(prompt: string | string[]) {
 return (JSON.stringify(prompt).match(/# Ponytail\\n/g) ?? []).length;
}
async function checkPrompt(c: Client, enabled: boolean) {
 await c.prompt("observe current branch");
 const request = (await observations(c.profile)).filter(o => o.type === "request").at(-1);
 expect(ruleCount(request.context.systemPrompt)).toBe(enabled ? 1 : 0);
 expect(JSON.stringify(request.context.systemPrompt).split("FOREIGN_EXTENSION_SENTINEL")).toHaveLength(2);
 return request;
}

test("standalone commands deliver bodies once, queue without abort, and preserve branch history", async () => {
 const p = await profile(false, true); const c = await launch(p);
 const active = await checkPrompt(c, true);
 await c.prompt("/reload");
 expect((await checkPrompt(c, true)).context.systemPrompt).toEqual(active.context.systemPrompt);
 await c.prompt("/reload tree");
 expect((await checkPrompt(c, true)).context.systemPrompt).toEqual(active.context.systemPrompt);
 const initial = (await c.command("get_entries")).data!.entries as { id: string; type: string; customType?: string; data?: { mode: string }; message?: { role: string } }[];
 const anchor = initial.filter(e => e.type === "message" && e.message?.role === "assistant").at(-1)!.id;
 const before = (await observations(p)).filter(o => o.type === "request").length;
 for (const command of ["/ponytail status", "/ponytail", "/ponytail nonsense", "/ponytail off extra", "/ponytail on"]) await c.prompt(command);
 expect((await observations(p)).filter(o => o.type === "request")).toHaveLength(before);
 await c.prompt("/ponytail off"); await c.prompt("/ponytail off");
 const inactive = await checkPrompt(c, false);
 expect(inactive.context.systemPrompt).toEqual(active.context.systemPrompt.filter((block: string) => !block.startsWith("# Ponytail\n")));
 const entries = (await c.command("get_entries")).data!.entries as typeof initial;
 expect(entries.filter(e => e.customType === "ponytail-mode").map(e => e.data)).toEqual([{ mode: "off" }]);
 const offLeaf = entries.at(-1)!.id;
 for (const [name, args, heading] of [["ponytail-review", "staged --fix-now", "# Ponytail Review"], ["ponytail-debt", "src", "# Ponytail Debt"], ["ponytail-help", "", "# Ponytail Help"]]) {
  const start = (await observations(p)).filter(o => o.type === "request").length;
  await c.prompt(`/${name} ${args}`);
  const requests = (await observations(p)).filter(o => o.type === "request").slice(start);
  expect(requests).toHaveLength(1);
  const messages = JSON.stringify(requests[0].context.messages);
  expect(messages).toContain(heading); expect(messages).not.toContain(`/skill:${name}`);
  const last = requests[0].context.messages.at(-1);
  const content = JSON.stringify(last);
  if (args) expect(content.split(args)).toHaveLength(2);
  expect(content).toContain("Do not edit files");
  const body = (await readFile(join(root, "skills", name, "SKILL.md"), "utf8")).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  expect(content.split(JSON.stringify(body).slice(1, -1))).toHaveLength(2);
 }
 const index = c.frames.length;
 await c.command("prompt", { message: 'FIXTURE {"hold":true}' });
 await c.wait(f => f.type === "agent_start", index);
 await c.command("prompt", { message: "/ponytail-audit src" });
 await writeFile(`${p.observations}.release`, "release");
 await c.wait(f => f.type === "session_settled", index);
 const queued = (await observations(p)).filter(o => o.type === "request").slice(-2);
 expect(queued).toHaveLength(2);
 expect(JSON.stringify(queued[1].context.messages.at(-1))).toContain("# Ponytail Audit");
 const auditMessage = JSON.stringify(queued[1].context.messages.at(-1));
 expect(auditMessage.split("User arguments (scope, not permission to write):\\nsrc")).toHaveLength(2);
 expect(c.frames.slice(index).some(f => f.type === "message_end" && JSON.stringify(f).includes('"stopReason":"aborted"'))).toBe(false);
 await c.prompt("/reload"); await checkPrompt(c, false);
 await c.prompt("/reload tree"); await checkPrompt(c, false);
 await c.command("navigate_tree", { entryId: anchor }); await checkPrompt(c, true);
 await c.prompt("/ponytail off"); await checkPrompt(c, false);
 await c.command("navigate_tree", { entryId: offLeaf }); await checkPrompt(c, false);
 await c.command("fork", { entryId: offLeaf }); await checkPrompt(c, false);
 await c.prompt("/ponytail on"); await checkPrompt(c, true);
 await c.command("fork"); await checkPrompt(c, true);
 const state = (await c.command("get_state")).data!;
 await c.close();
 const resumed = await launch(p, String(state.sessionFile)); await checkPrompt(resumed, true);
 await resumed.prompt("/ponytail off"); await checkPrompt(resumed, false);
 const file = String((await resumed.command("get_state")).data!.sessionFile);
 await resumed.close();
 const offResume = await launch(p, file); await checkPrompt(offResume, false);
 await offResume.command("new_session"); await checkPrompt(offResume, true);
 expect((await observations(p)).filter(o => o.type === "tool" && ["write", "edit", "bash"].includes(o.name))).toEqual([]);
 expect(c.frames.some(f => f.method === "setStatus" && f.statusKey === "ponytail" && String(f.statusText).includes("Full …"))).toBe(true);
 expect(c.frames.some(f => f.method === "setStatus" && f.statusKey === "ponytail" && f.statusText === undefined)).toBe(true);
 expect(c.frames.some(f => f.method === "notify" && JSON.stringify(f).includes("Ponytail: off"))).toBe(true);
}, 60000);

test("SDD installed Superpowers loads five unmodified roles through the real task tool", async () => {
 const p = await profile(true, true); const c = await launch(p);
 await c.prompt("/ponytail off"); await checkPrompt(c, false);
 const roles = ["sdd-implementer", "sdd-escalation-implementer", "sdd-reviewer", "sdd-final-reviewer", "sdd-rereviewer"];
 const calls = roles.map((agent, index) => ({ name: "task", arguments: { name: `Probe${index}`, agent, task: `FIXTURE ${JSON.stringify({ hold: agent === "sdd-implementer", calls: [{ name: "yield", arguments: agent === "sdd-implementer" ? { data: { observation: "transport only, not an implementation verdict" } } : { error: "Fixture ends after observing the real role; no work assigned" } }] })}`, solutionSpace: "Observe the loaded role only; do not read or change project files." } }));
 await c.command("set_subagent_subscription", { level: "events" });
 const start = c.frames.length;
 const submission = await c.command("prompt", { message: `FIXTURE ${JSON.stringify({ calls })}` });
 await c.wait(f => f.type === "subagent_event" && f.payload?.id === "Probe0" && f.payload.event?.type === "turn_start", start);
 await c.command("steer_subagent", { subagentId: "Probe0", message: "/ponytail off" });
 await writeFile(`${p.observations}.release`, "release");
 await c.wait(f => f.type === "prompt_result" && f.id === submission.id, start);
 await c.wait(f => f.type === "session_settled", start);
 const observed = await observations(p);
 const children = observed.filter(o => o.type === "context" && o.agent.kind === "sub");
 expect([...new Set(children.map(o => o.agent.name))].sort()).toEqual([...roles].sort());
 const reviewBody = (await readFile(join(root, "skills/ponytail-review/SKILL.md"), "utf8")).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
 for (const role of roles) {
  const child = children.find(o => o.agent.name === role)!;
  const request = observed.find(o => o.type === "request" && o.sessionId === child.sessionId);
  expect(request, `actual provider request for ${role}`).toBeDefined();
  expect(ruleCount(request.context.systemPrompt), role).toBe(1);
  const messages = JSON.stringify(request.context.messages);
  expect(messages.split(JSON.stringify(reviewBody).slice(1, -1))).toHaveLength(["sdd-reviewer", "sdd-final-reviewer"].includes(role) ? 2 : 1);
  const roleBody = (await readFile(join(superpowers, "agents", `${role}.md`), "utf8")).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  expect(request.context.systemPrompt.join("\n")).toContain(roleBody);
  if (["sdd-reviewer", "sdd-rereviewer"].includes(role)) {
   const tools = request.context.tools.map((tool: { name: string }) => tool.name);
   for (const name of ["write", "edit", "bash"]) expect(tools).not.toContain(name);
  }
 }
 expect(children.find(o => o.agent.name === "sdd-implementer")!.skills).toContain("ponytail");
 expect(children.find(o => o.agent.name === "sdd-escalation-implementer")!.skills).toContain("ponytail");
 expect(observed.filter(o => o.type === "tool" && ["write", "edit", "bash"].includes(o.name))).toEqual([]);
 const implementer = children.find(o => o.agent.name === "sdd-implementer")!;
 const sessionFile = String((await c.command("get_state")).data!.sessionFile);
 await c.close();
 const resumed = await launch(p, sessionFile);
 await resumed.command("set_subagent_subscription", { level: "events" });
 const resumeStart = (await observations(p)).length;
 const frameStart = resumed.frames.length;
 await resumed.prompt(`FIXTURE ${JSON.stringify({ calls: [{ name: "write", arguments: { path: `agent://${implementer.agent.id}`, content: 'FIXTURE {"calls":[{"name":"yield","arguments":{"data":{"observation":"restored"}}}]}' } }] })}`);
 await resumed.wait(f => f.type === "subagent_lifecycle" && f.payload?.id === implementer.agent.id && f.payload.status !== "started", frameStart);
 const restored = (await observations(p)).slice(resumeStart).filter(o => o.type === "context" && o.agent.id === implementer.agent.id);
 const diagnostic = JSON.stringify(resumed.frames.filter(f => f.type === "tool_execution_end" || f.type === "extension_error"));
 expect(restored.length, diagnostic).toBeGreaterThan(0);
 expect(restored.every(o => ruleCount(o.systemPrompt) === 0)).toBe(true);
 const restoredRequests = (await observations(p)).slice(resumeStart).filter(o => o.type === "request" && restored.some(ctx => ctx.sessionId === o.sessionId));
 expect(restoredRequests.length).toBeGreaterThan(0);
 expect(restoredRequests.every(o => ruleCount(o.context.systemPrompt) === 0)).toBe(true);
 await checkPrompt(resumed, false);
 const sessions = observed.filter(o => o.type === "session");
 const parent = sessions.find(o => o.agent.kind === "main")!;
 const results = observed.filter(o => o.type === "tool-result" && o.name === "task");
 expect(results).toHaveLength(5);
 expect(results.every(o => o.launchCoverage)).toBe(true);
 const resumedSessions = (await observations(p)).slice(resumeStart).filter(o => o.type === "session");
 const resumedParent = resumedSessions.find(o => o.agent.kind === "main") ?? (await observations(p)).filter(o => o.type === "session" && o.agent.kind === "main").at(-1)!;
 const resumedChild = resumedSessions.find(o => o.agent.id === implementer.agent.id)!;
 expect(resumedChild, "cold-restored child identity").toBeDefined();
 expect(resumedChild.scope.sessionId).toBe(resumedParent.scope.sessionId);
 expect(resumedChild.scope.agentId).toBe(sessions.find(o => o.agent.id === implementer.agent.id)!.scope.agentId);
 expect(resumedChild.scope.runId).not.toBe(parent.scope.runId);
 expect(parent.scope?.sessionId).toBeDefined();
 for (const child of sessions.filter(o => o.agent.kind === "sub")) {
  expect(child.header.parentSession).toBe(parent.sessionFile);
  expect(child.header.forkTrigger).toBe("task");
  expect(child.scope?.sessionId).toBe(parent.scope.sessionId);
  expect(child.scope.runId).toBe(parent.scope.runId);
  expect(child.scope?.parent).toEqual({ sessionId: parent.scope.sessionId, agentId: parent.scope.agentId });
  expect(results.flatMap(o => o.launches ?? []).some((launch: { scope: { agentId: string } }) => launch.scope.agentId === child.scope?.agentId)).toBe(true);
 }
}, 60000);

test("SDD native batch registrations keep same-role peers and reject a batch before start", async () => {
 const p = await profile(true, true);
 const a = await launch(p); const b = await launch(p);
 const task = 'FIXTURE {"calls":[{"name":"yield","arguments":{"error":"Synthetic probe only"}}]}';
 const tasks = ["TwinA", "TwinB"].map(name => ({ name, agent: "sdd-implementer", task, solutionSpace: "Observe only; no project work." }));
 for (const c of [a, b]) {
  const start = c.frames.length;
  await c.prompt(`FIXTURE ${JSON.stringify({ calls: [{ name: "task", arguments: { context: "Synthetic local batch", tasks } }] })}`);
  await c.wait(f => f.type === "session_settled", start);
 }
 const observed = await observations(p);
 const parents = observed.filter(o => o.type === "session" && o.agent.kind === "main");
 const batches = observed.filter(o => o.type === "tool-result" && o.name === "task");
 expect(batches).toHaveLength(2);
 expect(parents).toHaveLength(2);
 expect(parents[0].scope.sessionId).not.toBe(parents[1].scope.sessionId);
 for (const batch of batches) {
  expect(batch.details.async, JSON.stringify(batch)).toBeDefined();
  expect(batch.details.async.jobIds).toHaveLength(2);
  expect(batch.launchCoverage).toBe(true);
  expect(batch.launches).toHaveLength(2);
  const children = observed.filter(o => o.type === "session" && o.header.parentSession === parents.find(parent => parent.scope.sessionId === batch.launches[0].scope.sessionId)!.sessionFile);
  expect(children).toHaveLength(2);
  expect(new Set(children.map(child => child.scope.agentId)).size).toBe(2);
  expect(batch.launches.map((launch: { scope: { agentId: string } }) => launch.scope.agentId).sort()).toEqual(children.map(child => child.scope.agentId).sort());
 }
 const before = (await observations(p)).length;
 await a.prompt(`FIXTURE ${JSON.stringify({ calls: [{ name: "task", arguments: { context: "Synthetic rejection", tasks: [...tasks, { name: "Rejected", agent: "missing-synthetic-role", task, solutionSpace: "Observe only." }] } }] })}`);
 const rejected = (await observations(p)).slice(before);
 expect(rejected.filter(o => o.type === "session" && o.agent.kind === "sub")).toEqual([]);
 const result = rejected.find(o => o.type === "tool-result" && o.name === "task")!;
 expect(result).toBeDefined();
 expect(result.launches).toEqual([]);
 expect(result.isError).toBe(true);
 expect(result.details?.results).toEqual([]);
 expect(result.launchCoverage).toBe(true);
 const previous = parents[0].scope;
 const reloadStart = (await observations(p)).length;
 await a.prompt("/reload");
 await a.prompt("Observe identity after reload");
 const reloaded = (await observations(p)).slice(reloadStart).find(o => o.type === "context" && o.agent.kind === "main");
 expect(reloaded, "fresh context after reload").toBeDefined();
 expect(reloaded.scope).toEqual(previous);
}, 60000);

test("SDD native accepted launch survives a silent child observer", async () => {
 const p = await profile(true, true);
 Object.assign(p.env, { PONYTAIL_SILENT_AGENT: "Silent" });
 const c = await launch(p);
 await c.command("set_subagent_subscription", { level: "events" });
 const start = c.frames.length;
 await c.prompt(`FIXTURE ${JSON.stringify({ calls: [{ name: "task", arguments: { name: "Silent", agent: "sdd-implementer", task: 'FIXTURE {"calls":[{"name":"yield","arguments":{"error":"Synthetic silence"}}]}', solutionSpace: "Observe only." } }] })}`);
 await c.wait(f => f.type === "session_settled", start);
 const observed = await observations(p);
 expect(observed.filter(o => o.agent?.id === "Silent")).toEqual([]);
 expect(c.frames.slice(start).some(f => f.type === "subagent_event" && f.payload?.id === "Silent" && f.payload.event?.type === "turn_start")).toBe(true);
 const result = observed.find(o => o.type === "tool-result" && o.name === "task")!;
 expect(result.launchCoverage).toBe(true);
 expect(result.launches).toHaveLength(1);
 expect(result.launches[0].scope.role).toBe("sdd-implementer");
}, 30000);

test("simultaneous sessions and selected legacy branches never share mode", async () => {
 const p = await profile(false, true); const a = await launch(p); const b = await launch(p);
 await a.prompt("/ponytail off"); await checkPrompt(a, false); await checkPrompt(b, true);
 await a.prompt('/fixture-entry {"mode":"corrupt"}');
 const file = String((await a.command("get_state")).data!.sessionFile);
 await a.close(); const damaged = await launch(p, file); await checkPrompt(damaged, false);
 const { entries } = (await damaged.command("get_entries")).data! as { entries: { id: string; customType?: string; data?: { mode: string } }[] };
 const off = entries.find(e => e.customType === "ponytail-mode" && e.data?.mode === "off")!.id;
 for (const mode of ["lite", "ultra"]) {
  await damaged.command("navigate_tree", { entryId: off });
  await damaged.prompt(`/fixture-entry ${JSON.stringify({ mode })}`);
  const leaf = ((await damaged.command("get_entries")).data!.entries as { id: string }[]).at(-1)!.id;
  await damaged.command("navigate_tree", { entryId: off }); await checkPrompt(damaged, false);
  await damaged.command("navigate_tree", { entryId: leaf }); await checkPrompt(damaged, true);
 }
 await checkPrompt(b, true);
}, 60000);
