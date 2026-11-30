import { describe, expect, test } from "bun:test";
import { vercelAiGatewayModelManagerOptions } from "@oh-my-pi/pi-catalog/provider-models/openai-compat";
import { discoverById, listFetch } from "./helpers/ucatalog2";

describe("Vercel AI Gateway empty configured base URL", () => {
	test.each(["", "   "])("a blank configured base URL (%j) falls back to the default gateway, as an unset one does", async blank => {
		const row = { id: "google/gemini-4-neon", tags: ["tool-use"] };
		const unset = listFetch([row]);
		const blanked = listFetch([row]);

		const unsetModels = await discoverById(vercelAiGatewayModelManagerOptions({ fetch: unset.fetch }));
		const blankModels = await discoverById(vercelAiGatewayModelManagerOptions({ baseUrl: blank, fetch: blanked.fetch }));

		expect(unset.calls.map(call => call.url)).toEqual(["https://ai-gateway.vercel.sh/v1/models"]);
		expect(blanked.calls.map(call => call.url)).toEqual(unset.calls.map(call => call.url));
		expect(blankModels.get("google/gemini-4-neon")?.baseUrl).toBe(unsetModels.get("google/gemini-4-neon")?.baseUrl);
		expect(blankModels.get("google/gemini-4-neon")?.baseUrl).toBe("https://ai-gateway.vercel.sh");
	});
});
