import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "../../src/config/settings";
import type { ToolSession } from "../../src/tools";
import { GlobTool } from "../../src/tools/glob";
import { removeWithRetries } from "@oh-my-pi/pi-utils";

describe("glob empty result after a whitespace split (issue #12179)", () => {
	let tempDir: string;

	beforeAll(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "glob-split-notice-"));
		await fs.mkdir(path.join(tempDir, "research"), { recursive: true });
		await Bun.write(path.join(tempDir, "research", "x deep research y.md"), "x\n");
	});

	afterAll(async () => {
		await removeWithRetries(tempDir);
	});

	const tool = (): GlobTool => {
		const session: ToolSession = {
			cwd: tempDir,
			hasUI: false,
			settings: Settings.isolated({}),
			getSessionFile: () => null,
			getSessionSpawns: () => null,
		};
		return new GlobTool(session);
	};
	const textOf = async (searchPath: string): Promise<string> => {
		const result = await tool().execute("glob-split-notice", { path: searchPath });
		const first = result.content[0];
		return first?.type === "text" ? (first.text ?? "") : "";
	};

	it("says the pattern was split when the split parts match nothing", async () => {
		const text = await textOf(`${tempDir}/**/*deep research*.md`);
		expect(text).toContain("Pattern was split into 2 entries");
		expect(text).toContain("An empty result does not prove absence.");
	});

	it("keeps a plain empty result free of a split notice", async () => {
		expect(await textOf(`${tempDir}/**/*nothing-matches*.md`)).toBe("No files found matching pattern");
	});

	it("does not claim a split for a documented semicolon list", async () => {
		expect(await textOf(`${tempDir}/**/*nothing-a*.md;${tempDir}/**/*nothing-b*.md`)).toBe(
			"No files found matching pattern",
		);
	});

	it("finds the file when the space is written as ?, which does not split", async () => {
		const text = await textOf(`${tempDir}/**/*deep?research*.md`);
		expect(text).toContain("x deep research y.md");
		expect(text).not.toContain("Pattern was split");
	});
});
