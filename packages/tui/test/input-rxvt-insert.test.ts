import { describe, expect, it } from "bun:test";
import { InputTokenizer } from "../src/driver/input/tokenizer";
import { FakeClock } from "./driver-io/fake-clock";

/** Feed each read to a tokenizer and return the sequences and pastes it delivered, in order. */
function deliver(...reads: string[]): string[] {
	const log: string[] = [];
	const tokenizer = new InputTokenizer(
		{ sequence: seq => log.push(seq), paste: text => log.push(`<paste:${text}>`) },
		{ clock: new FakeClock() },
	);
	for (const read of reads) tokenizer.process(read);
	return log;
}

describe("rxvt Shift+Insert (CSI 2 $) reads", () => {
	it("ends the sequence at its $ when the next byte arrives in the same read", () => {
		expect(deliver("\x1b[2$a")).toEqual(["\x1b[2$", "a"]);
	});

	it("ends the sequence at its $ when the next byte arrives in a later read", () => {
		expect(deliver("\x1b[2$", "a")).toEqual(["\x1b[2$", "a"]);
	});

	it("leaves a typed y after the rxvt sequence alone", () => {
		expect(deliver("\x1b[2$y")).toEqual(["\x1b[2$", "y"]);
	});

	it("control: a tilde-terminated CSI followed by a byte in the same read", () => {
		expect(deliver("\x1b[2~a")).toEqual(["\x1b[2~", "a"]);
	});

	it("keeps DECRPM replies whole, with their $y", () => {
		expect(deliver("\x1b[?2026;2$ya")).toEqual(["\x1b[?2026;2$y", "a"]);
	});
});
