export type UnknownReason = "rules-unavailable" | "unsupported-format" | "incomplete-payload" | "ambiguous-format" | "transport-unobserved";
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

function inspectInput(input: unknown, rules: string): number | undefined {
	if (typeof input === "string") return 0;
	if (!Array.isArray(input)) return undefined;
	let copies = 0;
	for (const item of input) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
		if ("role" in item && "type" in item && item.type !== "message") return undefined;
		if (item.role === "system" || item.role === "developer") {
			const count = countResponseText(item.content, rules);
			if (count === undefined) return undefined;
			copies += count;
		} else if (item.role === "user" || item.role === "assistant") {
			if (typeof item.content !== "string" && !Array.isArray(item.content)) return undefined;
		} else {
			if ("role" in item) return undefined;
			if (item.type === "function_call") {
				if (typeof item.call_id !== "string" || typeof item.name !== "string" || typeof item.arguments !== "string") return undefined;
			} else if (item.type === "function_call_output") {
				if (typeof item.call_id !== "string" || typeof item.output !== "string") return undefined;
			} else if (item.type === "reasoning") {
				if (typeof item.id !== "string" || !Array.isArray(item.summary)) return undefined;
				for (const part of item.summary) {
					if (typeof part !== "object" || part === null || Array.isArray(part) || part.type !== "summary_text" || typeof part.text !== "string") return undefined;
				}
			} else return undefined;
		}
	}
	return copies;
}

export function inspectPayload(payload: unknown, rules: string | undefined): Evidence {
	if (!rules?.trim()) return unknown("rules-unavailable");
	if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return unknown("unsupported-format");
	const responses = "instructions" in payload || "input" in payload;
	if (responses && ("messages" in payload || "system" in payload)) return unknown("ambiguous-format");
	if (("partial" in payload && payload.partial === true) || ("previous_response_id" in payload && payload.previous_response_id != null)) return unknown("incomplete-payload");
	if (responses) {
		let copies = 0;
		if ("input" in payload) {
			if (!("model" in payload) || typeof payload.model !== "string") return unknown("incomplete-payload");
			const count = inspectInput(payload.input, rules);
			if (count === undefined) return unknown("incomplete-payload");
			copies = count;
		}
		const instructions = "instructions" in payload ? payload.instructions : undefined;
		if (instructions !== undefined && typeof instructions !== "string") return unknown("incomplete-payload");
		if (instructions === undefined && !("input" in payload)) return unknown("incomplete-payload");
		return { kind: "known", copies: copies + countCopies(instructions ?? "", rules) };
	}
	if (!("messages" in payload)) {
		if ("system" in payload || "model" in payload) return unknown("incomplete-payload");
		return unknown("unsupported-format");
	}
	if (!("model" in payload) || typeof payload.model !== "string" || !Array.isArray(payload.messages) || payload.messages.length === 0) return unknown("incomplete-payload");
	const anthropic = "system" in payload;
	let copies = 0;
	if ("system" in payload) {
		const count = countText(payload.system, rules);
		if (count === undefined) return unknown("incomplete-payload");
		copies = count;
	}
	for (const message of payload.messages) {
		if (typeof message !== "object" || message === null || Array.isArray(message)) return unknown("incomplete-payload");
		if (message.role === "system" || message.role === "developer") {
			if (anthropic) return unknown("ambiguous-format");
			const count = countText(message.content, rules);
			if (count === undefined) return unknown("incomplete-payload");
			copies += count;
		} else {
			if (message.role !== "user" && message.role !== "assistant" && message.role !== "tool" && message.role !== "function") return unknown("incomplete-payload");
			const toolCall = message.role === "assistant" && (Array.isArray(message.tool_calls) || typeof message.function_call === "object" && message.function_call !== null);
			if (typeof message.content !== "string" && !Array.isArray(message.content) && !(message.role === "assistant" && (message.content === null || message.content === undefined && toolCall))) return unknown("incomplete-payload");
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
