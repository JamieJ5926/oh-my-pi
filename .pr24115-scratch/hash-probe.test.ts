/**
 * discussion_r5043543590: a one-shot side turn (no conversationKey) must not hash the main transcript.
 * Modelled on packages/coding-agent/test/modes/controllers/btw-stale-signature.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "bun:test";
import { Agent, type StreamFn, ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Api, Model, ModelSpec } from "@oh-my-pi/pi-ai";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { createAssistantMessage } from "../packages/coding-agent/test/helpers/agent-session-setup";

const model = buildModel({
	id: "claude-opus-5-6",
	name: "Claude Opus 5.6",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200_000,
	maxTokens: 8192,
} as ModelSpec<Api>) as Model<Api>;

describe("transcript hashes per side turn", () => {
	const sessions: AgentSession[] = [];

	afterEach(async () => {
		vi.restoreAllMocks();
		for (const session of sessions.splice(0)) await session.dispose();
	});

	/** Runs one real side turn and counts `Bun.hash` calls on the serialized transcript prefix. */
	async function transcriptHashes(conversationKey?: string): Promise<number> {
		let requests = 0;
		const sideStreamFn: StreamFn = () => {
			requests++;
			const message = {
				...createAssistantMessage("Side answer."),
				api: model.api,
				provider: model.provider,
				model: model.id,
			};
			const stream = new AssistantMessageEventStream();
			queueMicrotask(() => stream.push({ type: "done", reason: "stop", message }));
			return stream;
		};
		const session = new AgentSession({
			agent: new Agent({
				initialState: {
					model,
					systemPrompt: ["system prompt"],
					tools: [],
					thinkingLevel: ThinkingLevel.High,
					messages: [
						{ role: "user", content: "Main question", timestamp: Date.now() },
						{ ...createAssistantMessage("Main answer."), api: model.api, provider: model.provider, model: model.id },
					],
				},
			}),
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({ "compaction.enabled": false, "compaction.idleEnabled": false }),
			modelRegistry: {
				getApiKey: async () => "test-key",
				resolver: () => async () => "test-key",
				authStorage: { usage: { ingestHeaders: () => {} }, oauth: { identity: () => {} } },
				hasLazyRuntimeMetadata: () => false,
				find: () => undefined,
			} as never,
			sideStreamFn,
		});
		sessions.push(session);

		const hash = vi.spyOn(Bun, "hash");
		await session.runEphemeralTurn({
			promptText: "Side question",
			...(conversationKey ? { conversationKey } : {}),
		});
		const count = hash.mock.calls.filter(
			([data]) => typeof data === "string" && data.startsWith('[["') && data.includes("Main question"),
		).length;
		hash.mockRestore();
		expect(requests).toBe(1);
		console.log(`conversationKey=${conversationKey ?? "(none)"} transcript hashes=${count}`);
		return count;
	}

	it("does not hash the transcript for a one-shot turn", async () => {
		expect(await transcriptHashes()).toBe(0);
	});

	it("hashes the transcript once for a keyed turn", async () => {
		expect(await transcriptHashes("btw:topic:0")).toBe(1);
	});
});
