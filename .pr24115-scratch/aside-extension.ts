// Scratch extension for scenario.ts: `/aside <question>` asks a side question through
// `ctx.runEphemeralTurn` and replays earlier turns as they ran (prompt, then the returned
// messages, signed thinking included), as the TUI's BtwController does for a follow-up.
import { appendFileSync } from "node:fs";

export default function (pi: any) {
	const replay: any[] = [];
	// What the last request actually sent: signed thinking blocks and the binding control.
	let wire: Record<string, unknown> = {};
	pi.on("before_provider_request", (event: any) => {
		const messages: any[] = event.payload?.messages ?? [];
		wire = {
			sentSignedBlocks: messages
				.flatMap(m => (Array.isArray(m.content) ? m.content : []))
				.filter(b => (b.type === "thinking" && b.signature) || b.type === "redacted_thinking").length,
			sentThinking: event.payload?.thinking,
		};
	});
	pi.registerCommand("aside", {
		description: "scratch: side question in one topic",
		handler: async (question: string, ctx: any) => {
			const startedAt = Date.now();
			let record: Record<string, unknown>;
			try {
				const result = await ctx.runEphemeralTurn({
					promptText: question,
					history: [...replay],
					conversationKey: "btw:pr24115:0",
					purpose: "btw",
				});
				const messages = result.messages ?? [result.assistantMessage];
				const blocks = messages.flatMap((m: any) => (m.role === "assistant" ? m.content : []));
				record = {
					answer: result.replyText,
					model: `${result.assistantMessage.provider}/${result.assistantMessage.model}`,
					signedThinkingBlocks: blocks.filter((b: any) => b.type === "thinking" && b.thinkingSignature).length,
					replayedMessages: replay.length,
					...wire,
				};
				replay.push(
					{ role: "user", content: [{ type: "text", text: question }], attribution: "agent", timestamp: startedAt },
					...messages,
				);
			} catch (error) {
				record = { error: error instanceof Error ? error.message : String(error), replayedMessages: replay.length, ...wire };
			}
			appendFileSync(process.env.ASIDE_OUT!, `${JSON.stringify(record)}\n`);
		},
	});
}
