import { expect, it } from "bun:test";
import { Settings } from "../src/config/settings";
import type { ToolSession } from "../src/tools";
import { BashTool } from "../src/tools/bash";

function makeSession(): ToolSession {
	return {
		cwd: "/tmp",
		hasUI: false,
		skills: [],
		getSessionFile: () => null,
		settings: Settings.isolated({
			"async.enabled": false,
			"bash.autoBackground.enabled": false,
			"display.shellVisualization": true,
		}),
		getClientBridge: () => undefined,
	} as unknown as ToolSession;
}

it("does not persist a literal assignment value in the shell trace of a bash result", async () => {
	const tool = new BashTool(makeSession());
	const result = await tool.execute(
		"call-assign-trace",
		{ command: "TOKEN=tok-18709-secret; echo ${#TOKEN}" },
		undefined,
		() => {},
	);
	const text = result.content.find(c => c.type === "text")?.text ?? "";
	expect(text).toContain("16");
	expect(result.details?.trace).toBeDefined();
	expect(JSON.stringify(result.details?.trace)).not.toContain("tok-18709-secret");
});

it("does not persist an expanded assignment value that the command text never spells out", async () => {
	const tool = new BashTool(makeSession());
	const result = await tool.execute(
		"call-expanded-trace",
		{ command: "P=18709; TOKEN=tok-$P-secret; echo ${#TOKEN}" },
		undefined,
		() => {},
	);
	const text = result.content.find(c => c.type === "text")?.text ?? "";
	expect(text).toContain("16");
	expect(result.details?.trace).toBeDefined();
	expect(JSON.stringify(result.details?.trace)).not.toContain("tok-18709-secret");
});
