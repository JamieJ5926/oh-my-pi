import { describe, expect, it } from "bun:test";
import { createToolCallHealingScanner } from "@oh-my-pi/pi-ai/utils/stream-markup-healing";
import type { InbandScanEvent, InbandScanner } from "@oh-my-pi/pi-ai/dialect";

// Raw stream of DeepSeek V4.1 Flash 1017 via Fireworks, as quoted in issue #16255:
// the ASCII-pipe tool-call markers arrive as visible text around tool output.
const CAPTURED_STREAM =
	"I'll patch the file now.\n" +
	"<|tool_calls_cbegin|>\n" +
	"<|tool_calls_cend|>\n" +
	"<|tool_calls_cbegin|>\n\n" +
	"<|tool_calls_cend|>\n" +
	"patched\n\nFound 1 error.\n" +
	"<|tool_calls_cbegin|><|tool_calls_cend|>\n" +
	"Fixed the lint error.";

const EXPECTED_VISIBLE_TEXT = "I'll patch the file now.\npatched\n\nFound 1 error.\nFixed the lint error.";

function scanner(): InbandScanner {
	const healing = createToolCallHealingScanner("dsml");
	if (!healing) throw new Error("dsml healing scanner missing");
	return healing;
}

function run(chunks: readonly string[]): InbandScanEvent[] {
	const s = scanner();
	const events: InbandScanEvent[] = [];
	for (const chunk of chunks) events.push(...s.feed(chunk));
	events.push(...s.flush());
	return events;
}

function visibleText(events: readonly InbandScanEvent[]): string {
	return events.map(event => (event.type === "text" ? event.text : "")).join("");
}

describe("DeepSeek dialect: leaked ASCII tool-call markers", () => {
	it("keeps the captured markers out of visible text when the stream arrives whole", () => {
		const events = run([CAPTURED_STREAM]);
		expect(visibleText(events)).toBe(EXPECTED_VISIBLE_TEXT);
	});

	it("keeps the markers out of visible text when each provider chunk splits them", () => {
		const events = run(CAPTURED_STREAM.split(/(?<=\n)/u));
		expect(visibleText(events)).toBe(EXPECTED_VISIBLE_TEXT);
	});

	it("keeps the markers out of visible text when the stream arrives one character at a time", () => {
		const events = run([...CAPTURED_STREAM]);
		expect(visibleText(events)).toBe(EXPECTED_VISIBLE_TEXT);
	});

	it("does not start or finish a tool call from the markers", () => {
		const events = run([CAPTURED_STREAM]);
		expect(events.filter(event => event.type === "toolStart" || event.type === "toolEnd")).toEqual([]);
	});
});
