import { afterEach, expect, it, vi } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { TempDir } from "@oh-my-pi/pi-utils";
import { mockResponsesWire, openMockSession } from "../helpers/Ucodingagen10";

interface Request {
	stage: string;
	key: unknown;
	system: unknown;
	tools: unknown;
	input: unknown;
}

afterEach(() => {
	vi.restoreAllMocks();
});

it("keeps the main request's cacheable prefix in the idle recap request", async () => {
	using dir = TempDir.createSync("@omp-idle-recap-cache-");
	const auth = await AuthStorage.create(dir.join("auth.db"));
	auth.keys.setRuntime("muse-code", "test-key");
	const requests: Request[] = [];
	let stage = "seed";
	mockResponsesWire("## Goal\nContinue the review.", ({ context, key, tools, input }) => {
		requests.push({ stage, key, system: context.systemPrompt, tools, input });
	});
	const session = await openMockSession(dir, auth, {
		providerSessionId: "recap-cache-session",
		taskPromptCacheKey: "parent:task",
		sessionManager: SessionManager.inMemory(dir.path()),
		settings: Settings.isolated({
			"async.enabled": false,
			"marketplace.autoUpdate": "off",
			"compaction.enabled": false,
			"recap.enabled": true,
			"recap.idleSeconds": 1,
		}),
		systemPrompt: ["Review the supplied code."],
		toolNames: ["read"],
	});
	const recaps: string[] = [];
	session.enableIdleMaintenance({ onRecap: recap => recaps.push(recap) });
	try {
		await session.prompt("Review the cache-key change.");
		stage = "recap";
		for (let waited = 0; recaps.length === 0 && waited < 10_000; waited += 50) {
			await Bun.sleep(50);
		}
		expect(recaps.length).toBe(1);
		stage = "main";
		await session.prompt("ok, now run tests.");
		const recap = requests.find(r => r.stage === "recap");
		const main = requests.find(r => r.stage === "main");
		if (!recap || !main) throw new Error("Expected recap and main requests");
		if (!Array.isArray(recap.input) || !Array.isArray(main.input)) {
			throw new Error("Expected Responses input arrays");
		}
		// The main request's new user message is the only item past the cacheable prefix.
		const prefix = main.input.slice(0, -1);
		expect(recap.system).toEqual(main.system);
		expect(recap.tools).toEqual(main.tools);
		expect(recap.key).toEqual(main.key);
		expect(recap.input.slice(0, prefix.length)).toEqual(prefix);
	} finally {
		session.disposeIdleMaintenanceForTests?.();
		await session.dispose();
		auth.close();
	}
});
