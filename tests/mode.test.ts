import { describe, expect, test } from "bun:test";
import { isEnabled, parseCommand } from "../extensions/mode";

function entry(mode: unknown) {
	return { type: "custom", customType: "ponytail-mode", data: { mode } };
}

describe("isEnabled", () => {
	test("starts enabled without a valid history entry", () => {
		expect(isEnabled([])).toBe(true);
		expect(isEnabled([entry("invalid"), null, {}])).toBe(true);
	});

	test("uses the last valid entry, ignoring later corruption", () => {
		expect(isEnabled([entry("full"), entry("off"), entry("invalid")])).toBe(false);
		expect(isEnabled([entry("off"), entry("full")])).toBe(true);
	});

	test.each(["lite", "ultra"])("treats legacy %s as enabled", (mode) => {
		expect(isEnabled([entry("off"), entry(mode)])).toBe(true);
		expect(isEnabled([entry(mode), entry("off")])).toBe(false);
	});

	test("ignores unrelated entries and incomplete or malformed data", () => {
		const invalid: unknown[] = [
			null, undefined, false, 0, "off", [], {},
			{ type: "message", customType: "ponytail-mode", data: { mode: "full" } },
			{ type: "custom", customType: "other", data: { mode: "full" } },
			{ customType: "ponytail-mode", data: { mode: "full" } },
			{ type: "custom", data: { mode: "full" } },
			{ type: "custom", customType: "ponytail-mode" },
			{ type: "custom", customType: "ponytail-mode", data: null },
			{ type: "custom", customType: "ponytail-mode", data: "full" },
			{ type: "custom", customType: "ponytail-mode", data: {} },
			entry(undefined), entry(null), entry(true), entry(1), entry({}), entry([]),
			entry("on"), entry("FULL"), entry(" full "),
		];
		for (const value of invalid) {
			expect(isEnabled([entry("off"), value])).toBe(false);
			expect(isEnabled([value])).toBe(true);
		}
	});

	test("reads only the supplied branch without retaining session state", () => {
		const shared = entry("full");
		const selected = [shared, entry("off")];
		const sibling = [shared, entry("full")];
		expect(isEnabled(selected)).toBe(false);
		expect(isEnabled(sibling)).toBe(true);
		expect(isEnabled(selected)).toBe(false);
		expect(isEnabled([])).toBe(true);
	});

	test("does not mutate the branch or its records", () => {
		const off = Object.freeze({
			type: "custom", customType: "ponytail-mode", data: Object.freeze({ mode: "off" }),
		});
		const branch = Object.freeze([Object.freeze(entry("full")), off]);
		expect(isEnabled(branch)).toBe(false);
		expect(branch).toEqual([entry("full"), entry("off")]);
	});
});

describe("parseCommand", () => {
	test.each([
		["on", "on"], ["off", "off"], ["status", "status"], ["doctor", "doctor"],
		[" \ton\n", "on"], ["\noff\t ", "off"], [" status ", "status"],
		["", "status"], [" \t\n", "status"],
	] as const)("parses %p as %s", (input, expected) => {
		expect(parseCommand(input)).toBe(expected);
	});

	test.each([
		"lite", "full", "ultra", "default full", "on extra", "off extra", "status extra",
		"onn", "ON", "enable", "/ponytail on", "turn ponytail off", "please review this code",
	])("rejects %p without interpreting chat text as a command", (input) => {
		expect(parseCommand(input)).toBe("invalid");
	});
});
