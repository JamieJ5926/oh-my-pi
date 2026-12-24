import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { streamSimple } from "@oh-my-pi/pi-ai/stream";
import type { FetchImpl } from "@oh-my-pi/pi-ai/types";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";

interface Sent {
	url: string;
	auth: string | undefined;
}

const MANAGED_ENV_KEYS = [
	"VLLM_BASE_URL",
	"VLLM_API_KEY",
	"AWS_REGION",
	"AWS_DEFAULT_REGION",
	"AWS_BEARER_TOKEN_BEDROCK",
	"AWS_BEDROCK_SKIP_AUTH",
] as const;

/** A fetch that records every request's URL and Authorization before answering with `respond`. */
function recording(respond: (sent: Sent) => Response): { sent: Sent[]; fetch: FetchImpl } {
	const sent: Sent[] = [];
	return {
		sent,
		fetch: (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
			const request = { url, auth: headers.get("authorization") ?? undefined };
			sent.push(request);
			return Promise.resolve(respond(request));
		},
	};
}

const roster = (id: string) => Response.json({ data: [{ id, object: "model", max_model_len: 32768 }] });
const unauthorized = () => Response.json({ error: { message: "Unauthorized" } }, { status: 401 });

describe("saved vLLM logins stay bound to their own endpoint", () => {
	const savedEnv = new Map<string, string | undefined>();
	let tempDir: string;
	let storage: AuthStorage;

	beforeEach(async () => {
		for (const key of MANAGED_ENV_KEYS) {
			savedEnv.set(key, Bun.env[key]);
			delete Bun.env[key];
		}
		Bun.env.AWS_REGION = "us-east-1";
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-vllm-saved-login-"));
		storage = await AuthStorage.create(path.join(tempDir, "auth.db"));
	});

	afterEach(async () => {
		storage.close();
		await fs.rm(tempDir, { recursive: true, force: true });
		for (const [key, value] of savedEnv) {
			if (value === undefined) delete Bun.env[key];
			else Bun.env[key] = value;
		}
	});

	const login = async (endpoint: string, key: string) => {
		const answers = [endpoint, key];
		await storage.oauth.login("vllm", { onAuth: () => {}, onPrompt: async () => answers.shift() ?? "" });
	};

	const createRegistry = (fetch: FetchImpl) =>
		new ModelRegistry(storage, path.join(tempDir, "models.yml"), {
			cacheDbPath: path.join(tempDir, "models.db"),
			fetch,
		});

	const configureVllmDiscovery = () =>
		Bun.write(
			path.join(tempDir, "models.yml"),
			`providers:
  vllm:
    api: openai-completions
    discovery:
      type: openai-models-list
`,
		);

	const storedVllmRows = () => {
		const entry = storage.credentials.all().vllm;
		return Array.isArray(entry) ? entry.length : entry ? 1 : 0;
	};

	test("a 401 from one saved login's host never sends it the other login's key", async () => {
		await configureVllmDiscovery();
		await login("http://host-a.test/v1", "key-a");
		await login("http://host-b.test/v1", "key-b");
		expect(storedVllmRows()).toBe(2);
		// Both hosts reject, so whichever discovery binds to drives the auth retry.
		const { sent, fetch } = recording(unauthorized);
		await createRegistry(fetch).refreshDiscoverableProviders(["vllm"], "online");

		expect(sent.length).toBeGreaterThan(0);
		for (const { url, auth } of sent) {
			const { host } = new URL(url);
			expect(["host-a.test", "host-b.test"]).toContain(host);
			expect(auth).toBe(host === "host-a.test" ? "Bearer key-a" : "Bearer key-b");
		}
	});

	test("a key rotated away from on one host stays blocked on the next discovery", async () => {
		await configureVllmDiscovery();
		for (const key of ["key-1", "key-2", "key-3"]) await login("http://shared.test/v1", key);
		expect(storedVllmRows()).toBe(3);
		// Rotation order is storage's choice: accept whichever distinct bearer arrives third.
		const bearers: Array<string | undefined> = [];
		const { sent, fetch } = recording(({ auth }) => {
			if (!bearers.includes(auth)) bearers.push(auth);
			return bearers.indexOf(auth) === 2 ? roster("shared-model") : unauthorized();
		});
		const registry = createRegistry(fetch);
		await registry.refreshDiscoverableProviders(["vllm"], "online");

		for (const { url, auth } of sent) {
			expect(url).toBe("http://shared.test/v1/models");
			expect(["Bearer key-1", "Bearer key-2", "Bearer key-3"]).toContain(auth!);
		}
		expect(registry.find("vllm", "shared-model")?.baseUrl).toBe("http://shared.test/v1");

		// The second rejected key is the one the retry policy rotates away from.
		const rotatedAway = bearers[1];
		sent.length = 0;
		for (let i = 0; i < 3; i++) await registry.refreshDiscoverableProviders(["vllm"], "online");
		expect(sent.length).toBeGreaterThan(0);
		expect(sent.map(request => request.auth)).not.toContain(rotatedAway);
	});

	test("configured Bedrock Mantle discovery sends the stored key to the configured baseUrl", async () => {
		await Bun.write(
			path.join(tempDir, "models.yml"),
			`providers:
  bedrock-mantle:
    baseUrl: http://mantle-gateway.test/v1
    api: openai-responses
    discovery:
      type: openai-models-list
`,
		);
		await storage.credentials.set("bedrock-mantle", { type: "api_key", key: "mantle-key" });
		const { sent, fetch } = recording(() => roster("gateway-model"));
		const registry = createRegistry(fetch);
		await registry.refreshDiscoverableProviders(["bedrock-mantle"], "online");

		expect(sent).toEqual([{ url: "http://mantle-gateway.test/v1/models", auth: "Bearer mantle-key" }]);
		expect(registry.find("bedrock-mantle", "gateway-model")).toBeDefined();
	});

	test("a stored Bedrock key keeps reaching the control plane on every refresh and new registry", async () => {
		await storage.credentials.set("amazon-bedrock", { type: "api_key", key: "bedrock-key" });
		const { sent, fetch } = recording(({ url }) =>
			url.includes("/inference-profiles")
				? Response.json({ inferenceProfileSummaries: [] })
				: Response.json({
						modelSummaries: [
							{
								modelId: "acme.live-model-v1:0",
								modelName: "Live",
								inputModalities: ["TEXT"],
								outputModalities: ["TEXT"],
								responseStreamingSupported: true,
								inferenceTypesSupported: ["ON_DEMAND"],
							},
						],
					}),
		);
		const first = createRegistry(fetch);
		for (const registry of [first, first, undefined]) {
			sent.length = 0;
			const current = registry ?? createRegistry(fetch);
			await current.refreshDiscoverableProviders(["amazon-bedrock"], "online");
			// The shared models.dev catalog is fetched too and is not under test.
			const controlPlane = sent.filter(({ url }) => new URL(url).host.endsWith(".amazonaws.com"));
			expect(controlPlane.length).toBeGreaterThan(0);
			for (const { url, auth } of controlPlane) {
				expect(new URL(url).host).toBe("bedrock.us-east-1.amazonaws.com");
				expect(auth).toBe("Bearer bedrock-key");
			}
			expect(current.find("amazon-bedrock", "acme.live-model-v1:0")).toBeDefined();
		}
	});

	test("after a re-login to another endpoint, a cached load drops the old endpoint's models", async () => {
		await configureVllmDiscovery();
		const { fetch } = recording(({ url }) => roster(url.includes("old.test") ? "old-model" : "new-model"));
		await login("http://old.test/v1", "key");
		const before = createRegistry(fetch);
		await before.refreshDiscoverableProviders(["vllm"], "online");
		expect(before.find("vllm", "old-model")).toBeDefined();
		const sameEndpoint = createRegistry(fetch);
		await sameEndpoint.refreshDiscoverableProviders(["vllm"], "offline");
		expect(sameEndpoint.find("vllm", "old-model")).toBeDefined();

		await login("http://new.test/v1", "key");
		expect(storedVllmRows()).toBe(1);
		const after = createRegistry(fetch);
		await after.refreshDiscoverableProviders(["vllm"], "offline");
		expect(after.find("vllm", "old-model")).toBeUndefined();
	});

	test("a held model follows a keyless re-login to the new endpoint without a bearer", async () => {
		const { sent, fetch } = recording(({ url }) => {
			if (url.endsWith("/models")) return roster("held-model");
			const chunk = {
				id: "c",
				object: "chat.completion.chunk",
				created: 0,
				model: "held-model",
				choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
			};
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "content-type": "text/event-stream" },
			});
		});
		await login("http://old.test/v1", "");
		const registry = createRegistry(fetch);
		await registry.refreshDiscoverableProviders(["vllm"], "online");
		const model = registry.find("vllm", "held-model")!;
		expect(model.baseUrl).toBe("http://old.test/v1");

		await login("http://new.test/v1", "");
		sent.length = 0;
		const reply = await streamSimple(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
			{ apiKey: registry.resolver(model), fetch },
		).result();

		expect(sent).toEqual([{ url: "http://new.test/v1/chat/completions", auth: undefined }]);
		expect(reply.stopReason).toBe("stop");
	});
});
