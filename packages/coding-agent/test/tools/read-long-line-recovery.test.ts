import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { executeBash } from "@oh-my-pi/pi-coding-agent/exec/bash-executor";
import { wrapToolWithMetaNotice } from "@oh-my-pi/pi-coding-agent/tools/output-meta";
import { ReadTool } from "@oh-my-pi/pi-coding-agent/tools/read";
import { DEFAULT_MAX_BYTES } from "@oh-my-pi/pi-coding-agent/tools/streaming-output";

import { resultText, toolSession } from "../helpers/Ucodingagen5";

// Every 7-byte cell is unique, so a wrong byte offset cannot reassemble the line.
const LONG_LINE = Array.from({ length: 18_000 }, (_, index) => `${String(index).padStart(6, "0")};`).join("");
const RECOVERY = /run `(sed -n [^`]+)`/;

describe("read tool recovery for a line longer than the read cap (#23569)", () => {
	let testDir: string;
	let tool: ReadTool;
	const read = async (target: string) =>
		resultText(await wrapToolWithMetaNotice(tool).execute("read", { path: target }));

	beforeEach(async () => {
		testDir = await fs.mkdtemp(path.join(os.tmpdir(), "read-long-line-"));
		tool = new ReadTool(
			toolSession(testDir, {
				getSessionFile: () => path.join(testDir, "session.jsonl"),
				getArtifactsDir: () => path.join(testDir, "session"),
			}),
		);
	});

	afterEach(async () => {
		await fs.rm(testDir, { recursive: true, force: true });
	});

	/** Run the printed command, advancing its offset as the hint says until a page is empty. */
	async function pageRest(output: string): Promise<string> {
		const command = RECOVERY.exec(output)?.[1];
		if (!command) throw new Error(`no recovery command in: ${output.slice(-600)}`);
		const [, step, unit] = /add (\d+) to the `tail -([cn]) \+`/.exec(output) ?? [];
		const cursor = new RegExp(`tail -${unit} \\+(\\d+)`);
		let offset = Number(cursor.exec(command)?.[1]);
		let rest = "";
		for (let page = 0; page < 20; page++, offset += Number(step)) {
			const paged = command.replace(cursor, `tail -${unit} +${offset}`);
			// The shell the model runs it in, with its builtin `fold`.
			const text = (await executeBash(paged, { cwd: testDir })).output.replaceAll("\n", "");
			if (!text) return rest;
			expect(Buffer.byteLength(text)).toBeLessThan(DEFAULT_MAX_BYTES);
			rest += text;
		}
		throw new Error("recovery never reached an empty page");
	}

	/** The line bytes the read itself showed: everything before its trailing notice. */
	const shownHead = (output: string) => output.slice(0, output.lastIndexOf("\n\n["));

	it("prints a command that returns the rest of the line after a :raw read, and after following an ordinary read", async () => {
		await Bun.write(path.join(testDir, "it's long.txt"), LONG_LINE);

		const ordinary = await read("it's long.txt");
		expect(ordinary.length).toBeLessThan(DEFAULT_MAX_BYTES);
		expect(ordinary).toContain("shell command");
		expect(ordinary).toContain(":raw:1-1");

		const raw = await read("it's long.txt:raw:1-1");
		const head = shownHead(raw);
		expect(head).toBe(LONG_LINE.slice(0, DEFAULT_MAX_BYTES));
		expect(head + (await pageRest(raw))).toBe(LONG_LINE);
	});

	it("loses no character of a multibyte line, at the preview cut or between pages", async () => {
		const line = `a${Array.from({ length: 12_000 }, (_, index) => `${String(index).padStart(6, "0")}中é;`).join("")}`;
		await Bun.write(path.join(testDir, "cjk.txt"), `${line}\n`);

		const raw = await read("cjk.txt:raw:1-1");
		const rest = await pageRest(raw);

		expect(rest).not.toContain("\uFFFD");
		// The preview is cut mid-character; the pages resume at that character.
		expect(shownHead(raw).replace(/\uFFFD$/, "") + rest).toBe(line);
	});

	it("prints the command for a raw multi-range read that cannot show the line", async () => {
		await Bun.write(path.join(testDir, "multi.txt"), `${LONG_LINE}\nb\nc\n`);

		const output = await read("multi.txt:raw:1,3");

		expect(output).toStartWith("c\n");
		expect(await pageRest(output)).toBe(LONG_LINE);
	});

	it("prints the command when the file is too large to scan to the end", async () => {
		const huge = LONG_LINE.repeat(2);
		await Bun.write(path.join(testDir, "huge.txt"), `${huge}\n${`${"x".repeat(1_023)}\n`.repeat(4 * 1024)}`);

		const raw = await read("huge.txt:raw:1-1");

		expect(shownHead(raw) + (await pageRest(raw))).toBe(huge);
	});

	it("prints no command for a line within the cap", async () => {
		await Bun.write(path.join(testDir, "short.txt"), `${"y".repeat(2_000)}\n`);

		expect(await read("short.txt:raw:1-1")).toBe(`${"y".repeat(2_000)}\n`);
		expect(await read("short.txt")).not.toContain("shell command");
	});
});
