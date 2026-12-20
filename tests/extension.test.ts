import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const names = ["ponytail", "ponytail-review", "ponytail-audit", "ponytail-debt", "ponytail-help"];
const temporary: string[] = [];
type Delivery = { deliverAs: "followUp" } | undefined;
type Command = { handler: (args: string, ctx: unknown) => Promise<void>; getArgumentCompletions: (prefix: string) => { value: string }[] };
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function host(options: { branch?: unknown[]; ui?: boolean; idle?: boolean; isolated?: boolean; mode?: "rpc" | "print"; prepareDelivery?: () => Promise<void> } = {}) {
 let base = root;
 if (options.isolated) {
  const dir = await mkdtemp(join(tmpdir(), "omp-ponytail-"));
  temporary.push(dir);
  await cp(new URL("extensions", root), join(dir, "extensions"), { recursive: true });
  await cp(new URL("skills", root), join(dir, "skills"), { recursive: true });
  base = pathToFileURL(`${dir}/`);
 }
 const events = new Map<string, Function>();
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
  ui: { notify(text: string, type: string) { notices.push({ text, type }); }, setStatus(key: string, text: string | undefined) { statuses.set(key, text); } },
  sessionManager: { getBranch: () => branch },
  isIdle: () => options.idle !== false,
  skills: names.map(name => ({ name, description: "fixture", filePath: new URL(`skills/${name}/SKILL.md`, base).pathname, baseDir: new URL(`skills/${name}/`, base).pathname, source: "fixture" })),
 };
 const api = {
  on(name: string, handler: Function) { events.set(name, handler); },
  registerCommand(name: string, command: Command) { commands.set(name, command); },
  appendEntry(customType: string, data: unknown) { const entry = { type: "custom", customType, data }; history.push(entry); branch = [...branch, entry]; },
  async sendUserMessage(content: string, delivery?: Delivery) { attempts++; if (rejected) throw new Error("delivery refused"); await options.prepareDelivery?.(); messages.push({ content, options: delivery }); },
 };
 // Изолированная копия расширения выбирается во время выполнения теста.
 const module = await import(new URL("extensions/ponytail.ts", base).href);
 module.default(api);
 return { ctx, history, messages, notices, statuses, commands, base,
  attempts: () => attempts, reject() { rejected = true; }, branch(value: unknown[]) { branch = value; },
  async event(name: string) { return await events.get(name)!({}, ctx); },
  async prompt(systemPrompt = ["foreign prefix"]) { return (await events.get("before_agent_start")!({ systemPrompt, reason: "prompt" }, ctx))?.systemPrompt ?? systemPrompt; },
  async command(args: string, name = "ponytail") { await commands.get(name)!.handler(args, ctx); },
 };
}

const off = [{ type: "custom", customType: "ponytail-mode", data: { mode: "off" } }];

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
 expect(h.commands.get("ponytail")!.getArgumentCompletions("").map((v: { value: string }) => v.value)).toEqual(["on", "off", "status"]);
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
 expect(output).toEqual(["Ponytail: on", "Ponytail: off", "Usage: /ponytail [on|off|status]"]);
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
