// Список общий для диагностики и SQLite. Старый код incomplete-payload нужен для чтения истории.
export const unknownReasons = [
	"rules-unavailable", "unsupported-format", "incomplete-payload", "ambiguous-format", "transport-unobserved",
	"partial-payload", "response-reference", "invalid-model", "invalid-input", "invalid-instructions",
	"invalid-system-content", "invalid-messages", "unsupported-role", "unsupported-input-item",
	"invalid-tool-call", "invalid-tool-output", "invalid-reasoning", "invalid-compaction",
] as const;
export type UnknownReason = typeof unknownReasons[number];
export type Evidence = { readonly kind: "known"; readonly copies: number } | { readonly kind: "unknown"; readonly reason: UnknownReason };
export type Mode = "full" | "off";
export type Stage = "load" | "prepare" | "revive" | "context" | "request" | "spawn";
type Timed = { readonly atMs: number; readonly mode: Mode };
export type Observation = Timed & (
	| { readonly stage: "context" | "request"; readonly result: Evidence }
	| { readonly stage: "load"; readonly result: { readonly kind: "loaded" } | { readonly kind: "unknown"; readonly reason: "rules-unavailable" } }
	| { readonly stage: "prepare"; readonly result: { readonly kind: "inserted" | "skipped" } | { readonly kind: "unknown"; readonly reason: "rules-unavailable" } }
	| { readonly stage: "revive"; readonly result: { readonly kind: "discarded" } }
	| { readonly stage: "spawn"; readonly result: { readonly kind: "confirmed" } }
);
export type Status = "pending" | "verified" | "missing" | "duplicate" | "unknown" | "rules-error" | "off";
export type CheckCounts = { known: number; missing: number; duplicates: number; unknown: number };
export interface Summary {
	windowStartMs: number;
	nowMs: number;
	counts: Record<Stage, number>;
	insertions: number;
	checks: Record<"context" | "request", CheckCounts>;
	latest: Partial<Record<Stage, Observation>>;
	lastSuccessfulRequest?: Observation;
	current: { status: Status; observation?: Observation };
}

function unknown(reason: UnknownReason): Evidence {
	return { kind: "unknown", reason };
}

function countCopies(text: string, rules: string): number {
	let copies = 0;
	let position = 0;
	while ((position = text.indexOf(rules, position)) !== -1) {
		copies++;
		position += rules.length;
	}
	return copies;
}

function countText(value: unknown, rules: string): number | undefined {
	if (typeof value === "string") return countCopies(value, rules);
	if (!Array.isArray(value)) return undefined;
	let copies = 0;
	for (const block of value) {
		if (typeof block !== "object" || block === null || Array.isArray(block) || block.type !== "text" || typeof block.text !== "string") return undefined;
		copies += countCopies(block.text, rules);
	}
	return copies;
}

export function inspectContext(blocks: readonly string[], rules: string | undefined): Evidence {
	if (!rules?.trim()) return unknown("rules-unavailable");
	let copies = 0;
	for (const block of blocks) copies += countCopies(block, rules);
	return { kind: "known", copies };
}

function countResponseText(value: unknown, rules: string): number | undefined {
	if (typeof value === "string") return countCopies(value, rules);
	if (!Array.isArray(value)) return undefined;
	let copies = 0;
	for (const block of value) {
		if (typeof block !== "object" || block === null || Array.isArray(block) || block.type !== "input_text" || typeof block.text !== "string") return undefined;
		copies += countCopies(block.text, rules);
	}
	return copies;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function validToolOutput(output: unknown): boolean {
	if (typeof output === "string") return true;
	if (!Array.isArray(output) || !output.length) return false;
	for (const part of output) {
		if (!record(part)) return false;
		switch (part.type) {
			case "input_text":
				if (typeof part.text !== "string") return false;
				break;
			case "input_image":
				if (part.file_id != null && !nonempty(part.file_id)) return false;
				if (part.image_url != null && !nonempty(part.image_url)) return false;
				if (part.file_id == null && part.image_url == null) return false;
				break;
			case "input_file":
				if (part.file_id != null && !nonempty(part.file_id)) return false;
				if (part.file_url !== undefined && !nonempty(part.file_url)) return false;
				if (part.file_data !== undefined && !nonempty(part.file_data)) return false;
				if (part.file_id == null && part.file_url === undefined && part.file_data === undefined) return false;
				break;
			default: return false;
		}
	}
	return true;
}

function validReasoning(item: Record<string, unknown>): boolean {
	if (!Array.isArray(item.summary)) return false;
	if (item.encrypted_content != null && !nonempty(item.encrypted_content)) return false;
	for (const part of item.summary) {
		if (!record(part) || part.type !== "summary_text" || typeof part.text !== "string") return false;
	}
	if (item.content != null) {
		if (!Array.isArray(item.content)) return false;
		for (const part of item.content) {
			if (!record(part) || part.type !== "reasoning_text" || typeof part.text !== "string") return false;
		}
	}
	// OMP может удалять id при повторной отправке истории, сохраняя само рассуждение.
	if (item.id != null) return nonempty(item.id);
	return item.encrypted_content != null || item.summary.length > 0 || (Array.isArray(item.content) && item.content.length > 0);
}

// История влияет на полноту проверки, но никогда не служит источником правил.
function historyIssue(item: Record<string, unknown>): UnknownReason | undefined {
	switch (item.type) {
		case "function_call":
		case "custom_tool_call": {
			const args = item.type === "function_call" ? item.arguments : item.input;
			if (!nonempty(item.call_id) || !nonempty(item.name) || typeof args !== "string") return "invalid-tool-call";
			break;
		}
		case "function_call_output":
		case "custom_tool_call_output":
			if (!nonempty(item.call_id) || !validToolOutput(item.output)) return "invalid-tool-output";
			break;
		case "reasoning":
			if (!validReasoning(item)) return "invalid-reasoning";
			break;
		case "compaction":
			if (!nonempty(item.encrypted_content)) return "invalid-compaction";
			break;
		case "item_reference": return "response-reference";
		default: return "unsupported-input-item";
	}
}

function inspectResponses(payload: Record<string, unknown>, rules: string): Evidence {
	const { instructions, input } = payload;
	if (instructions !== undefined && typeof instructions !== "string") return unknown("invalid-instructions");
	if ("input" in payload && !nonempty(payload.model)) return unknown("invalid-model");
	let copies = countCopies(instructions ?? "", rules);
	if (typeof input === "string" || (!("input" in payload) && instructions !== undefined)) return { kind: "known", copies };
	if (!Array.isArray(input)) return unknown("invalid-input");
	for (const item of input) {
		if (!record(item)) return unknown("invalid-input");
		if (!("role" in item)) {
			const issue = historyIssue(item);
			if (issue) return unknown(issue);
			continue;
		}
		if ("type" in item && item.type !== "message") return unknown("unsupported-input-item");
		if (item.role === "system" || item.role === "developer") {
			const count = countResponseText(item.content, rules);
			if (count === undefined) return unknown("invalid-system-content");
			copies += count;
		} else if (item.role === "user" || item.role === "assistant") {
			if (typeof item.content !== "string" && !Array.isArray(item.content)) return unknown("invalid-messages");
		} else return unknown("unsupported-role");
	}
	return { kind: "known", copies };
}

export function inspectPayload(payload: unknown, rules: string | undefined): Evidence {
	if (!rules?.trim()) return unknown("rules-unavailable");
	if (!record(payload)) return unknown("unsupported-format");
	const responses = "instructions" in payload || "input" in payload;
	if (responses && ("messages" in payload || "system" in payload)) return unknown("ambiguous-format");
	if (payload.partial === true) return unknown("partial-payload");
	if (payload.previous_response_id != null || payload.conversation != null) return unknown("response-reference");
	if (responses) return inspectResponses(payload, rules);
	if (!("messages" in payload)) {
		if ("system" in payload || "model" in payload) return unknown("invalid-messages");
		return unknown("unsupported-format");
	}
	if (!nonempty(payload.model)) return unknown("invalid-model");
	if (!Array.isArray(payload.messages) || payload.messages.length === 0) return unknown("invalid-messages");
	const anthropic = "system" in payload;
	let copies = 0;
	if ("system" in payload) {
		const count = countText(payload.system, rules);
		if (count === undefined) return unknown("invalid-system-content");
		copies = count;
	}
	for (const message of payload.messages) {
		if (!record(message)) return unknown("invalid-messages");
		if (message.role === "system" || message.role === "developer") {
			if (anthropic) return unknown("ambiguous-format");
			const count = countText(message.content, rules);
			if (count === undefined) return unknown("invalid-system-content");
			copies += count;
		} else {
			if (message.role !== "user" && message.role !== "assistant" && message.role !== "tool" && message.role !== "function") return unknown("unsupported-role");
			const toolCall = message.role === "assistant" && (Array.isArray(message.tool_calls) || typeof message.function_call === "object" && message.function_call !== null);
			if (typeof message.content !== "string" && !Array.isArray(message.content) && !(message.role === "assistant" && (message.content === null || message.content === undefined && toolCall))) return unknown("invalid-messages");
		}
	}
	return { kind: "known", copies };
}

function statusFor(observation: Observation): Status {
	if (observation.mode === "off") return "off";
	if (observation.stage === "load") return observation.result.kind === "loaded" ? "pending" : "rules-error";
	if (observation.stage === "revive" || observation.stage === "spawn") return "unknown";
	if (observation.result.kind === "unknown") return observation.result.reason === "rules-unavailable" ? "rules-error" : "unknown";
	if (observation.stage === "prepare") return observation.result.kind === "inserted" ? "pending" : "unknown";
	if (observation.stage === "context") return "pending";
	if (observation.result.copies === 0) return "missing";
	if (observation.result.copies === 1) return "verified";
	return "duplicate";
}

export function summarize(observations: Iterable<Observation>, nowMs: number): Summary {
	const summary: Summary = {
		windowStartMs: nowMs - 168 * 3_600_000, nowMs,
		counts: { load: 0, prepare: 0, revive: 0, context: 0, request: 0, spawn: 0 },
		insertions: 0,
		checks: { context: { known: 0, missing: 0, duplicates: 0, unknown: 0 }, request: { known: 0, missing: 0, duplicates: 0, unknown: 0 } },
		latest: {}, current: { status: "unknown" },
	};
	for (const observation of observations) {
		if (!(observation.atMs > summary.windowStartMs && observation.atMs <= nowMs)) continue;
		const { stage, result } = observation;
		summary.counts[stage]++;
		if (stage === "prepare" && result.kind === "inserted") summary.insertions++;
		const latest = summary.latest[stage];
		if (!latest || observation.atMs >= latest.atMs) summary.latest[stage] = observation;
		if (stage === "context" || stage === "request") {
			const counts = summary.checks[stage];
			if (result.kind === "known") {
				counts.known++;
				// Ожидаемое отсутствие при off не является пропуском инъекции.
				if (observation.mode === "full" && result.copies === 0) counts.missing++;
				if (observation.mode === "full" && result.copies > 1) counts.duplicates++;
				if (stage === "request" && observation.mode === "full" && result.copies === 1 &&
					(!summary.lastSuccessfulRequest || observation.atMs >= summary.lastSuccessfulRequest.atMs)) summary.lastSuccessfulRequest = observation;
			} else counts.unknown++;
		}
		// Запуск агента не подтверждает состояние системного запроса родителя.
		if (stage !== "spawn" && (!summary.current.observation || observation.atMs >= summary.current.observation.atMs)) {
			summary.current.status = statusFor(observation);
			summary.current.observation = observation;
		}
	}
	return summary;
}
