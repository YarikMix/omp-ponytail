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
 let turn: "idle" | "waiting" | "observed" = "idle";
 const diagnostics = createDiagnostics(() => ({ mode: enabled ? "full" : "off", rulesAvailable: rules !== undefined }), () => omp.pi.getAgentDir());

 function notify(ctx: ExtensionContext, message: string, type: "info" | "error" = "info") {
  if (ctx.hasUI) ctx.ui.notify(message, type);
  else console.error(message);
 }

 function status(ctx: ExtensionContext) { return diagnostics.status(ctx); }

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
   turn = "idle";
   if (enabled) await loadRules(ctx);
   else availability(ctx);
   status(ctx);
  });
 }

 omp.on("before_agent_start", async (event, ctx) => {
  turn = "idle";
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

 // OMP готовит контекст и для служебных запросов. Основной ход начинается только на turn_start.
 omp.on("turn_start", (_event, ctx) => {
  turn = "waiting";
  diagnostics.record(ctx, { stage: "context", result: inspectContext(ctx.getSystemPrompt(), rules) });
  status(ctx);
 });
 omp.on("before_provider_request", (event, ctx) => {
  if (turn === "idle") return;
  turn = "observed";
  diagnostics.record(ctx, { stage: "request", result: inspectPayload(event.payload, rules) });
  status(ctx);
 });

 function finishRequest(ctx: ExtensionContext) {
  if (turn === "waiting") {
   diagnostics.record(ctx, { stage: "request", result: { kind: "unknown", reason: "transport-unobserved" } });
   status(ctx);
  }
  turn = "idle";
 }

 // Пока ответ ещё выводится, OMP уже может запрашивать заголовок или подсказку.
 omp.on("message_start", (event, ctx) => {
  if (event.message.role === "assistant") finishRequest(ctx);
 });
 omp.on("turn_end", (_event, ctx) => finishRequest(ctx));
 omp.on("agent_end", (_event, ctx) => { finishRequest(ctx); status(ctx); });
 omp.on("tool_result", (event, ctx) => { diagnostics.children(event, ctx); status(ctx); });
 omp.on("session_shutdown", () => { turn = "idle"; diagnostics.close(); });

 omp.registerTool({
  name: "ponytail_diagnostics", label: "Ponytail diagnostics",
  description: "Read-only Ponytail evidence for this session and its directly linked SDD agents. No arguments; no model call.",
  parameters: omp.zod.object({}).strict(), approval: "read", mcpReadOnlyHint: true,
  async execute(_id, params, _signal, _onUpdate, ctx) {
   if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length) throw new Error("ponytail_diagnostics accepts no arguments");
   const snapshot = status(ctx);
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
   if (command === "doctor") { notify(ctx, formatDoctor(status(ctx))); return; }
   if (command !== "status" && enabled !== (command === "on")) {
    const next = command === "on";
    omp.appendEntry("ponytail-mode", { mode: next ? "full" : "off" });
    enabled = next;
    turn = "idle";
    if (enabled) await loadRules(ctx);
    else availability(ctx);
   }
   notify(ctx, `Ponytail: ${enabled ? "on" : "off"} · ${formatStatus(status(ctx)) ?? "off"}`);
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
