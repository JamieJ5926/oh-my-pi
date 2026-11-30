import { describe, expect, it } from "bun:test";
import { decodeKey, type KeyDecodeContext } from "../src/driver/input/keys";
import { InputTokenizer } from "../src/driver/input/tokenizer";
import { FakeClock } from "./driver-io/fake-clock";

const legacy: KeyDecodeContext = { kitty: false, backspaceIsCtrl: false };

/** Feed each read to a fresh tokenizer and return the sequences and text it delivers, in order. */
function tokenize(...reads: string[]): string[] {
	const log: string[] = [];
	const tokenizer = new InputTokenizer(
		{ sequence: seq => log.push(seq), paste: text => log.push(`<paste:${text}>`) },
		{ clock: new FakeClock() },
	);
	for (const read of reads) tokenizer.process(read);
	return log;
}

describe("rxvt Shift+Insert followed by a printable byte", () => {
	it("ends ESC[2$ at the dollar sign when the next byte arrives in the same read", () => {
		const log = tokenize("\x1b[2$a");
		expect(log).toEqual(["\x1b[2$", "a"]);
		expect(decodeKey(log[0]!, legacy)?.id).toBe("shift+insert");
	});

	it("keeps the byte after ESC[2$ when the read ends at the dollar sign", () => {
		expect(tokenize("\x1b[2$", "a")).toEqual(["\x1b[2$", "a"]);
	});

	it("does not treat a following y as a DECRPM final byte without a Ps;Pm pair", () => {
		expect(tokenize("\x1b[2$y")).toEqual(["\x1b[2$", "y"]);
	});

	it("control: CSI 2 ~ then a still delivers the key and the byte", () => {
		const log = tokenize("\x1b[2~a");
		expect(log).toEqual(["\x1b[2~", "a"]);
		expect(decodeKey(log[0]!, legacy)?.id).toBe("insert");
	});

	it("DECRPM reply keeps its y final byte and the byte after it", () => {
		expect(tokenize("\x1b[?2026;2$ya")).toEqual(["\x1b[?2026;2$y", "a"]);
	});
});
