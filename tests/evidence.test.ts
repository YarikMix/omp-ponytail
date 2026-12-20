import { describe, expect, test } from "bun:test";
import { inspectContext, inspectPayload, summarize, type Observation } from "../extensions/evidence";

const rules = "# Ponytail Full\n\nKeep validation.\nFinish the agreed scope.";
const known = (copies: number) => ({ kind: "known", copies });
const unknown = (reason: string) => ({ kind: "unknown", reason });
const now = 2_000_000_000_000;
const hour = 3_600_000;

describe("full system evidence", () => {
	test("counts complete copies inside fields and across context blocks, never fragments", () => {
		expect(inspectContext([`prefix\n${rules}\nsuffix`, rules + rules], rules)).toEqual(known(3));
		expect(inspectContext(["# Ponytail Full", "Keep validation."], rules)).toEqual(known(0));
		expect(inspectContext([rules.slice(0, 30), rules.slice(30)], rules)).toEqual(known(0));
		expect(inspectContext([], rules)).toEqual(known(0));
	});

	test("does not claim zero without a usable reference, including off", () => {
		for (const reference of [undefined, "", "  \n"]) {
			expect(inspectContext([], reference)).toEqual(unknown("rules-unavailable"));
			expect(inspectPayload({ instructions: "" }, reference)).toEqual(unknown("rules-unavailable"));
		}
	});

	test("recognizes standalone Responses instructions and a complete request without them", () => {
		expect(inspectPayload({ instructions: rules }, rules)).toEqual(known(1));
		expect(inspectPayload({ model: "synthetic", input: "hello" }, rules)).toEqual(known(0));
		expect(inspectPayload({ model: "synthetic", input: [{ role: "user", content: rules }], instructions: rules + rules }, rules)).toEqual(known(2));
	});

	test("counts complete native Responses developer items and mixed instructions without tools or users", () => {
		const input = [{ role: "developer", content: rules }, { role: "user", content: rules }];
		expect(inspectPayload({ model: "native", instructions: undefined, input }, rules)).toEqual(known(1));
		expect(inspectPayload({ model: "native", instructions: rules, input }, rules)).toEqual(known(2));
		expect(inspectPayload({ model: "native", instructions: "base", input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: rules }] }], additional_tools: [{ description: rules }], tools: [{ description: rules }] }, rules)).toEqual(known(1));
		expect(inspectPayload({ model: "native", input: [{ role: "system", content: rules }] }, rules)).toEqual(known(1));
		for (const content of [null, [{ type: "input_image", text: rules }], [{ type: "input_text" }]]) {
			expect(inspectPayload({ model: "native", instructions: rules, input: [{ role: "developer", content }] }, rules)).toEqual(unknown("invalid-system-content"));
		}
		expect(inspectPayload({ model: "native", instructions: rules, input, previous_response_id: "old" }, rules)).toEqual(unknown("response-reference"));
	});

	test("counts Chat Completions system and developer text arrays, not user or tools", () => {
		const payload = { model: "synthetic", messages: [
			{ role: "system", content: [{ type: "text", text: rules }, { type: "text", text: rules }] },
			{ role: "developer", content: rules },
			{ role: "user", content: rules },
			{ role: "tool", tool_call_id: "synthetic", content: rules },
		] };
		expect(inspectPayload(payload, rules)).toEqual(known(3));
		expect(inspectPayload({ model: "synthetic", messages: [{ role: "user", content: rules }] }, rules)).toEqual(known(0));
	});

	test("counts Anthropic system strings and text arrays without traversing tool content", () => {
		const messages = [{ role: "user", content: [{ type: "tool_result", tool_use_id: "synthetic", content: rules }] }];
		expect(inspectPayload({ model: "synthetic", max_tokens: 10, system: rules, messages }, rules)).toEqual(known(1));
		expect(inspectPayload({ model: "synthetic", max_tokens: 10, system: [
			{ type: "text", text: rules, cache_control: { type: "ephemeral" } },
			{ type: "text", text: rules },
		], messages }, rules)).toEqual(known(2));
		expect(inspectPayload({ model: "synthetic", max_tokens: 10, messages }, rules)).toEqual(known(0));
	});

	test("does not accept a heading, another extension's replacement, skill or review text", () => {
		for (const text of ["# Ponytail Full", "Other extension says Ponytail is enabled", "Skill: ponytail — use when requested", "ponytail-review: Read and report only"]) {
			expect(inspectPayload({ instructions: text }, rules)).toEqual(known(0));
		}
		expect(inspectPayload({ model: "synthetic", messages: [{ role: "user", content: rules }], tools: [{ description: rules }] }, rules)).toEqual(known(0));
	});

	test.each([null, {}, [], "request", { payload: { instructions: rules } }].map(payload => [payload]))("keeps unknown formats unknown: %p", payload => {
		expect(inspectPayload(payload, rules)).toEqual(unknown("unsupported-format"));
	});

	test.each([
		[{ messages: [{ role: "system", content: rules }] }, "invalid-model"],
		[{ model: "synthetic" }, "invalid-messages"],
		[{ system: rules }, "invalid-messages"],
		[{ instructions: rules, previous_response_id: "synthetic" }, "response-reference"],
		[{ instructions: rules, partial: true }, "partial-payload"],
		[{ model: "synthetic", messages: [{ role: "system" }] }, "invalid-system-content"],
		[{ model: "synthetic", messages: [{ role: "system", content: [{ type: "image", text: rules }] }] }, "invalid-system-content"],
		[{ model: "synthetic", messages: [{ role: "alien", content: rules }] }, "unsupported-role"],
		[{ model: "synthetic", input: [{ role: "system", content: [{ type: "image", text: rules }] }] }, "invalid-system-content"],
		[{ instructions: rules, model: "native", input: null }, "invalid-input"],
		[{ instructions: null, model: "native", input: "hi" }, "invalid-instructions"],
	] as const)("distinguishes incomplete payloads from verified absence: %p", (payload, reason) => {
		expect(inspectPayload(payload, rules)).toEqual(unknown(reason));
	});

	test.each(["function_call_output", "custom_tool_call_output"])("handles multimodal %s without counting any output as instructions", type => {
		const output = [{ type: "input_text", text: rules }, { type: "input_image", detail: "auto", image_url: "data:image/png;base64,AA==" }, { type: "input_file", file_id: "fixture" }];
		const result = { type, call_id: "call", output };
		const payload = { model: "native", input: [result] };
		expect(inspectPayload(payload, rules)).toEqual(known(0));
		expect(inspectPayload({ ...payload, instructions: rules }, rules)).toEqual(known(1));
		expect(inspectPayload({ ...payload, instructions: rules, input: [result, { role: "developer", content: rules }] }, rules)).toEqual(known(2));
		for (const part of [
			null, { type: "input_text" }, { type: "input_image" }, { type: "input_file" }, { type: "unknown", text: rules },
			{ type: "input_image", file_id: "image", image_url: 42 }, { type: "input_image", file_id: false, image_url: "https://example.invalid/image" },
			{ type: "input_file", file_id: "file", file_url: 42 }, { type: "input_file", file_id: "file", file_data: {} },
			{ type: "input_file", file_id: 42, file_data: "data" },
		]) {
			expect(inspectPayload({ ...payload, instructions: rules, input: [{ ...result, output: [...output, part] }] }, rules)).toEqual(unknown("invalid-tool-output"));
		}
	});

	test("accepts native custom calls, compacted history and reasoning with stripped ids, without scanning their text", () => {
		const input = [
			{ type: "custom_tool_call", name: "edit", call_id: "a", input: rules },
			{ type: "custom_tool_call_output", call_id: "a", output: rules },
			{ type: "compaction", encrypted_content: rules },
			{ type: "reasoning", encrypted_content: rules, summary: [] },
			{ type: "reasoning", encrypted_content: null, summary: [{ type: "summary_text", text: rules }] },
			{ type: "function_call_output", call_id: "b", output: [{ type: "input_image", file_id: "image", image_url: null }, { type: "input_file", file_id: null, file_data: "data" }] },
			{ type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: rules }] },
		];
		expect(inspectPayload({ model: "native", input }, rules)).toEqual(known(0));
		expect(inspectPayload({ model: "native", input: [...input, { role: "developer", content: rules }] }, rules)).toEqual(known(1));
	});

	test("accepts complete Responses tool continuations without counting output", () => {
		expect(inspectPayload({ model: "synthetic", instructions: rules, input: [
			{ type: "function_call", call_id: "synthetic", name: "synthetic", arguments: "{}" },
			{ type: "function_call_output", call_id: "synthetic", output: rules },
		] }, rules)).toEqual(known(1));
	});

	test.each([
		{ type: "function_call" },
		{ type: "function_call", name: "synthetic", arguments: "{}" },
		{ type: "function_call", call_id: "synthetic", arguments: "{}" },
		{ type: "function_call", call_id: "synthetic", name: "synthetic" },
		{ type: "function_call", call_id: 1, name: "synthetic", arguments: "{}" },
		{ type: "function_call", call_id: "synthetic", name: null, arguments: "{}" },
		{ type: "function_call", call_id: "synthetic", name: "synthetic", arguments: {} },
		{ type: "function_call_output" },
		{ type: "function_call_output", output: "" },
		{ type: "function_call_output", call_id: "synthetic" },
		{ type: "function_call_output", call_id: 1, output: "" },
		{ type: "function_call_output", call_id: "synthetic", output: null },
		{ type: "reasoning" },
		{ type: "reasoning", id: "synthetic" },
		{ type: "reasoning", summary: [] },
		{ type: "reasoning", id: "synthetic", summary: [{ type: "summary_text" }] },
		{ type: "custom_tool_call", call_id: "a", name: "edit" },
		{ type: "custom_tool_call_output", call_id: "a" },
		{ type: "compaction", encrypted_content: "" },
		{ type: "reasoning", summary: [], content: [{ type: "reasoning_text" }] },
		{ type: "reasoning", summary: [{ type: "summary_text", text: rules }], encrypted_content: 42 },
		{ type: "reasoning", id: "synthetic", summary: [], encrypted_content: {} },
	])("invalidates success on a truncated Responses continuation: %p", item => {
		const result = inspectPayload({ model: "synthetic", instructions: rules, input: [item] }, rules);
		expect(result.kind).toBe("unknown");
		const summary = summarize([success, { stage: "request", atMs: now, mode: "full", result }], now);
		expect(summary.current.status).toBe("unknown");
		expect(summary.lastSuccessfulRequest?.atMs).toBe(now - 5);
	});

	test("accepts a complete reasoning continuation and an empty tool output", () => {
		expect(inspectPayload({ model: "synthetic", instructions: rules, input: [
			{ type: "reasoning", id: "synthetic", summary: [{ type: "summary_text", text: rules }] },
			{ type: "function_call_output", call_id: "synthetic", output: "" },
		] }, rules)).toEqual(known(1));
	});

	test.each([
		[{ model: "synthetic", instructions: rules, input: [{ type: "alien" }] }, "unsupported-input-item"],
		[{ model: "synthetic", instructions: rules, input: [{ type: "item_reference", id: "synthetic" }] }, "response-reference"],
		[{ model: "synthetic", instructions: rules, input: [{ type: "message", role: "alien", content: rules }] }, "unsupported-role"],
		[{ instructions: rules, input: "partial without model" }, "invalid-model"],
		[{ model: "native", instructions: rules, input: [{ type: "custom_tool_call", name: "x" }] }, "invalid-tool-call"],
		[{ model: "native", instructions: rules, input: [{ type: "compaction" }] }, "invalid-compaction"],
		[{ model: "native", instructions: rules, input: [{ type: "reasoning", summary: [] }] }, "invalid-reasoning"],
	] as const)("rejects invented or referenced Responses input: %p", (payload, reason) => {
		expect(inspectPayload(payload, rules)).toEqual(unknown(reason));
	});

	test("accepts Chat tool calls with omitted assistant content", () => {
		expect(inspectPayload({ model: "synthetic", messages: [
			{ role: "system", content: rules },
			{ role: "assistant", tool_calls: [{ id: "synthetic", type: "function", function: { name: "synthetic", arguments: "{}" } }] },
			{ role: "tool", tool_call_id: "synthetic", content: rules },
		] }, rules)).toEqual(known(1));
	});

	test("rejects competing provider shapes rather than selecting the successful field", () => {
		expect(inspectPayload({ model: "synthetic", instructions: rules, system: "", messages: [] }, rules)).toEqual(unknown("ambiguous-format"));
	});

	test("does not mutate frozen requests or context", () => {
		const payload = Object.freeze({ model: "synthetic", messages: Object.freeze([
			Object.freeze({ role: "system", content: Object.freeze([Object.freeze({ type: "text", text: rules })]) }),
		]) });
		expect(inspectPayload(payload, rules)).toEqual(known(1));
		expect(inspectContext(Object.freeze([rules]), rules)).toEqual(known(1));
		expect(payload.messages[0].content[0].text).toBe(rules);
	});
});

function observation(stage: "context" | "request", atMs: number, copies: number): Observation {
	return { stage, atMs, mode: "full", result: { kind: "known", copies } };
}
const prepared: Observation = { stage: "prepare", atMs: now - 10, mode: "full", result: { kind: "inserted" } };
const success = observation("request", now - 5, 1);

describe("seven day summary", () => {
	test("separates preparation calls, returned insertions, context checks and requests", () => {
		const summary = summarize([
			prepared, observation("context", now - 9, 1),
			observation("request", now - 8, 0), observation("request", now - 7, 2), success,
			{ stage: "request", atMs: now - 4, mode: "full", result: unknown("unsupported-format") },
		] as Observation[], now);
		expect(summary.counts).toEqual({ load: 0, prepare: 1, revive: 0, context: 1, request: 4, spawn: 0 });
		expect(summary.insertions).toBe(1);
		expect(summary.checks.context).toEqual({ known: 1, missing: 0, duplicates: 0, unknown: 0 });
		expect(summary.checks.request).toEqual({ known: 3, missing: 1, duplicates: 1, unknown: 1 });
		expect(summary.latest.request?.atMs).toBe(now - 4);
		expect(summary.current.status).toBe("unknown");
	});

	test("only a request proves success; stage time is not last successful request time", () => {
		expect(summarize([prepared], now).current.status).toBe("pending");
		expect(summarize([prepared, observation("context", now - 1, 1)], now).current.status).toBe("pending");
		const summary = summarize([prepared, success, { ...prepared, atMs: now }], now);
		expect(summary.current).toEqual({ status: "pending", observation: { ...prepared, atMs: now } });
		expect(summary.lastSuccessfulRequest?.atMs).toBe(now - 5);
	});

	test.each([
		[{ stage: "revive", result: { kind: "discarded" } }, "unknown"],
		[{ stage: "request", result: unknown("incomplete-payload") }, "unknown"],
		[{ stage: "request", result: unknown("transport-unobserved") }, "unknown"],
		[{ stage: "context", result: unknown("unsupported-format") }, "unknown"],
		[{ stage: "load", result: { kind: "loaded" } }, "pending"],
		[{ stage: "load", result: unknown("rules-unavailable") }, "rules-error"],
		[{ stage: "prepare", result: unknown("rules-unavailable") }, "rules-error"],
		[{ stage: "prepare", result: { kind: "skipped" } }, "unknown"],
		[{ stage: "request", result: unknown("rules-unavailable") }, "rules-error"],
		[{ stage: "request", result: known(0) }, "missing"],
		[{ stage: "request", result: known(3) }, "duplicate"],
	] as const)("invalidates earlier success on %p", (next, status) => {
		const summary = summarize([success, { ...next, mode: "full", atMs: now } as Observation], now);
		expect(summary.current.status).toBe(status);
		expect(summary.lastSuccessfulRequest?.atMs).toBe(now - 5);
	});

	test("off hides the indicator without turning expected absence into a fault", () => {
		const summary = summarize([success, { stage: "prepare", atMs: now, mode: "off", result: { kind: "skipped" } }], now);
		expect(summary.current.status).toBe("off");
		const offCheck: Observation = { stage: "request", atMs: now, mode: "off", result: { kind: "known", copies: 0 } };
		expect(summarize([offCheck], now).checks.request.missing).toBe(0);
		expect(summarize([offCheck, { ...prepared, atMs: now }], now).current.status).toBe("pending");
	});

	test("starts unknown when there are no observations; confirmed spawn alone proves no request", () => {
		expect(summarize([], now).current).toEqual({ status: "unknown" });
		expect(summarize([{ stage: "spawn", atMs: now, mode: "full", result: { kind: "confirmed" } }], now).current.status).toBe("unknown");
	});

	test("excludes the exact 168h boundary and future events even in an unordered stream", () => {
		const summary = summarize([
			observation("request", now, 0), success,
			observation("request", now - 168 * hour, 2),
			observation("request", now - 168 * hour + 1, 1),
			observation("request", now + 1, 1),
		], now);
		expect(summary.counts.request).toBe(3);
		expect(summary.current.status).toBe("missing");
		expect(summary.lastSuccessfulRequest?.atMs).toBe(now - 5);
	});

	test("consumes an iterable once and retains only compact aggregates, not all observations", () => {
		function* observations(): Generator<Observation> {
			for (let index = 0; index < 10_000; index++) yield observation("request", now - 10_000 + index, 1);
		}
		const summary = summarize(observations(), now);
		expect(summary.counts.request).toBe(10_000);
		expect(summary.current.status).toBe("verified");
		expect(summary.latest.request?.atMs).toBe(now - 1);
		expect(JSON.stringify(summary).length).toBeLessThan(2000);
	});
});
