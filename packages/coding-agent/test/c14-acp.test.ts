import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getConfigRootDir, setAgentDir } from "@oh-my-pi/pi-utils";
import { resetSettingsForTest, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createAcpConnection } from "@oh-my-pi/pi-coding-agent/modes/acp/acp-mode";
import { closeSessionIndex } from "@oh-my-pi/pi-coding-agent/session/session-index";
import { ClientSideConnection, ndJsonStream } from "@oh-my-pi/pi-utils/acp";
import { createTestSession, disposeTestSessions } from "./helpers/t-agent-session-7";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const fallbackAgentDir = path.join(getConfigRootDir(), "agent");
const cleanupRoots: string[] = [];

afterEach(async () => {
	await disposeTestSessions();
	if (originalAgentDir) {
		setAgentDir(originalAgentDir);
	} else {
		setAgentDir(fallbackAgentDir);
		delete process.env.PI_CODING_AGENT_DIR;
	}
	resetSettingsForTest();
	closeSessionIndex();
	for (const root of cleanupRoots.splice(0)) await fs.promises.rm(root, { recursive: true, force: true });
});

async function connect(sessionFactory: Parameters<typeof createAcpConnection>[1]) {
	const clientToAgent = new TransformStream<Uint8Array>();
	const agentToClient = new TransformStream<Uint8Array>();
	const client = new ClientSideConnection(
		() => ({
			requestPermission: async () => ({ outcome: { outcome: "selected", optionId: "allow_once" } }),
			sessionUpdate: async () => {},
		}),
		ndJsonStream(clientToAgent.writable, agentToClient.readable),
	);
	const server = createAcpConnection(ndJsonStream(agentToClient.writable, clientToAgent.readable), sessionFactory);
	return {
		client,
		close: async () => {
			await clientToAgent.writable.close();
			await server.closed;
			await agentToClient.writable.close();
			await client.closed;
		},
	};
}

describe("C14 ACP session/delete (#19864)", () => {
	it("advertises sessionCapabilities.delete on initialize", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "omp-c14-acp-"));
		cleanupRoots.push(root);
		const agentDir = path.join(root, "agent");
		await fs.promises.mkdir(agentDir, { recursive: true });
		setAgentDir(agentDir);
		await Settings.init({ agentDir, inMemory: true });

		const { session } = createTestSession({ sessionManager: "persisted" });
		const { client, close } = await connect(async () => session);
		try {
			const response = await client.initialize({ protocolVersion: 1, clientCapabilities: {} });
			expect(response.agentCapabilities?.sessionCapabilities?.delete).toEqual({});
		} finally {
			await close();
		}
	});

	it("session/delete removes the live session's transcript file", async () => {
		const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "omp-c14-acp-"));
		cleanupRoots.push(root);
		const agentDir = path.join(root, "agent");
		const cwd = path.join(root, "cwd");
		for (const dir of [agentDir, cwd]) await fs.promises.mkdir(dir, { recursive: true });
		setAgentDir(agentDir);
		await Settings.init({ agentDir, inMemory: true });

		const { session } = createTestSession({ sessionManager: "persisted" });
		const { client, close } = await connect(async () => session);
		try {
			await client.initialize({ protocolVersion: 1, clientCapabilities: {} });
			const { sessionId } = await client.newSession({ cwd, mcpServers: [] });
			await session.sessionManager.flush();
			const transcript = session.sessionManager.getSessionFile();
			expect(transcript).toBeDefined();
			expect(fs.existsSync(transcript!)).toBe(true);

			// Before the fix this request has no handler and the agent answers with an error.
			await client.request("session/delete", { sessionId });

			expect(fs.existsSync(transcript!)).toBe(false);
		} finally {
			await close();
		}
	});
});
