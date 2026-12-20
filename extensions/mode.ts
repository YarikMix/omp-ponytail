export function isEnabled(branch: readonly unknown[]): boolean {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (
			typeof entry !== "object" || entry === null ||
			!("type" in entry) || entry.type !== "custom" ||
			!("customType" in entry) || entry.customType !== "ponytail-mode" ||
			!("data" in entry)
		) continue;

		const data = entry.data;
		if (typeof data !== "object" || data === null || !("mode" in data)) continue;
		if (data.mode === "off") return false;
		// Старые уровни означают включение единственного набора правил.
		if (data.mode === "full" || data.mode === "lite" || data.mode === "ultra") return true;
	}
	return true;
}

export function parseCommand(args: string): "on" | "off" | "status" | "doctor" | "invalid" {
	const command = args.trim();
	if (command === "") return "status";
	if (command === "on" || command === "off" || command === "status" || command === "doctor") return command;
	return "invalid";
}
