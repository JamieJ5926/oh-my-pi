import { afterEach, expect, it, vi } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AgentLifecycleManager } from "@oh-my-pi/pi-coding-agent/registry/agent-lifecycle";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { prompt, TempDir } from "@oh-my-pi/pi-utils";
import idleRecapPrompt from "../../src/prompts/system/recap-user.md" with { type: "text" };
import { mockResponsesWire, openMockSession } from "../helpers/Ucodingagen10";

interface Request {
	stage: string;
	system: unknown;
	tools: unknown;
	input: unknown;
	key: unknown;
}

afterEach(() => {
	vi.restoreAllMocks();
	AgentLifecycleManager.resetGlobalForTests();
	AgentRegistry.resetGlobalForTests();
});

it("keeps the idle recap request on the main request's cacheable prefix", async () => {
	using dir = TempDir.createSync("@omp-idle-recap-cache-");
	const auth = await AuthStorage.create(dir.join("auth.db"));
	auth.keys.setRuntime("muse-code", "test-key");
	const requests: Request[] = [];
	let stage = "seed";
	mockResponsesWire("## Goal\nContinue the review.", ({ context, tools, input, key }) => {
		requests.push({ stage, system: context.systemPrompt, tools, input, key });
	});
	const session = await openMockSession(dir, auth, {
		providerSessionId: "recap-cache-session",
		sessionManager: SessionManager.inMemory(dir.path()),
		settings: Settings.isolated({
			"async.enabled": false,
			"marketplace.autoUpdate": "off",
			"compaction.enabled": false,
		}),
		systemPrompt: ["Review the supplied code."],
		toolNames: ["read"],
	});
	try {
		await session.prompt("Review the cache-key change.");
		stage = "main";
		await session.prompt("Check the next part.");
		const main = requests.find(r => r.stage === "main");
		if (!main) throw new Error("Expected a main request");
		stage = "recap";
		const promptText = prompt.render(idleRecapPrompt, { goal: "", task: "" });
		await session.runEphemeralTurn({ promptText, purpose: "recap" });
		const recap = requests.find(r => r.stage === "recap");
		if (!recap) throw new Error("Expected a recap request");
		stage = "next";
		await session.prompt("Carry on with the review.");
		const next = requests.find(r => r.stage === "next");
		if (!next) throw new Error("Expected a next main request");
		if (!Array.isArray(recap.input) || !Array.isArray(main.input) || !Array.isArray(next.input)) {
			throw new Error("Expected Responses input arrays");
		}
		expect(recap.key).toEqual(main.key);
		expect(recap.system).toEqual(main.system);
		expect(recap.tools).toEqual(main.tools);
		expect(recap.input.slice(0, main.input.length)).toEqual(main.input);
		expect(next.system).toEqual(main.system);
		expect(next.input.slice(0, main.input.length)).toEqual(main.input);
	} finally {
		await session.dispose();
		auth.close();
	}
});
