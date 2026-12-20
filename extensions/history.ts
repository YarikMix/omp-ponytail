import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, type Stats } from "node:fs";
import { join } from "node:path";
import { version as packageVersion } from "../package.json";
import { summarize, type Observation, type Summary } from "./evidence";

export type Role = "main" | "other" | "sdd-implementer" | "sdd-escalation-implementer" | "sdd-reviewer" | "sdd-rereviewer" | "sdd-final-reviewer";
export interface Scope {
	readonly sessionId?: string;
	readonly runId: string;
	readonly agentId: string;
	readonly parent?: { readonly sessionId: string; readonly agentId: string };
	readonly role: Role;
}
export type HistoryReason = "no-profile" | "no-session" | "storage-unavailable" | "scope-mismatch" | "invalid-data" | "limit" | "closed";
export interface AgentHistory {
	agentId: string;
	role: Role;
	window: Summary;
	current: Summary;
	coverage: "observed" | "no-observations" | "historical";
}
export interface HistorySnapshot {
	availability: "disk" | "memory";
	complete: boolean;
	reason?: HistoryReason;
	window: Summary;
	current: Summary;
	agents: AgentHistory[];
}
export interface History {
	record(scope: Scope, observation: Observation): void;
	snapshot(scope: Scope): HistorySnapshot;
	close(): void;
}
const roles: readonly string[] = ["main", "other", "sdd-implementer", "sdd-escalation-implementer", "sdd-reviewer", "sdd-rereviewer", "sdd-final-reviewer"];
const reasons = ["rules-unavailable", "unsupported-format", "incomplete-payload", "ambiguous-format", "transport-unobserved"];
const ttlMs = 168 * 3_600_000;
const limit = 10_000;
type Identity = { session: string; run: string; agent: string; parent: string | null; role: Role };
type Entry = Identity & { id: string; observation: Observation };
type MemoryEntry = Entry & { group: string; persisted: boolean; sequence: number };
interface ProcessMemory { entries: Map<string, MemoryEntry>; truncated: Map<string, number>; sequence: number; overflowAtMs?: number }
const memoryKey = Symbol.for("ponytail.diagnostics.memory.v1");
const processState = globalThis as typeof globalThis & { [memoryKey]?: ProcessMemory };
// Соединения закрываются при переключении и /reload; обезличенные факты живут до TTL.
const memory = processState[memoryKey] ??= { entries: new Map(), truncated: new Map(), sequence: 0 };
function memorySession(group: string, key: Identity): string {
	return historyId(`${group}:${key.session}`);
}
function pruneMemory(atMs: number): void {
	for (const [id, entry] of memory.entries) if (entry.observation.atMs <= atMs - ttlMs) memory.entries.delete(id);
	for (const [id, at] of memory.truncated) if (at <= atMs - ttlMs) memory.truncated.delete(id);
	if (memory.overflowAtMs !== undefined && memory.overflowAtMs <= atMs - ttlMs) memory.overflowAtMs = undefined;
	while (memory.entries.size > limit) {
		const [id, entry] = memory.entries.entries().next().value!;
		memory.entries.delete(id);
		if (!entry.persisted) memory.truncated.set(memorySession(entry.group, entry), atMs);
	}
	while (memory.truncated.size > limit) {
		memory.truncated.delete(memory.truncated.keys().next().value!);
		memory.overflowAtMs = atMs;
	}
}
const tableSql = "CREATE TABLE events (id TEXT PRIMARY KEY, version INTEGER NOT NULL, package TEXT NOT NULL, session TEXT NOT NULL, run TEXT NOT NULL, agent TEXT NOT NULL, parent TEXT, role TEXT NOT NULL, at INTEGER NOT NULL, mode TEXT NOT NULL, stage TEXT NOT NULL, kind TEXT NOT NULL, copies INTEGER, reason TEXT)";
const indexes = [
	"CREATE INDEX events_agent_time ON events (session, agent, at)",
	"CREATE INDEX events_parent_time ON events (session, parent, at)",
	"CREATE INDEX events_expiry ON events (version, at)",
];
const applicationId = 0x50545932;
const sqliteNoFollow = 0x01000000;
type Row = Identity & { id: string; version: number; package: string; at: number; mode: Observation["mode"]; stage: Observation["stage"]; kind: string; copies: number | null; reason: string | null; sequence: number };

function sameFile(a: Stats, b: Stats): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}
function checked(path: string, directory: boolean): Stats {
	const stat = lstatSync(path);
	if (stat.uid !== process.getuid!() || (directory ? !stat.isDirectory() || (stat.mode & 0o777) !== 0o700 : !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0)) throw new Error("unsafe-history");
	return stat;
}
function readSchemaVersion(db: Database): number {
	const row = db.query("PRAGMA schema_version").get();
	if (!row || typeof row !== "object" || !("schema_version" in row) || typeof row.schema_version !== "number") throw new Error("invalid-schema-version");
	return row.schema_version;
}
function hasCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
function validateSchema(db: Database): void {
	const app = db.query("PRAGMA application_id").get() as { application_id: number };
	const version = db.query("PRAGMA user_version").get() as { user_version: number };
	if (app.application_id !== applicationId || version.user_version !== 1) throw new Error("foreign-history");
	const schema = db.query("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").all() as { sql: string }[];
	const expected = [tableSql, ...indexes].sort();
	if (schema.length !== expected.length || schema.map(row => row.sql).sort().some((sql, index) => sql !== expected[index])) throw new Error("foreign-schema");
}
function readRow(row: Row): Entry | undefined {
	if (row.version !== 1 || typeof row.package !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(row.package)) return;
	for (const id of [row.session, row.run, row.agent]) if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) return;
	if (row.parent !== null && (typeof row.parent !== "string" || !/^[a-f0-9]{64}$/.test(row.parent))) return;
	if (!roles.includes(row.role) || typeof row.id !== "string" || row.id.length > 128) return;
	const result: Record<string, unknown> = { kind: row.kind };
	if (row.kind === "known") {
		if (row.reason !== null) return;
		result.copies = row.copies;
	} else if (row.kind === "unknown") {
		if (row.copies !== null) return;
		result.reason = row.reason;
	} else if (row.copies !== null || row.reason !== null) return;
	const observation = cleanObservation({ atMs: row.at, mode: row.mode, stage: row.stage, result } as Observation);
	if (!observation) return;
	return { id: row.id, session: row.session, run: row.run, agent: row.agent, parent: row.parent, role: row.role, observation };
}

export function historyId(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}
function identity(scope: Scope): Identity | undefined {
	if (!scope || typeof scope.runId !== "string" || !scope.runId || typeof scope.agentId !== "string" || !scope.agentId) return;
	if (scope.sessionId !== undefined && (typeof scope.sessionId !== "string" || !scope.sessionId)) return;
	if (scope.parent && (scope.parent.sessionId !== scope.sessionId || typeof scope.parent.agentId !== "string" || !scope.parent.agentId)) return;
	return { session: historyId(scope.sessionId ?? ""), run: historyId(scope.runId), agent: historyId(scope.agentId), parent: scope.parent ? historyId(scope.parent.agentId) : null, role: roles.includes(scope.role) ? scope.role : "other" };
}
function cleanObservation(value: Observation): Observation | undefined {
	if (!value || !Number.isSafeInteger(value.atMs) || value.atMs < 0 || (value.mode !== "full" && value.mode !== "off") || !value.result) return;
	const { atMs, mode, stage, result } = value;
	if (result.kind === "unknown") {
		if (!reasons.includes(result.reason)) return;
		if ((stage === "load" || stage === "prepare") && result.reason === "rules-unavailable") return { atMs, mode, stage, result: { kind: "unknown", reason: "rules-unavailable" } };
		if (stage === "request" || stage === "context") return { atMs, mode, stage, result: { kind: "unknown", reason: result.reason } };
		return;
	}
	if ((stage === "request" || stage === "context") && result.kind === "known" && Number.isSafeInteger(result.copies) && result.copies >= 0) return { atMs, mode, stage, result: { kind: "known", copies: result.copies } };
	if (stage === "load" && result.kind === "loaded") return { atMs, mode, stage, result: { kind: "loaded" } };
	if (stage === "prepare" && (result.kind === "inserted" || result.kind === "skipped")) return { atMs, mode, stage, result: { kind: result.kind } };
	if (stage === "revive" && result.kind === "discarded") return { atMs, mode, stage, result: { kind: "discarded" } };
	if (stage === "spawn" && result.kind === "confirmed") return { atMs, mode, stage, result: { kind: "confirmed" } };
}

export function openHistory(agentDir: string | undefined, now: () => number, volatileSessionId?: string): History {
	let owner: Identity | undefined;
	let reason: HistoryReason | undefined;
	let closed = false;
	let db: Database | undefined;
	let initialized = false;
	let guard: (() => void) | undefined;
	let lastCleanupMs = -Infinity;
	let schemaVersion: number | undefined;
	let group = historyId(`profile:${agentDir ?? ""}`);
	function unavailable(): void {
		db?.close();
		db = undefined;
		reason = "storage-unavailable";
	}
	function cleanup(atMs: number): void {
		if (!db || atMs - lastCleanupMs < 3_600_000) return;
		guard!();
		db.transaction(() => {
			guard!();
			db!.query("DELETE FROM events WHERE version = 1 AND at <= ?").run(atMs - ttlMs);
		}).immediate();
		lastCleanupMs = atMs;
	}
	function initialize(): void {
		if (initialized || closed) return;
		initialized = true;
		if (reason === "no-session" || reason === "no-profile") return;
		let fd: number | undefined;
		try {
			const inputRoot = lstatSync(agentDir!);
			if (!inputRoot.isDirectory() || inputRoot.uid !== process.getuid!() || (inputRoot.mode & 0o022)) throw new Error("unsafe-profile");
			const root = realpathSync(agentDir!);
			if (!sameFile(inputRoot, lstatSync(root))) throw new Error("changed-profile");
			const directory = join(root, "ponytail-diagnostics");
			try { mkdirSync(directory, { mode: 0o700 }); }
			catch (error) { if (!hasCode(error, "EEXIST")) throw error; }
			const dirStat = checked(directory, true);
			const path = join(directory, "history.sqlite");
			for (const suffix of ["-journal", "-wal", "-shm"]) {
				try { lstatSync(path + suffix); throw new Error("existing-sidecar"); }
				catch (error) { if (!hasCode(error, "ENOENT")) throw error; }
			}
			let created = false;
			try { fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); created = true; }
			catch (error) {
				if (!hasCode(error, "EEXIST")) throw error;
				checked(path, false);
				fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
			}
			const fileStat = fstatSync(fd);
			guard = () => {
				if (!sameFile(inputRoot, lstatSync(root)) || !sameFile(dirStat, checked(directory, true)) || !sameFile(fileStat, checked(path, false))) throw new Error("changed-history");
				if (db && schemaVersion !== undefined && readSchemaVersion(db) !== schemaVersion) throw new Error("changed-schema");
				for (const suffix of ["-journal", "-wal", "-shm"]) {
					try { checked(path + suffix, false); }
					catch (error) { if (!hasCode(error, "ENOENT")) throw error; }
				}
			};
			guard();
			if (!created) {
				const readonly = new Database(path, 1 | sqliteNoFollow);
				try { readonly.run("PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF"); validateSchema(readonly); }
				finally { readonly.close(); }
			}
			guard();
			db = new Database(path, 2 | sqliteNoFollow);
			guard();
			db.run("PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY");
			if (created) {
				db.transaction(() => {
					db!.run(tableSql);
					for (const sql of indexes) db!.run(sql);
					db!.run(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = 1`);
				})();
			} else validateSchema(db);
			schemaVersion = readSchemaVersion(db);
			cleanup(now());
		} catch { unavailable(); }
		finally { if (fd !== undefined) closeSync(fd); }
	}
	function bind(scope: Scope): Identity | undefined {
		const key = identity(scope);
		if (!key) { reason = "invalid-data"; return; }
		if (!owner) {
			owner = key;
			if (!scope.sessionId) {
				reason = "no-session";
				group = historyId(`${group}:${volatileSessionId ?? randomUUID()}`);
			}
			else if (!agentDir) reason = "no-profile";
			initialize();
		}
		return key;
	}
	function owned(key: Identity): boolean {
		return key.session === owner!.session && key.run === owner!.run && key.agent === owner!.agent && key.parent === owner!.parent && key.role === owner!.role;
	}
	function memoryId(id: string): string { return `${group}:${id}`; }
	function remember(entry: Entry, persisted: boolean): MemoryEntry {
		let fact = memory.entries.get(memoryId(entry.id));
		if (!fact) {
			fact = { ...entry, group, persisted, sequence: memory.sequence++ };
			memory.entries.set(memoryId(entry.id), fact);
		} else if (persisted) fact.persisted = true;
		return fact;
	}
	function visible(entry: MemoryEntry, key: Identity): boolean {
		return entry.group === group && entry.session === key.session && entry.run === key.run &&
			(entry.agent === key.agent || key.role === "main" && entry.parent === key.agent && entry.role.startsWith("sdd-"));
	}
	return {
		record(scope, observation) {
			if (closed) return;
			const key = bind(scope);
			if (!key) return;
			if (!owned(key) && !(owner!.role === "main" && key.session === owner!.session && key.run === owner!.run && key.parent === owner!.agent && key.role.startsWith("sdd-"))) { reason = "scope-mismatch"; return; }
			const clean = cleanObservation(observation);
			if (!clean) { reason = "invalid-data"; return; }
			const atMs = now();
			pruneMemory(atMs);
			if (clean.atMs <= atMs - ttlMs || clean.atMs > atMs) return;
			const id = randomUUID();
			const fact = remember({ ...key, id, observation: clean }, false);
			if (memory.entries.size > limit) pruneMemory(atMs);
			if (db) try {
				cleanup(atMs);
				guard!();
				db.transaction(() => {
					guard!();
					const result = clean.result;
					db!.query("INSERT INTO events (id, version, package, session, run, agent, parent, role, at, mode, stage, kind, copies, reason) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, packageVersion, key.session, key.run, key.agent, key.parent, key.role, clean.atMs, clean.mode, clean.stage, result.kind, result.kind === "known" ? result.copies : null, result.kind === "unknown" ? result.reason : null);
				}).immediate();
				fact.persisted = true;
			} catch { unavailable(); }
		},
		snapshot(scope) {
			const atMs = now();
			const key = bind(scope);
			const empty = (): HistorySnapshot => ({ availability: "memory", complete: false, reason: "scope-mismatch", window: summarize([], atMs), current: summarize([], atMs), agents: [] });
			if (!key || !owned(key)) return empty();
			pruneMemory(atMs);
			const merged = new Map<string, Entry>();
			let truncated = false;
			if (db) try {
				guard!();
				cleanup(atMs);
				const columns = "id, version, package, session, run, agent, parent, role, at, mode, stage, kind, copies, reason, rowid AS sequence";
				const rows = db.query(`SELECT ${columns} FROM events WHERE session = ? AND agent = ? AND at > ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT ?`).all(key.session, key.agent, atMs - ttlMs, atMs, limit + 1) as Row[];
				if (key.role === "main") rows.push(...db.query(`SELECT ${columns} FROM events WHERE session = ? AND parent = ? AND at > ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT ?`).all(key.session, key.agent, atMs - ttlMs, atMs, limit + 1) as Row[]);
				rows.sort((a, b) => b.at - a.at || b.sequence - a.sequence);
				truncated = rows.length > limit;
				rows.length = Math.min(rows.length, limit);
				for (const row of rows.reverse()) {
					const entry = readRow(row);
					if (!entry) { reason = "invalid-data"; continue; }
					merged.set(entry.id, entry);
					if (entry.run === key.run) remember(entry, true);
				}
			} catch { unavailable(); }
			// При доступном диске добавляем лишь несохранённые факты, не обходим SQL-лимит кешем.
			let unsaved = false;
			for (const entry of memory.entries.values()) if ((!db || !entry.persisted) && visible(entry, key) && !merged.has(entry.id)) {
				merged.set(entry.id, entry);
				if (!entry.persisted) unsaved = true;
			}
			if (merged.size > limit) {
				truncated = true;
				while (merged.size > limit) merged.delete(merged.keys().next().value!);
			}
			const entries = [...merged.values()];
			if (unsaved) entries.sort((a, b) => a.observation.atMs - b.observation.atMs ||
				(memory.entries.get(memoryId(a.id))?.sequence ?? 0) - (memory.entries.get(memoryId(b.id))?.sequence ?? 0));
			if (memory.entries.size > limit) pruneMemory(atMs);
			const own = entries.filter(entry => entry.agent === key.agent);
			const agents = new Map<string, Entry[]>();
			if (key.role === "main") for (const entry of entries) {
				if (entry.parent !== key.agent || !entry.role.startsWith("sdd-")) continue;
				const list = agents.get(entry.agent) ?? [];
				list.push(entry);
				agents.set(entry.agent, list);
			}
			let snapshotReason = reason;
			if (unsaved && !snapshotReason) snapshotReason = "storage-unavailable";
			if (truncated || memory.overflowAtMs !== undefined || memory.truncated.has(memorySession(group, key))) snapshotReason = "limit";
			if (closed) snapshotReason = "closed";
			return {
				availability: db ? "disk" : "memory", complete: !!db && !snapshotReason,
				reason: snapshotReason,
				window: summarize(own.map(e => e.observation), atMs),
				current: summarize(own.filter(e => e.run === key.run).map(e => e.observation), atMs),
				agents: [...agents].map(([agentId, list]) => {
					const current = summarize(list.filter(e => e.run === key.run).map(e => e.observation), atMs);
					let coverage: AgentHistory["coverage"] = "observed";
					if (!current.current.observation) coverage = current.counts.spawn ? "no-observations" : "historical";
					return { agentId, role: list[list.length - 1].role, window: summarize(list.map(e => e.observation), atMs), current, coverage };
				}),
			};
		},
		close() { closed = true; db?.close(); db = undefined; },
	};
}
