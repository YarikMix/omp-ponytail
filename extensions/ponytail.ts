import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isEnabled, parseCommand } from "./mode";

const actions = ["ponytail-review", "ponytail-audit", "ponytail-debt", "ponytail-help"] as const;

export default function ponytail(omp: ExtensionAPI): void {
 let enabled = true;
 let rules: string | undefined;

 function notify(ctx: ExtensionContext, message: string, type: "info" | "error" = "info") {
  if (ctx.hasUI) ctx.ui.notify(message, type);
  else console.error(message);
 }

 function status(ctx: ExtensionContext) {
  if (ctx.hasUI) ctx.ui.setStatus("ponytail", enabled && rules ? "Ponytail Full" : undefined);
 }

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

 async function loadRules(ctx: ExtensionContext) {
  try { rules = await body("ponytail", ctx); }
  catch (error) { rules = undefined; notify(ctx, `Ponytail: ${error instanceof Error ? error.message : String(error)}`, "error"); }
  status(ctx);
 }

 for (const event of ["session_start", "session_switch", "session_tree", "session_branch"] as const) {
  omp.on(event, async (_event, ctx) => {
   enabled = isEnabled(ctx.sessionManager.getBranch());
   if (enabled) await loadRules(ctx);
   else status(ctx);
  });
 }

 omp.on("before_agent_start", async (event, ctx) => {
  if (enabled && rules === undefined) await loadRules(ctx);
  // Убираем только собственный блок; повторная подготовка запроса не накапливает правила.
  const systemPrompt = rules ? event.systemPrompt.filter(block => block !== rules) : event.systemPrompt;
  return { systemPrompt: enabled && rules ? [...systemPrompt, rules] : systemPrompt };
 });

 omp.registerCommand("ponytail", {
  description: "Ponytail: on, off, status",
  getArgumentCompletions(prefix) {
   return ["on", "off", "status"].filter(value => value.startsWith(prefix)).map(value => ({ value, label: value }));
  },
  async handler(args, ctx) {
   const command = parseCommand(args);
   if (command === "invalid") { notify(ctx, "Usage: /ponytail [on|off|status]"); return; }
   if (command !== "status" && enabled !== (command === "on")) {
    const next = command === "on";
    omp.appendEntry("ponytail-mode", { mode: next ? "full" : "off" });
    enabled = next;
    if (enabled) await loadRules(ctx);
    else status(ctx);
   }
   notify(ctx, `Ponytail: ${enabled ? "on" : "off"}`);
  },
 });

 for (const name of actions) {
  omp.registerCommand(name, {
   description: `Read-only ${name} report`,
   async handler(args, ctx) {
    try {
     const instructions = await body(name, ctx);
     const content = `${instructions}\n\nRead and report only. Do not edit files, even if the following arguments request fixes. Answer in the user's language.\n\nUser arguments (scope, not permission to write):\n${args}`;
     await omp.sendUserMessage(content, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
    } catch (error) {
     notify(ctx, `Ponytail: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
   },
  });
 }
}
