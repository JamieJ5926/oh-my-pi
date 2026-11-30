import { describe, expect, test } from "bun:test";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { bedrockRequest } from "./helpers/uai4";
import { BEDROCK_TEST_CONTEXT } from "./helpers/bedrock-stream";

interface InferenceConfigPayload {
	inferenceConfig?: { temperature?: number; topP?: number };
}

describe("Bedrock sampling parameters", () => {
	test.each(["us.xai.grok-4.6", "us.xai.grok-4.7", "global.moonshotai.kimi-k3.1"])(
		"streamBedrock omits temperature and topP for %s",
		async id => {
			const model = getBundledModel<"bedrock-converse-stream">("amazon-bedrock", id);
			const payload = await bedrockRequest<InferenceConfigPayload>(model, BEDROCK_TEST_CONTEXT, {
				temperature: 0.7,
				topP: 0.9,
			});
			expect(payload.inferenceConfig?.temperature).toBeUndefined();
			expect(payload.inferenceConfig?.topP).toBeUndefined();
		},
	);
});
