/** @jsxImportSource @oh-my-pi/pi-tui */
import { describe, expect, test } from "bun:test";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import type { ExtensionAskDialogQuestion } from "../../../../src/modes/view-model/overlays/ask-dialog";
import { AskDialog, AskDialogModel } from "../../../../src/ui/overlays/panels/ask-dialog";

const questions = (): ExtensionAskDialogQuestion[] => [
	{
		id: "q1",
		header: "Plan",
		question: "Which approach should we take?",
		recommended: 0,
		options: [{ label: "Rewrite" }, { label: "Patch" }],
	},
];

const TICKS = 125;
const SECONDS = 10;

describe("ask dialog cpu, timed ask", () => {
	test("timed ask: frame cost and dialog ticks per simulated second", () => {
		const model = new AskDialogModel(
			questions(),
			{ onSubmit() {}, onCancel() {}, onPrompt: async () => undefined },
			{
				terminalRows: () => 30,
				timeout: 600_000,
			},
		);
		const term = createTestTerminal(
			() => ({ main: <spinner label="working" />, dock: <AskDialog model={model} /> }),
			{ columns: 80, rows: 30, now: 0 },
		);

		const revStart = model.rev();
		let frameMs = 0;
		for (let i = 0; i < TICKS; i++) {
			const start = performance.now();
			term.tick(80);
			frameMs += performance.now() - start;
		}
		const revAfterFrames = model.rev();

		let dialogMs = 0;
		for (let s = 0; s < SECONDS; s++) {
			const start = performance.now();
			model.tick();
			term.tick(0);
			dialogMs += performance.now() - start;
		}
		const revAfterSeconds = model.rev();

		console.log(
			`CASE timed-frames ticks=${TICKS} avgMsPerTick=${(frameMs / TICKS).toFixed(3)} revDelta=${revAfterFrames - revStart}`,
		);
		console.log(
			`CASE timed-seconds ticks=${SECONDS} avgMsPerModelTick=${(dialogMs / SECONDS).toFixed(3)} revDelta=${revAfterSeconds - revAfterFrames}`,
		);

		expect(revAfterFrames - revStart).toBe(0);
		term.dispose();
	});
});
