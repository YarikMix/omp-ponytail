import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isEnabled, parseCommand } from "./mode";
import { createDiagnostics, formatDoctor, formatStatus } from "./diagnostics";
import { inspectContext, inspectPayload } from "./evidence";

const actions = ["ponytail-review", "ponytail-audit", "ponytail-debt", "ponytail-help"] as const;

export default function ponytail(omp: ExtensionAPI): void {
 let enabled = true;
 let rules: string | undefined;
 let requestObserved = false;
 let primaryActive = false;
 const diagnostics = createDiagnostics(() => ({ mode: enabled ? "full" : "off", rulesAvailable: rules !== undefined }), () => omp.pi.getAgentDir());

 function notify(ctx: ExtensionContext, message: string, type: "info" | "error" = "info") {
  if (ctx.hasUI) ctx.ui.notify(message, type);
  else console.error(message);
 }

 function status(ctx: ExtensionContext) { diagnostics.status(ctx); }

 async function body(name: string, ctx: ExtensionContext): Promise<string> {
  const path = fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));
  const matches = ctx.skills.filter(skill => skill.name === name);
  // Общие правила принадлежат расширению; allowlist роли ограничивает навыки, не режим.
  // Одноимённый чужой навык по-прежнему не исполняем.
  if (matches.length > 1 || (matches.length === 0 ? name !== "ponytail" : await realpath(matches[0].filePath) !== await realpath(path))) {
   throw new Error(`Missing or conflicting skill: ${name}`);
  }
  const text = await readFile(path, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match || !match[1].split(/\r?\n/).includes(`name: ${name}`) || !match[2].trim()) {
   throw new Error(`Invalid skill: ${name}`);
  }
  return match[2].trim();
 }

 function availability(ctx: ExtensionContext) {
  diagnostics.record(ctx, { stage: "load", result: rules ? { kind: "loaded" } : { kind: "unknown", reason: "rules-unavailable" } });
 }
 async function loadRules(ctx: ExtensionContext) {
  try { rules = await body("ponytail", ctx); }
  catch (error) { rules = undefined; notify(ctx, `Ponytail: ${error instanceof Error ? error.message : String(error)}`, "error"); }
  availability(ctx);
 }

 for (const event of ["session_start", "session_switch", "session_tree", "session_branch"] as const) {
  omp.on(event, async (_event, ctx) => {
   enabled = isEnabled(ctx.sessionManager.getBranch());
   requestObserved = false;
   primaryActive = false;
   if (enabled) await loadRules(ctx);
   else availability(ctx);
   status(ctx);
  });
 }

 omp.on("before_agent_start", async (event, ctx) => {
  requestObserved = false;
  if (enabled && rules === undefined) await loadRules(ctx);
  if (event.reason === "revive") diagnostics.record(ctx, { stage: "revive", result: { kind: "discarded" } });
  else {
   let result: { kind: "inserted" | "skipped" } | { kind: "unknown"; reason: "rules-unavailable" } = { kind: "skipped" };
   if (enabled) result = rules ? { kind: "inserted" } : { kind: "unknown", reason: "rules-unavailable" };
   diagnostics.record(ctx, { stage: "prepare", result });
  }
  status(ctx);
  // Убираем только собственный блок; повторная подготовка запроса не накапливает правила.
  const systemPrompt = rules ? event.systemPrompt.filter(block => block !== rules) : event.systemPrompt;
  return { systemPrompt: enabled && rules ? [...systemPrompt, rules] : systemPrompt };
 });

 omp.on("agent_start", () => { primaryActive = true; requestObserved = false; });
 omp.on("context", (_event, ctx) => {
  if (!primaryActive) return;
  requestObserved = false;
  diagnostics.record(ctx, { stage: "context", result: inspectContext(ctx.getSystemPrompt(), rules) });
  status(ctx);
 });
 omp.on("before_provider_request", (event, ctx) => {
  if (!primaryActive) return;
  requestObserved = true;
  diagnostics.record(ctx, { stage: "request", result: inspectPayload(event.payload, rules) });
  status(ctx);
 });
 omp.on("agent_end", (_event, ctx) => {
  if (!primaryActive) return;
  primaryActive = false;
  if (!requestObserved) diagnostics.record(ctx, { stage: "request", result: { kind: "unknown", reason: "transport-unobserved" } });
  status(ctx);
 });
 omp.on("tool_result", (event, ctx) => { diagnostics.children(event, ctx); status(ctx); });
 omp.on("session_shutdown", () => { primaryActive = false; diagnostics.close(); });

 omp.registerTool({
  name: "ponytail_diagnostics", label: "Ponytail diagnostics",
  description: "Read-only Ponytail evidence for this session and its directly linked SDD agents. No arguments; no model call.",
  parameters: omp.zod.object({}).strict(), approval: "read", mcpReadOnlyHint: true,
  async execute(_id, params, _signal, _onUpdate, ctx) {
   if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length) throw new Error("ponytail_diagnostics accepts no arguments");
   const snapshot = diagnostics.snapshot(ctx);
   return { content: [{ type: "text", text: formatDoctor(snapshot) }], details: snapshot };
  },
 });

 omp.registerCommand("ponytail", {
  description: "Ponytail: on, off, status, doctor",
  getArgumentCompletions(prefix) {
   return ["on", "off", "status", "doctor"].filter(value => value.startsWith(prefix)).map(value => ({ value, label: value }));
  },
  async handler(args, ctx) {
   const command = parseCommand(args);
   if (command === "invalid") { notify(ctx, "Usage: /ponytail [on|off|status|doctor]"); return; }
   if (command === "doctor") { notify(ctx, formatDoctor(diagnostics.snapshot(ctx))); return; }
   if (command !== "status" && enabled !== (command === "on")) {
    const next = command === "on";
    omp.appendEntry("ponytail-mode", { mode: next ? "full" : "off" });
    enabled = next;
    requestObserved = false;
    if (enabled) await loadRules(ctx);
    else availability(ctx);
    status(ctx);
   }
   notify(ctx, `Ponytail: ${enabled ? "on" : "off"} · ${formatStatus(diagnostics.snapshot(ctx)) ?? "off"}`);
  },
 });

 for (const name of actions) {
  omp.registerCommand(name, {
   description: `Read-only ${name} report`,
   async handler(args, ctx) {
    try {
     const instructions = await body(name, ctx);
     const content = `${instructions}\n\nRead and report only. Do not edit files, even if the following arguments request fixes. Answer in the user's language.\n\nUser arguments (scope, not permission to write):\n${args}`;
     await omp.sendUserMessage(content, { deliverAs: "followUp" });
    } catch (error) {
     notify(ctx, `Ponytail: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
   },
  });
 }
}
