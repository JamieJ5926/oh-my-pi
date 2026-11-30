import { afterEach, expect, it, spyOn, vi } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import * as agentsHubDepsModule from "@oh-my-pi/pi-coding-agent/modes/agents-hub-deps";
import { SelectorController } from "@oh-my-pi/pi-coding-agent/modes/controllers/selector-controller";
import type { ModelBrowserSource } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { AgentsHubDeps, PropertyKind } from "../src/ui/overlays/pickers/agents-hub";
import { attachTerminal, createInteractiveModeContext } from "./helpers/interactive-mode-context";

afterEach(() => {
	vi.restoreAllMocks();
});

const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function makeModel(provider: string, id: string): Model {
	return buildModel({
		id,
		name: id,
		api: "ollama-chat",
		provider,
		baseUrl: "https://example.com",
		reasoning: false,
		input: ["text"],
		cost: { ...FREE },
		contextWindow: 128_000,
		maxTokens: 1024,
	});
}

function hubDeps(models: Model[], saved: [PropertyKind, string, string | undefined][]): AgentsHubDeps {
	return {
		browserSource: {
			revision: 0,
			modelProviderOrder: [],
			knownRoleIds: [],
			mruOrder: [],
			modelPerf: new Map(),
			getModelRole: () => undefined,
		} as unknown as ModelBrowserSource,
		loadAgents: async () => [
			{ name: "gold-task", description: "Gold", systemPrompt: "", source: "user", disabled: false },
		],
		getAvailableModels: () => models,
		effectiveModelPatterns: agent => agent.model ?? [],
		resolvePatterns: () => undefined,
		effectivePrewalkPattern: () => undefined,
		effectiveAdvisorPattern: () => undefined,
		setAgentDisabled: () => {},
		setAgentOverride: (property, name, value) => saved.push([property, name, value]),
		generateAgent: async () => "",
		saveAgent: async () => "",
	};
}

// Reported as #20944: after `pick model…` on a user subagent, the model browser
// showed "Picking model override for <agent>" but no key reached it.
it("accepts keys in the model browser opened by pick model for a custom subagent", async () => {
	const saved: [PropertyKind, string, string | undefined][] = [];
	const models = [makeModel("demo", "alpha"), makeModel("demo", "beta")];
	spyOn(agentsHubDepsModule, "createAgentsHubDeps").mockReturnValue(hubDeps(models, saved));
	const ctx = createInteractiveModeContext();
	const term = attachTerminal(ctx, { columns: 120, rows: 30 });
	await new SelectorController(ctx).showAgentsDashboard();

	term.press("enter"); // gold-task's strip
	term.press("enter"); // model chip: property strip
	term.press("enter"); // pick model…: model browser opens
	expect(term.fullscreen()?.join("\n")).toContain("Picking model override for gold-task");

	term.type("beta");
	expect(term.fullscreen()?.join("\n")).toContain("beta");

	term.press("enter");
	expect(saved).toEqual([["model", "gold-task", "demo/beta"]]);
	term.dispose();
});
