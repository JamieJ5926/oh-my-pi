import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import { getProviderDefinition } from "../registry";
import { embedOpenAI, type EmbeddingOptions } from "./openai-embeddings";
import type { EmbeddingRequest, EmbeddingResult } from "./types";

export * from "./openai-embeddings";
export * from "./types";

/** Dispatch an embedding request through the transport selected by the catalog model. */
export function embed(
	model: Model<Api>,
	request: EmbeddingRequest,
	options: EmbeddingOptions,
): Promise<EmbeddingResult> {
	if (model.api === "openai-embeddings") {
		const { apiKey } = options;
		const prepared =
			typeof apiKey === "string"
				? getProviderDefinition(model.provider)?.prepareRequest?.(model, { apiKey })
				: undefined;
		return embedOpenAI(prepared?.model ?? model, request, {
			...options,
			apiKey: prepared?.options.apiKey ?? apiKey,
		});
	}
	throw new AIError.ConfigurationError(`Unsupported embeddings API: ${model.api}`);
}
