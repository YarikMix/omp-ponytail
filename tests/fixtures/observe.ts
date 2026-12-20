import { appendFileSync, existsSync, watch } from "node:fs";
import { AssistantMessageEventStream, type AssistantMessage } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { scopeFor, confirmedChildren } from "../../extensions/agents";

// Транспорт заменяет только внешний провайдер, а не загрузчик и инструменты OMP.
export default function observe(omp: ExtensionAPI) {
 const record = (value: unknown) => appendFileSync(process.env.PONYTAIL_OBSERVATIONS!, `${JSON.stringify(value)}\n`);
 const scriptSchema = omp.zod.object({
  hold: omp.zod.boolean().optional(),
  payload: omp.zod.enum(["native", "mixed", "lost", "duplicate", "partial", "unsupported", "unobserved"]).optional(),
  calls: omp.zod.array(omp.zod.object({ name: omp.zod.string(), arguments: omp.zod.record(omp.zod.string(), omp.zod.unknown()) })).optional(),
 });
 omp.on("session_start", (_event, ctx) => {
  if (ctx.agent.id === process.env.PONYTAIL_SILENT_AGENT) return;
  record({ type: "session", sessionId: ctx.sessionManager.getSessionId(), header: ctx.sessionManager.getHeader(), sessionFile: ctx.sessionManager.getSessionFile(), scope: scopeFor(ctx), agent: ctx.agent, skills: ctx.skills.map(s => s.name) });
 });
 omp.on("before_agent_start", (event, ctx) => {
  record({ type: "lifecycle", event: "before_agent_start", sessionId: ctx.sessionManager.getSessionId() });
  return { systemPrompt: [...event.systemPrompt, "FOREIGN_EXTENSION_SENTINEL"] };
 });
 for (const event of ["agent_start", "agent_end"] as const) omp.on(event, (_event, ctx) => {
  record({ type: "lifecycle", event, sessionId: ctx.sessionManager.getSessionId() });
 });
 omp.on("context", (event, ctx) => {
  if (ctx.agent.id === process.env.PONYTAIL_SILENT_AGENT) return;
  record({ type: "context", sessionId: ctx.sessionManager.getSessionId(), scope: scopeFor(ctx), agent: ctx.agent, messages: event.messages, systemPrompt: ctx.getSystemPrompt(), skills: ctx.skills.map(s => s.name) });
 });
 omp.on("tool_call", (event, ctx) => { if (ctx.agent.id !== process.env.PONYTAIL_SILENT_AGENT) record({ type: "tool", agent: ctx.agent, name: event.toolName, input: event.input }); });
 omp.on("tool_result", (event, ctx) => {
  if (ctx.agent.id === process.env.PONYTAIL_SILENT_AGENT) return;
  const launches = confirmedChildren(event, ctx);
  record({ type: "tool-result", agent: ctx.agent, name: event.toolName, details: event.details, isError: event.isError, launches, launchCoverage: launches.complete });
 });
 // Старые и повреждённые данные создаём штатной записью, не подменяя чтение истории.
 omp.registerCommand("fixture-entry", { handler(args) { omp.appendEntry("ponytail-mode", JSON.parse(args)); } });
 omp.registerProvider("ponytail-fixture", {
  baseUrl: "http://127.0.0.1:1", apiKey: "local-fixture-not-a-credential", api: "ponytail-fixture-api",
  models: [{ id: "scripted", name: "Scripted local transport", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 4096 }],
  streamSimple(model, context, options) {
   const stream = new AssistantMessageEventStream();
   record({ type: "request", sessionId: options?.sessionId, context });
   void (async () => {
    const last = context.messages.at(-1);
    const text = typeof last?.content === "string" ? last.content : last?.content?.filter(p => p.type === "text").map(p => p.text).join("\n") ?? "";
    const directive = last?.role === "user" ? /(?:^|\n)FIXTURE (\{[^\n]*\})/.exec(text)?.[1] : undefined;
    const script = scriptSchema.parse(directive ? JSON.parse(directive) : {});
    const lastUser = context.messages.findLast(message => message.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : lastUser?.content?.filter(part => part.type === "text").map(part => part.text).join("\n") ?? "";
    const previousDirective = /(?:^|\n)FIXTURE (\{[^\n]*\})/.exec(userText)?.[1];
    const payloadKind = script.payload ?? (previousDirective ? scriptSchema.parse(JSON.parse(previousDirective)).payload : undefined);
    if (payloadKind && payloadKind !== "unobserved") {
     const blocks = typeof context.systemPrompt === "string" ? [context.systemPrompt] : context.systemPrompt ?? [];
     const full = blocks.find(block => block.startsWith("# Ponytail\n")) ?? "";
     let system = blocks;
     if (payloadKind === "lost") system = blocks.filter(block => block !== full);
     if (payloadKind === "duplicate") system = [...blocks, full];
     const input = system.map(content => ({ role: "developer", content }));
     let payload: unknown = { model: model.id, instructions: undefined, input: [...input, { role: "user", content: full }], tools: [{ description: full }], additional_tools: [{ description: full }] };
     if (payloadKind === "mixed") payload = { model: model.id, instructions: blocks[0], input: [...blocks.slice(1).map(text => ({ role: "developer", content: [{ type: "input_text", text }] })), { role: "user", content: full }] };
     if (payloadKind === "partial") payload = { model: model.id, instructions: full, input: [], previous_response_id: "synthetic" };
     if (payloadKind === "unsupported") payload = { alien: full };
     const before = JSON.stringify(payload);
     const replacement = await options?.onPayload?.(payload, model);
     // Хост возвращает исходный объект даже при отсутствии заменяющего обработчика.
     record({ type: "payload", payload, unchanged: before === JSON.stringify(payload), replacement: replacement !== undefined && replacement !== payload });
    }
    if (script.hold) {
     const gate = `${process.env.PONYTAIL_OBSERVATIONS}.release`;
     const { promise, resolve } = Promise.withResolvers<void>();
     const watcher = watch(gate.slice(0, gate.lastIndexOf("/")), () => { if (existsSync(gate)) resolve(); });
     const release = () => resolve();
     options?.signal?.addEventListener("abort", release, { once: true });
     if (existsSync(gate)) resolve();
     try { await promise; }
     finally { watcher.close(); options?.signal?.removeEventListener("abort", release); }
    }
    const content: AssistantMessage["content"] = script.calls?.map((call, i) => ({ type: "toolCall" as const, id: `fixture-${Date.now()}-${i}`, name: call.name, arguments: call.arguments })) ?? [{ type: "text", text: "Local fixture completed" }];
    const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: options?.signal?.aborted ? "aborted" : script.calls ? "toolUse" : "stop", timestamp: Date.now() };
    stream.push({ type: "start", partial: { ...message, content: [] } });
    for (const [contentIndex, block] of content.entries()) {
     const partial = { ...message, content: content.slice(0, contentIndex + 1) };
     if (block.type === "toolCall") {
      stream.push({ type: "toolcall_start", contentIndex, partial });
      stream.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(block.arguments), partial });
      stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial });
     } else if (block.type === "text") {
      stream.push({ type: "text_start", contentIndex, partial });
      stream.push({ type: "text_delta", contentIndex, delta: block.text, partial });
      stream.push({ type: "text_end", contentIndex, content: block.text, partial });
     }
    }
    stream.push({ type: "done", reason: message.stopReason, message });
    stream.end(message);
   })().catch(error => stream.fail(error));
   return stream;
  },
 });
}
