import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import {
	FileSessionStorage,
	isSessionLeaseHeld,
	probeSessionLeases,
	tryAcquireSessionLease,
} from "@oh-my-pi/pi-coding-agent/session/session-storage";
import { getSessionsDir, TempDir } from "@oh-my-pi/pi-utils";
import { daemonClient } from "../../src/daemon/client";
import { DAEMON_TCP_ENV } from "../../src/daemon/protocol";
import { DAEMON_PROTOCOL_VERSION, type DaemonOp } from "../../src/daemon/protocol";
import { SESSION_LEASES_KIND, type SessionOwnerInfo } from "../../src/session/move-control";
import { IsolatedDaemon, waitFor } from "../fixtures/daemon-harness";

const STORAGE = path.join(import.meta.dir, "../../src/session/session-storage.ts");
const CLI = path.join(import.meta.dir, "../../src/cli.ts");

/** A separate realm holding a draft claim, with no journal on disk, until stdin closes or it crashes. */
async function owner(id: string, dir: TempDir) {
	const file = dir.join("draft.jsonl");
	const child = Bun.spawn(
		[
			process.execPath,
			"-e",
			`
import { FileSessionStorage } from ${JSON.stringify(STORAGE)};
const [id, file, cwd] = process.argv.slice(-3);
const release = new FileSessionStorage().claimSession(id, file, { draftCwd: cwd, draftDirectories: [cwd] });
process.stdout.write(release ? "held" : "refused");
for await (const _ of console) {}
release?.();`,
			id,
			file,
			dir.path(),
		],
		{ env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
	);
	const { value } = await child.stdout.getReader().read();
	if (new TextDecoder().decode(value) !== "held") {
		child.stdin.end();
		throw new Error(`Could not claim draft: ${await new Response(child.stderr).text()}`);
	}
	return child;
}

describe("session lease bridge", () => {
	it("keeps same-realm claims refcounted but takes no cross-process lock offline", async () => {
		await using _daemon = await IsolatedDaemon.create(); // Deliberately never started.
		using dir = TempDir.createSync("omp-lease-offline-");
		const storage = new FileSessionStorage();
		const id = Bun.randomUUIDv7();
		const child = await owner(id, dir);
		try {
			expect(isSessionLeaseHeld(id)).toBe(false);
			const first = storage.claimSession(id, dir.join("draft.jsonl"), { draftCwd: dir.path() });
			const second = storage.claimSession(id, dir.join("draft.jsonl"));
			expect(first).not.toBeNull();
			expect(second).not.toBeNull();
			first!();
			expect(tryAcquireSessionLease(id)).toBeNull();
			second!();
			expect(isSessionLeaseHeld(id)).toBe(false);
			expect(fs.readdirSync(dir.path())).toEqual([]);
		} finally {
			child.stdin.end();
			await child.exited;
		}
	}, 15_000);

	it("enrolls an already-open idle draft when its daemon starts later", async () => {
		await using daemon = await IsolatedDaemon.create();
		using dir = TempDir.createSync("omp-lease-late-daemon-");
		const id = Bun.randomUUIDv7();
		const storage = new FileSessionStorage();
		const file = dir.join("draft.jsonl");
		const release = storage.claimSession(id, file, { draftCwd: dir.path() });
		expect(release).not.toBeNull();
		try {
			const peer = await daemonClient();
			daemon.track(peer.welcome.daemon.pid);
			const params = { profile: getSessionsDir(), ids: [id] };
			await waitFor(
				async () => (await peer.call<boolean[]>(SESSION_LEASES_KIND, "probe", params))[0],
				"offline draft enrollment",
			);
			const newCwd = dir.join("new");
			storage.updateSessionOwner(id, file, { draftCwd: newCwd, draftDirectories: [] });
			const { token, owners } = await peer.call<{ token: string; owners: SessionOwnerInfo[] }>(
				SESSION_LEASES_KIND,
				"beginMove",
				{ profile: params.profile },
			);
			try {
				expect(owners).toContainEqual({ id, file, cwd: newCwd, directories: [] });
				expect(() =>
					storage.updateSessionOwner(id, file, { draftCwd: dir.path(), draftDirectories: [] }),
				).toThrow();
			} finally {
				await peer.call(SESSION_LEASES_KIND, "endMove", { token });
			}
		} finally {
			release!();
		}
	}, 15_000);

	it("exposes draft owners, refuses contention and fenced claims, and reclaims a crashed owner's lease", async () => {
		await using _daemon = await IsolatedDaemon.running();
		using dir = TempDir.createSync("omp-lease-broker-");
		const id = "held with spaces/../x";
		const child = await owner(id, dir);
		try {
			expect(probeSessionLeases(["", "free", id])).toEqual({ held: [id], unknown: [] });
			expect(tryAcquireSessionLease(id)).toBeNull();
			const result = Bun.spawnSync([process.execPath, CLI, "session", "lease", "--json", "--", id, "free"], {
				env: process.env,
			});
			expect(result.exitCode, result.stderr.toString()).toBe(0);
			expect(JSON.parse(result.stdout.toString())).toEqual({ held: [id], unknown: [] });
			const client = await daemonClient();
			const { token, owners } = await client.call<{ token: string; owners: SessionOwnerInfo[] }>(
				SESSION_LEASES_KIND,
				"beginMove",
				{ profile: getSessionsDir() },
			);
			try {
				expect(owners).toContainEqual({
					id,
					file: dir.join("draft.jsonl"),
					cwd: dir.path(),
					directories: [dir.path()],
				});
				expect(() => tryAcquireSessionLease("fenced")).toThrow();
				// The draft claim is a bare storage owner, not a movable SessionManager.
				// Its realm must receive the freeze and return that refusal over the control connection.
				await expect(client.call(SESSION_LEASES_KIND, "freeze", { token, ids: [id] })).rejects.toThrow(
					"uncooperative session holder",
				);
			} finally {
				await client.call(SESSION_LEASES_KIND, "endMove", { token });
			}
		} finally {
			child.kill("SIGKILL");
			await child.exited;
		}
		await waitFor(() => isSessionLeaseHeld(id) === false, "crashed draft lease release");
		const next = tryAcquireSessionLease(id);
		expect(next).not.toBeNull();
		next!.release();
	}, 30_000);

	it("keeps a silent endpoint offline without tearing down and recreating the lease bridge", async () => {
		await using _daemon = await IsolatedDaemon.create();
		// Writer claims go offline on indeterminate; bridge survival is what is under test.
		using dir = TempDir.createSync("omp-lease-silent-");
		const storage = new FileSessionStorage();
		// A listener that accepts and never replies: the hello is never answered,
		// so every probe dial pays the full hello timeout before the client gives up.
		let connections = 0;
		let closed = 0;
		const sockets = new Set<net.Socket>();
		const server = net.createServer(socket => {
			connections++;
			sockets.add(socket);
			socket.on("data", () => {});
			socket.on("close", () => {
				closed++;
				sockets.delete(socket);
			});
		});
		const listening = Promise.withResolvers<void>();
		server.once("error", listening.reject);
		server.listen(0, "127.0.0.1", listening.resolve);
		await listening.promise;
		const address = server.address();
		if (typeof address !== "object" || address === null) throw new Error("Silent listener has no port");
		process.env[DAEMON_TCP_ENV] = `127.0.0.1:${address.port}`;
		try {
			const first = storage.claimSession(Bun.randomUUIDv7(), dir.join("draft.jsonl"), { draftCwd: dir.path() });
			expect(first).not.toBeNull();
			// The first claim returns offline at its soft budget while the worker's
			// probe is still outstanding; wait for the hello timeout to destroy that
			// connection, which is when a teardown would recreate the bridge.
			await waitFor(() => closed > 0, "silent endpoint hello timeout", 30_000);
			// Snapshot at the timeout close: the worker's 1s re-probe backoff starts
			// now. A torn-down bridge would be recreated by the next claim and dial
			// again at once; a surviving bridge stays backed off and does not dial.
			const afterFirst = connections;
			const second = storage.claimSession(Bun.randomUUIDv7(), dir.join("draft.jsonl"), { draftCwd: dir.path() });
			expect(second).not.toBeNull();
			const third = storage.claimSession(Bun.randomUUIDv7(), dir.join("draft.jsonl"), { draftCwd: dir.path() });
			expect(third).not.toBeNull();
			// Settle inside the backoff window: long enough for a recreated
			// bridge's prewarm dial to land, short enough that no legitimate
			// re-probe can have fired yet.
			await Bun.sleep(400);
			expect(connections).toBe(afterFirst);
			third!();
			second!();
			first!();
		} finally {
			delete process.env[DAEMON_TCP_ENV];
			for (const socket of sockets) socket.destroy();
			const closing = Promise.withResolvers<void>();
			server.close(() => closing.resolve());
			await closing.promise;
		}
	}, 30_000);

	it("does not permanently fence a profile after an explicit move-fence refusal of updateSessionOwner", async () => {
		await using daemon = await IsolatedDaemon.running();
		using dir = TempDir.createSync("omp-lease-owner-refusal-");
		const storage = new FileSessionStorage();
		const id = Bun.randomUUIDv7();
		const file = dir.join("draft.jsonl");
		const release = storage.claimSession(id, file, { draftCwd: dir.path() });
		expect(release).not.toBeNull();
		try {
			const peer = await daemonClient();
			daemon.track(peer.welcome.daemon.pid);
			// Wait until the lease worker has enrolled the draft claim daemon-side.
			await waitFor(
				async () =>
					(
						await peer.call<boolean[]>(SESSION_LEASES_KIND, "probe", {
							profile: getSessionsDir(),
							ids: [id],
						})
					)[0],
				"draft enrollment before move",
			);
			const { token } = await peer.call<{ token: string; owners: SessionOwnerInfo[] }>(SESSION_LEASES_KIND, "beginMove", {
				profile: getSessionsDir(),
			});
			try {
				// Explicit daemon refusal (updateOwner during a move fence): the
				// location change aborts, but the profile must not be poisoned.
				expect(() =>
					storage.updateSessionOwner(id, file, { draftCwd: dir.join("elsewhere"), draftDirectories: [] }),
				).toThrow();
			} finally {
				await peer.call(SESSION_LEASES_KIND, "endMove", { token });
			}
			// After the fence lifts, the existing writer still asserts held and a
			// fresh unrelated claim in the same profile succeeds (previously
			// failEnrollment poisoned the profile until this lease released).
			const handle = storage.claimSession(id, file, {});
			expect(handle).not.toBeNull();
			handle!();
			const other = tryAcquireSessionLease(Bun.randomUUIDv7());
			expect(other).not.toBeNull();
			other!.assertHeld();
			other!.release();
		} finally {
			release!();
		}
	}, 30_000);

	it("fences an offline writer when its late claim reply is a refusal", async () => {
		// A minimal fake daemon speaking just enough of the control protocol
		// for the lease worker to enroll: hello welcome, then `call` replies.
		// The first claim reply is delayed past the main-side 3s soft budget
		// (the worker heartbeat extends only while fresh; the delay below cuts
		// that window) and answers false, as if another process took the
		// session meanwhile. The writer fell back to an offline lease; the
		// late refusal must fence it (assertHeld throws) instead of being
		// discarded as an unknown result. Full-fidelity would need the real
		// daemon to answer slowly, which it cannot be made to do on demand.
		await using _daemon = await IsolatedDaemon.create();
		using dir = TempDir.createSync("omp-lease-late-refusal-");
		const sockets = new Set<net.Socket>();
		let delayedAnswer: (() => void) | undefined;
		let claimCalls = 0;
		let notifyDelayed: (() => void) | undefined;
		const delayedSeen = new Promise<void>(resolve => (notifyDelayed = resolve));
		let firstClaim = true;
		let releaseDelayedOnCancel = false;
		const server = net.createServer(socket => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			let buffer = "";
			let greeted = false;
			socket.on("data", (chunk: Buffer) => {
				buffer += chunk.toString();
				for (;;) {
					const nl = buffer.indexOf("\n");
					if (nl < 0) break;
					const line = buffer.slice(0, nl);
					buffer = buffer.slice(nl + 1);
					if (!greeted) {
						greeted = true;
						socket.write(
							JSON.stringify({
								v: DAEMON_PROTOCOL_VERSION,
								daemon: { pid: process.pid, build: "0.0.0+0", startedAt: Date.now() },
								caps: { [SESSION_LEASES_KIND]: 1 },
							}) + "\n",
						);
						continue;
					}
					let op: DaemonOp & { id: string };
					try {
						op = JSON.parse(line) as DaemonOp & { id: string };
					} catch {
						continue;
					}
					const reply = (result: unknown) => socket.write(JSON.stringify({ id: op.id, ok: true, result }) + "\n");
					const refuse = (error: string) => socket.write(JSON.stringify({ id: op.id, ok: false, error }) + "\n");
					if (op.op === "ping") reply({ pid: process.pid, build: "0.0.0+0" });
					else if (op.op === "open")
						reply({
							unit: {
								id: "fake-room",
								kind: SESSION_LEASES_KIND,
								scope: { kind: "global" },
								key: "room",
								label: "session leases",
								generation: "1",
								state: "ready",
								pids: [],
								createdAt: Date.now(),
								startedAt: Date.now(),
								restartCount: 0,
								outputBytes: 0,
								leases: 0,
								policy: { hold: "leases", idleMs: 0, onIdle: "stop", restart: "no", survive: "none" },
								supervised: false,
							},
							lease: "fake-lease",
						});
					else if (op.op === "attach") {
						reply({
							unit: {
								id: "fake-room",
								kind: SESSION_LEASES_KIND,
								scope: { kind: "global" },
								key: "room",
								label: "session leases",
								generation: "1",
								state: "ready",
								pids: [],
								createdAt: Date.now(),
								startedAt: Date.now(),
								restartCount: 0,
								outputBytes: 0,
								leases: 0,
								policy: { hold: "leases", idleMs: 0, onIdle: "stop", restart: "no", survive: "none" },
								supervised: false,
							},
						});
					} else if (op.op === "call") {
						if (op.method === "listen") reply(crypto.randomUUID());
						else if (op.method === "claim") {
							claimCalls++;
							if (firstClaim) {
								firstClaim = false;
								notifyDelayed?.();
								delayedAnswer = () => reply(false);
								if (releaseDelayedOnCancel) {
									const done = delayedAnswer;
									void Bun.sleep(6_500).then(() => done());
									delayedAnswer = undefined;
								}
							} else reply(true);
						} else if (op.method === "probe") reply([]);
						else reply(undefined);
					} else if (op.op === "release") reply({});
					else if (op.op === "upgrade") reply({ reexec: false, reason: "not-newer" });
					else refuse(`fake daemon cannot ${op.op}`);
				}
			});
		});
		const listening = Promise.withResolvers<void>();
		server.once("error", listening.reject);
		server.listen(0, "127.0.0.1", listening.resolve);
		await listening.promise;
		const address = server.address();
		if (typeof address !== "object" || address === null) throw new Error("Fake daemon has no port");
		const previousTcp = process.env[DAEMON_TCP_ENV];
		process.env[DAEMON_TCP_ENV] = `127.0.0.1:${address.port}`;
		const storage = new FileSessionStorage();
		const id = Bun.randomUUIDv7();
		const file = dir.join("draft.jsonl");
		let release: (() => void) | undefined;
		try {
			// The claim times out main-side (3s soft budget; heartbeat expires
			// after 5s of silence, well before our 6.5s delay ends) and the
			// writer falls back offline with an unfenced lease. The delayed
			// refusal is released on a timer so the worker posts it while main
			// is asleep, not in a form the main-side cancel can pre-empt.
			releaseDelayedOnCancel = true;
			release = storage.claimSession(id, file, { draftCwd: dir.path() }) ?? undefined;
			expect(release).not.toBeUndefined();
			await delayedSeen;
			expect(claimCalls).toBeGreaterThanOrEqual(1);
			// Let the late refusal arrive and be drained by a subsequent claim
			// on an unrelated session in the same realm.
			await Bun.sleep(6_000);
			// A fresh writer claim drains the abandoned reply first (and may
			// itself land offline while the worker is busy); it must not throw
			// the refusal. Release whatever it got.
			const other = tryAcquireSessionLease(Bun.randomUUIDv7());
			other?.release();
			// The offline writer must now be fenced: another process owns the
			// session, so writes through this handle must fail closed.
			const again = storage.claimSession(id, file, {});
			expect(() => again?.()).toThrow(/Another writer holds/);
			other?.release();
			again?.();
		} finally {
			if (process.env[DAEMON_TCP_ENV] === `127.0.0.1:${address.port}`) {
				if (previousTcp === undefined) delete process.env[DAEMON_TCP_ENV];
				else process.env[DAEMON_TCP_ENV] = previousTcp;
			}
			release?.();
			for (const socket of sockets) socket.destroy();
			const closing = Promise.withResolvers<void>();
			server.close(() => closing.resolve());
			await closing.promise;
		}
	}, 60_000);

	it("releases a claim whose daemon died without asking it, while writes through it stay fenced", async () => {
		await using _daemon = await IsolatedDaemon.running();
		const id = Bun.randomUUIDv7();
		const lease = tryAcquireSessionLease(id);
		expect(lease).not.toBeNull();
		process.kill((await daemonClient()).welcome.daemon.pid, "SIGKILL");
		await waitFor(() => {
			try {
				lease!.assertHeld();
				return false;
			} catch (error) {
				return error instanceof Error && error.message.includes("connection was lost");
			}
		}, "lease connection loss");
		// The daemon dropped the claim with the connection; a session close must not fail on it (#22618).
		lease!.release();
		const next = tryAcquireSessionLease(id);
		expect(next).not.toBeNull();
		next!.release();
	}, 30_000);
});
