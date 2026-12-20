import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { historyId, openHistory, type History, type Scope } from "../extensions/history";
import type { Observation } from "../extensions/evidence";

const hour = 3_600_000;
const start = 2_000_000_000_000;
const roots: string[] = [];
const histories: History[] = [];
function profile(): string {
	const root = mkdtempSync(join(tmpdir(), "ponytail-history-"));
	roots.push(root);
	return root;
}
function open(root: string | undefined, clock = () => start): History {
	const history = openHistory(root, clock);
	histories.push(history);
	return history;
}
const self: Scope = { sessionId: "synthetic-session", runId: "synthetic-run", agentId: "registry-main", role: "main" };
const request = (atMs = start, copies = 1): Observation => ({ atMs, stage: "request", mode: "full", result: { kind: "known", copies } });
const child = (id: string, overrides: Partial<Scope> = {}): Scope => ({ ...self, agentId: id, role: "sdd-implementer", parent: { sessionId: self.sessionId!, agentId: self.agentId }, ...overrides });
const dbPath = (root: string) => join(root, "ponytail-diagnostics", "history.sqlite");
function sql(root: string): Database { return new Database(dbPath(root), { create: false }); }
afterEach(() => {
	for (const history of histories.splice(0)) history.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("private seven-day history", () => {
	test("excludes the exact TTL boundary, filters reads and physically cleans hourly and after idle", () => {
		const root = profile();
		let now = start;
		const h = open(root, () => now);
		h.record(self, request(start - 168 * hour - 1));
		h.record(self, request(start - 168 * hour));
		h.record(self, request(start - 168 * hour + 1));
		h.record(self, request(start));
		expect(h.snapshot(self).window.counts.request).toBe(2);
		expect(h.snapshot(self).availability).toBe("disk");
		expect(h.snapshot(self).complete).toBe(true);
		now++;
		expect(h.snapshot(self).window.counts.request).toBe(1);
		now = start + hour;
		h.snapshot(self);
		using db = sql(root);
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 1 });
		h.close();
		now = start + 200 * hour;
		const reopened = open(root, () => now);
		expect(reopened.snapshot(self).window.counts.request).toBe(0);
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 0 });
	});

	test("reopening retains history but never treats yesterday's run as current", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		h.close();
		const resumed = open(root);
		const next = { ...self, runId: "next-process" };
		const snapshot = resumed.snapshot(next);
		expect(snapshot.window.counts.request).toBe(1);
		expect(snapshot.current.current.status).toBe("unknown");
		resumed.record(next, request(start, 0));
		expect(resumed.snapshot(next).window.counts.request).toBe(2);
		expect(resumed.snapshot(next).current.current.status).toBe("missing");
	});

	test("doctor reads do not write events or count one fact twice across connections", () => {
		const root = profile();
		const first = open(root);
		const second = open(root);
		first.record(self, request());
		second.record(self, { atMs: start, stage: "prepare", mode: "full", result: { kind: "inserted" } });
		for (let index = 0; index < 3; index++) {
			const snapshot = first.snapshot(self);
			expect(snapshot.window.counts.request).toBe(1);
			expect(snapshot.window.counts.prepare).toBe(1);
			expect(snapshot.current.current.status).toBe("pending");
		}
		using db = sql(root);
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 2 });
	});

	test("separates profiles and locks a handle to its owner, not model supplied scope", () => {
		const a = open(profile());
		const b = open(profile());
		a.record(self, request());
		expect(b.snapshot(self).window.counts.request).toBe(0);
		const foreign = { ...self, sessionId: "foreign-session" };
		a.record(foreign, request(start, 0));
		const denied = a.snapshot(foreign);
		expect(denied.window.counts.request).toBe(0);
		expect(denied.complete).toBe(false);
		expect(denied.reason).toBe("scope-mismatch");
		expect(a.snapshot(self).window.counts.request).toBe(1);
	});

	test("uses session plus stable registry identity; role peers cannot hide a silent launch", () => {
		const root = profile();
		const parent = open(root);
		parent.record(self, request());
		const silent = child("registry-silent");
		const good = child("registry-good");
		parent.record(silent, { atMs: start, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
		parent.record(good, { atMs: start, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
		open(root).record(good, request());
		const otherSession = { ...self, sessionId: "unrelated-session" };
		open(root).record(child("registry-silent", { sessionId: otherSession.sessionId, parent: { sessionId: otherSession.sessionId, agentId: self.agentId } }), request());
		const result = parent.snapshot(self);
		expect(result.agents).toHaveLength(2);
		expect(result.agents.find(a => a.agentId === historyId("registry-silent"))?.coverage).toBe("no-observations");
		expect(result.agents.find(a => a.agentId === historyId("registry-silent"))?.current.current.status).toBe("unknown");
		expect(result.agents.find(a => a.agentId === historyId("registry-good"))?.current.current.status).toBe("verified");
		expect(result.current.current.status).toBe("verified");
		const childView = open(root).snapshot(good);
		expect(childView.agents).toEqual([]);
		expect(childView.window.counts.request).toBe(1);
	});

	test("does not turn a later spawn into a request result, preserves per-agent ordering", () => {
		const root = profile();
		const parent = open(root);
		parent.record(self, request());
		const agent = child("registry-agent");
		parent.record(agent, request(start, 0));
		parent.record(agent, { atMs: start, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
		expect(parent.snapshot(self).agents[0].current.current.status).toBe("missing");
		parent.record(agent, request());
		expect(parent.snapshot(self).agents[0].current.current.status).toBe("verified");
		parent.close();
		expect(open(root).snapshot(self).agents[0].current.current.status).toBe("verified");
	});

	test("rejects unconfirmed cross-session parent links and never exposes grandchildren", () => {
		const root = profile();
		const parent = open(root);
		parent.record(self, request());
		parent.record(child("bad", { parent: { sessionId: "other", agentId: self.agentId } }), request());
		open(root).record(child("grandchild", { parent: { sessionId: self.sessionId!, agentId: "registry-child" } }), request());
		expect(parent.snapshot(self).agents).toEqual([]);
		expect(parent.snapshot(self).complete).toBe(false);
	});

	test.each([undefined, "no-session"])("keeps ephemeral observations in memory without creating history: %p", kind => {
		const root = profile();
		const scope = { ...self, sessionId: kind === "no-session" ? undefined : self.sessionId };
		const h = open(kind === undefined ? undefined : root);
		h.record(scope, request());
		const snapshot = h.snapshot(scope);
		expect(snapshot.availability).toBe("memory");
		expect(snapshot.complete).toBe(false);
		expect(snapshot.current.counts.request).toBe(1);
		expect(existsSync(join(root, "ponytail-diagnostics"))).toBe(false);
	});

	test("unavailable storage retains scoped facts across close and reopen without crossing profile session or run", () => {
		const root = join(profile(), "missing-profile");
		let now = start;
		const first = open(root, () => now);
		first.record(self, request());
		first.record(child("silent"), { atMs: start, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
		first.close();
		const resumed = open(root, () => now);
		expect(resumed.snapshot(self).current.current.status).toBe("verified");
		expect(resumed.snapshot(self).agents[0].coverage).toBe("no-observations");
		open(root).record(child("silent"), request(start, 0));
		expect(resumed.snapshot(self).agents[0].current.current.status).toBe("missing");
		expect(open(root).snapshot({ ...self, sessionId: "B" }).agents).toEqual([]);
		expect(open(join(profile(), "missing-profile")).snapshot(self).window.counts.request).toBe(0);
		expect(open(root).snapshot({ ...self, runId: "another-run" }).current.counts.request).toBe(0);
		now += 168 * hour;
		expect(resumed.snapshot(self).window.counts.request).toBe(0);
		expect(resumed.snapshot(self).agents).toEqual([]);
	});

	test("recovered disk does not hide or replay facts that could only be retained in memory", () => {
		const root = join(profile(), "temporarily-missing");
		const first = open(root);
		first.record(self, request(start, 0));
		first.record(child("silent"), { atMs: start, mode: "full", stage: "spawn", result: { kind: "confirmed" } });
		first.close(); mkdirSync(root);
		const recovered = open(root);
		recovered.record(self, request());
		for (let index = 0; index < 2; index++) {
			const snapshot = recovered.snapshot(self);
			expect(snapshot.window.counts.request).toBe(2);
			expect(snapshot.current.current.status).toBe("verified");
			expect(snapshot.agents[0].coverage).toBe("no-observations");
			expect(snapshot.complete).toBe(false);
		}
		using db = sql(root);
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 1 });
	});

	test.each([false, true])("recovered disk preserves only lost unsaved evidence markers: persisted=%p", persisted => {
		const root = persisted ? profile() : join(profile(), "recoverable");
		let now = start;
		const first = open(root, () => now);
		first.record(self, request());
		first.close();
		const elsewhere = open(join(profile(), "unavailable"));
		for (let index = 0; index < 10_000; index++) elsewhere.record(self, request());
		if (!persisted) mkdirSync(root);
		const nextRun = { ...self, runId: "recovered-run" };
		const recovered = open(root, () => now);
		const snapshot = recovered.snapshot(nextRun);
		expect(snapshot.availability).toBe("disk");
		expect(snapshot.window.counts.request).toBe(persisted ? 1 : 0);
		expect(snapshot.complete).toBe(persisted);
		expect(snapshot.reason).toBe(persisted ? undefined : "limit");
		now += 168 * hour;
		expect(recovered.snapshot(nextRun).complete).toBe(true);
	});

	test("a busy database falls back immediately with current facts and no replay duplicates", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		using lock = sql(root);
		lock.run("BEGIN EXCLUSIVE");
		try {
			const before = performance.now();
			h.record(self, request(start, 0));
			const snapshot = h.snapshot(self);
			expect(performance.now() - before).toBeLessThan(250);
			expect(snapshot.availability).toBe("memory");
			expect(snapshot.complete).toBe(false);
			expect(snapshot.current.counts.request).toBe(2);
			expect(snapshot.current.current.status).toBe("missing");
		} finally { lock.run("ROLLBACK"); }
		expect(h.snapshot(self).current.counts.request).toBe(2);
		expect(lock.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 1 });
	});

	test("preserves corrupt and unrelated databases byte for byte", () => {
		for (const foreignSqlite of [false, true]) {
			const root = profile();
			mkdirSync(join(root, "ponytail-diagnostics"), { mode: 0o700 });
			if (foreignSqlite) {
				using foreign = new Database(dbPath(root));
				foreign.run("CREATE TABLE unrelated (secret TEXT); INSERT INTO unrelated VALUES ('synthetic')");
			} else writeFileSync(dbPath(root), "not a database");
			chmodSync(dbPath(root), 0o600);
			const before = readFileSync(dbPath(root));
			const h = open(root);
			h.record(self, request());
			expect(h.snapshot(self).availability).toBe("memory");
			expect(h.snapshot(self).current.counts.request).toBe(1);
			expect(readFileSync(dbPath(root))).toEqual(before);
		}
	});

	test.each(["directory", "database", "hardlink", "journal"])("refuses suspicious %s without touching its target", kind => {
		const root = profile();
		const target = join(root, "foreign-target");
		writeFileSync(target, "synthetic untouched target");
		const dir = join(root, "ponytail-diagnostics");
		if (kind === "directory") symlinkSync(root, dir);
		else {
			mkdirSync(dir, { mode: 0o700 });
			if (kind === "hardlink") linkSync(target, dbPath(root));
			else if (kind === "journal") symlinkSync(target, `${dbPath(root)}-journal`);
			else symlinkSync(target, dbPath(root));
		}
		const h = open(root);
		h.record(self, request());
		expect(h.snapshot(self).availability).toBe("memory");
		expect(readFileSync(target, "utf8")).toBe("synthetic untouched target");
	});

	test("detects live file replacement and keeps current facts without mutating the substitute", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		renameSync(dbPath(root), `${dbPath(root)}.old`);
		writeFileSync(dbPath(root), "foreign replacement", { mode: 0o600 });
		h.record(self, request(start, 0));
		expect(h.snapshot(self).current.counts.request).toBe(2);
		expect(h.snapshot(self).complete).toBe(false);
		expect(readFileSync(dbPath(root), "utf8")).toBe("foreign replacement");
	});

	test("does not follow a profile symlink or a replaced private directory", () => {
		const root = profile();
		const target = profile();
		const linked = join(root, "linked-profile");
		symlinkSync(target, linked);
		const h = open(linked);
		h.record(self, request());
		expect(h.snapshot(self).availability).toBe("memory");
		expect(existsSync(join(target, "ponytail-diagnostics"))).toBe(false);
		const live = open(root);
		live.record(self, request());
		renameSync(join(root, "ponytail-diagnostics"), join(root, "old-history"));
		symlinkSync(target, join(root, "ponytail-diagnostics"));
		live.record(self, request(start, 0));
		expect(live.snapshot(self).current.current.status).toBe("missing");
		expect(live.snapshot(self).complete).toBe(false);
		expect(readdirSync(target)).toEqual([]);
	});

	test("does not create missing profile ancestors or use a non-private directory", () => {
		const root = profile();
		const absent = join(root, "absent", "profile");
		const missing = open(absent);
		missing.record(self, request());
		expect(missing.snapshot(self).availability).toBe("memory");
		expect(existsSync(join(root, "absent"))).toBe(false);
		mkdirSync(join(root, "ponytail-diagnostics"), { mode: 0o755 });
		const unsafe = open(root);
		unsafe.record(self, request());
		expect(unsafe.snapshot(self).complete).toBe(false);
		expect(existsSync(dbPath(root))).toBe(false);
	});

	test("stores only validated scalar facts, never raw scope, task, payload or error text", () => {
		const root = profile();
		const h = open(root);
		const secret = "SYNTHETIC_PRIVATE_PAYLOAD_777";
		const scope = { ...self, sessionId: `/synthetic/path/${secret}`, agentId: `task-${secret}`, role: secret, task: secret, token: secret } as unknown as Scope;
		const observed = { ...request(), payload: secret, result: { kind: "known", copies: 1, message: secret } };
		h.record(scope, observed);
		const snapshot = h.snapshot(scope);
		expect(snapshot.window.counts.request).toBe(1);
		expect(JSON.stringify(snapshot)).not.toContain(secret);
		expect(lstatSync(join(root, "ponytail-diagnostics")).mode & 0o777).toBe(0o700);
		for (const file of readdirSync(join(root, "ponytail-diagnostics"))) {
			expect(readFileSync(join(root, "ponytail-diagnostics", file)).includes(Buffer.from(secret))).toBe(false);
			expect(lstatSync(join(root, "ponytail-diagnostics", file)).mode & 0o077).toBe(0);
		}
	});

	test("invalid runtime facts cannot poison summaries or leak arbitrary reason codes", () => {
		const h = open(profile());
		for (const invalid of [request(start, -1), request(start, 1.5), request(NaN), { ...request(), result: { kind: "unknown", reason: "SYNTHETIC_SECRET" } }, { ...request(), stage: "untrusted" }]) {
			h.record(self, invalid as Observation);
		}
		const snapshot = h.snapshot(self);
		expect(snapshot.window.counts.request).toBe(0);
		expect(snapshot.complete).toBe(false);
		expect(JSON.stringify(snapshot)).not.toContain("SYNTHETIC_SECRET");
	});

	test("keeps every SDD role and historical launch separate after a process restart", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		const roles = ["sdd-implementer", "sdd-escalation-implementer", "sdd-reviewer", "sdd-rereviewer", "sdd-final-reviewer"] as const;
		for (const role of roles) h.record(child(`registry-${role}`, { role }), { atMs: start, stage: "spawn", mode: "full", result: { kind: "confirmed" } });
		expect(h.snapshot(self).agents.map(a => a.role).sort()).toEqual([...roles].sort());
		const restarted = open(root).snapshot({ ...self, runId: "new-run" });
		expect(restarted.agents).toHaveLength(5);
		expect(restarted.agents.every(a => a.coverage === "historical")).toBe(true);
		expect(restarted.agents.every(a => a.current.counts.spawn === 0)).toBe(true);
	});

	test("validates disk rows without leaking invalid reasons or claiming complete coverage", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		using db = sql(root);
		db.query("UPDATE events SET kind = 'unknown', copies = NULL, reason = ?").run("SYNTHETIC_DISK_ERROR");
		h.close();
		const snapshot = open(root).snapshot(self);
		expect(snapshot.window.counts.request).toBe(0);
		expect(snapshot.complete).toBe(false);
		expect(snapshot.reason).toBe("invalid-data");
		expect(JSON.stringify(snapshot)).not.toContain("SYNTHETIC_DISK_ERROR");
	});

	test("expiry deletes only this format and never follows a newly introduced trigger", () => {
		const root = profile();
		let now = start;
		const h = open(root, () => now);
		h.record(self, request());
		using db = sql(root);
		db.run("CREATE TABLE foreign_data (value TEXT); INSERT INTO foreign_data VALUES ('untouched'); CREATE TRIGGER foreign_trigger AFTER DELETE ON events BEGIN DELETE FROM foreign_data; END");
		now += 169 * hour;
		expect(h.snapshot(self).complete).toBe(false);
		expect(db.query("SELECT value FROM foreign_data").all()).toEqual([{ value: "untouched" }]);
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 1 });
	});

	test("does not expire unknown format records", () => {
		const root = profile();
		let now = start;
		const h = open(root, () => now);
		h.record(self, request());
		using db = sql(root);
		db.run("UPDATE events SET version = 2");
		now += 169 * hour;
		h.snapshot(self);
		expect(db.query("SELECT version FROM events").all()).toEqual([{ version: 2 }]);
	});

	test("a read-only profile remains untouched and yields memory facts", () => {
		const root = profile();
		chmodSync(root, 0o500);
		try {
			const h = open(root);
			h.record(self, request());
			expect(h.snapshot(self).availability).toBe("memory");
			expect(h.snapshot(self).current.counts.request).toBe(1);
			expect(existsSync(dbPath(root))).toBe(false);
		} finally { chmodSync(root, 0o700); }
	});

	test("a failed read preserves child facts already observed through another connection", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		open(root).record(child("remote-child"), request(start, 0));
		expect(h.snapshot(self).agents[0].current.current.status).toBe("missing");
		using lock = sql(root);
		lock.run("BEGIN EXCLUSIVE");
		try {
			const snapshot = h.snapshot(self);
			expect(snapshot.complete).toBe(false);
			expect(snapshot.agents[0].current.current.status).toBe("missing");
			expect(snapshot.agents[0].current.counts.request).toBe(1);
		} finally { lock.run("ROLLBACK"); }
	});

	test("truncation preserves newer missing results at the same time, including fallback", () => {
		const root = profile();
		const h = open(root);
		h.record(self, request());
		using db = sql(root);
		const insert = db.query("INSERT INTO events (id, version, package, session, run, agent, parent, role, at, mode, stage, kind, copies, reason) SELECT ?, version, package, session, run, agent, parent, role, at, mode, stage, kind, 0, reason FROM events LIMIT 1");
		db.transaction(() => { for (let i = 0; i < 10_000; i++) insert.run(`generated-${i}`); })();
		const snapshot = h.snapshot(self);
		expect(snapshot.complete).toBe(false);
		expect(snapshot.reason).toBe("limit");
		expect(snapshot.window.counts.request).toBe(10_000);
		expect(snapshot.current.current.status).toBe("missing");
		expect(snapshot.current.checks.request.missing).toBe(10_000);
		db.run("BEGIN EXCLUSIVE");
		try {
			const fallback = h.snapshot(self);
			expect(fallback.availability).toBe("memory");
			expect(fallback.complete).toBe(false);
			expect(fallback.current.current.status).toBe("missing");
			expect(fallback.current.counts.request).toBe(10_000);
			h.record(self, request());
			expect(h.snapshot(self).current.current.status).toBe("verified");
			h.record(self, request(start, 0));
			expect(h.snapshot(self).current.current.status).toBe("missing");
		} finally { db.run("ROLLBACK"); }
		expect(h.snapshot(self).current.current.status).toBe("missing");
		expect(db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 10_001 });
	});
});
