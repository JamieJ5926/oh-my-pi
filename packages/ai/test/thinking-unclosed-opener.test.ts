import { describe, expect, it } from "bun:test";
import { ThinkingInbandScanner } from "../src/dialect/thinking";
import type { InbandScanEvent } from "../src/dialect/types";

function scanAll(chunks: string[], options: { impliedOpen?: boolean } = {}): InbandScanEvent[] {
	const scanner = new ThinkingInbandScanner(options);
	const events: InbandScanEvent[] = [];
	for (const chunk of chunks) events.push(...scanner.feed(chunk));
	events.push(...scanner.flush());
	return events;
}

function visibleText(events: readonly InbandScanEvent[]): string {
	return events
		.filter((e): e is Extract<InbandScanEvent, { type: "text" }> => e.type === "text")
		.map(e => e.text)
		.join("");
}

function thinkingText(events: readonly InbandScanEvent[]): string {
	return events
		.filter((e): e is Extract<InbandScanEvent, { type: "thinkingDelta" }> => e.type === "thinkingDelta")
		.map(e => e.delta)
		.join("");
}

describe("a reasoning opener with no close in prose", () => {
	const prose = "Use the <thinking> tag to mark reasoning. Then the answer is 42.";

	it("keeps the answer after a bare opener visible when fed whole", () => {
		const events = scanAll([prose]);
		expect(visibleText(events)).toContain("Then the answer is 42.");
		expect(thinkingText(events)).not.toContain("Then the answer is 42.");
	});

	it("keeps the answer after a bare opener visible when fed one character at a time", () => {
		const events = scanAll([...prose]);
		expect(visibleText(events)).toContain("Then the answer is 42.");
		expect(thinkingText(events)).not.toContain("Then the answer is 42.");
	});

	it("keeps the answer after a bare opener visible with the implied-open scanner", () => {
		const events = scanAll([prose], { impliedOpen: true });
		expect(visibleText(events)).toContain("Then the answer is 42.");
		expect(thinkingText(events)).not.toContain("Then the answer is 42.");
	});
});
