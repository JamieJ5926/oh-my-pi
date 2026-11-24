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

const mount = (withAsk: boolean) => {
	const model = new AskDialogModel(
		questions(),
		{ onSubmit() {}, onCancel() {}, onPrompt: async () => undefined },
		{
			terminalRows: () => 30,
		},
	);
	const term = createTestTerminal(
		() => (withAsk ? { main: <spinner label="working" />, dock: <AskDialog model={model} /> } : { main: <spinner label="working" /> }),
		{ columns: 80, rows: 30, now: 0 },
	);
	return { model, term };
};

describe("ask dialog cpu", () => {
	test("live spinner under an open ask: per-tick cost vs no ask", () => {
		const ask = mount(true);
		const none = mount(false);

		const measure = (term: ReturnType<typeof mount>["term"], model?: AskDialogModel) => {
			const revBefore = model?.rev() ?? 0;
			let totalMs = 0;
			let screenChanges = 0;
			let prev = term.screen().join("\n");
			for (let i = 0; i < TICKS; i++) {
				const start = performance.now();
				term.tick(80);
				totalMs += performance.now() - start;
				const cur = term.screen().join("\n");
				if (cur !== prev) screenChanges++;
				prev = cur;
			}
			const revAfter = model?.rev() ?? 0;
			return { avgMsPerTick: totalMs / TICKS, screenChanges, revDelta: revAfter - revBefore };
		};

		const askResult = measure(ask.term, ask.model);
		const noneResult = measure(none.term);

		console.log(
			`CASE ask=open ticks=${TICKS} avgMsPerTick=${askResult.avgMsPerTick.toFixed(3)} screenChanges=${askResult.screenChanges} revDelta=${askResult.revDelta}`,
		);
		console.log(
			`CASE ask=none ticks=${TICKS} avgMsPerTick=${noneResult.avgMsPerTick.toFixed(3)} screenChanges=${noneResult.screenChanges} revDelta=${noneResult.revDelta}`,
		);

		expect(askResult.revDelta).toBe(0);

		ask.term.dispose();
		none.term.dispose();
	});
});
