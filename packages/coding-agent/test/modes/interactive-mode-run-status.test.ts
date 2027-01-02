/** The run status (title separator + OSC 7501) between Enter and the run's `agent_start`. */
import { describe, expect, it, vi } from "bun:test";
import { submitInteractiveInput } from "@oh-my-pi/pi-coding-agent/main";
import { setRunStatus } from "@oh-my-pi/pi-coding-agent/utils/run-status";
import * as titleGenerator from "@oh-my-pi/pi-coding-agent/utils/title-generator";
import { useModeHarness } from "../helpers/tcodingagen19";
import { captureTerminalWrites, disableStartupChrome } from "../helpers/Ucodingagen27";

describe("run status of an accepted prompt", () => {
	const harness = useModeHarness({ terminal: { columns: 120, rows: 32 } });

	const titleStates = () => {
		setRunStatus({ state: "done" });
		return vi.spyOn(titleGenerator, "setTerminalTitleState").mockImplementation(() => {});
	};

	it("reports working on accept, before the session prepares the turn", () => {
		const title = titleStates();
		harness.mode.startPendingSubmission({ text: "fix the build" });
		expect(title).toHaveBeenLastCalledWith("working");
	});

	it("goes back to idle when the submission is cancelled before it starts", () => {
		const title = titleStates();
		harness.mode.startPendingSubmission({ text: "fix the build" });
		expect(harness.mode.cancelPendingSubmission()).toBe(true);
		expect(title).toHaveBeenLastCalledWith("idle");
	});

	it.each([
		["the prompt runs no turn", () => Promise.resolve(false)],
		["preparation fails", () => Promise.reject(new Error("before_agent_start failed"))],
	])("goes back to idle when %s", async (_name, prompt) => {
		const { mode, session } = harness;
		vi.spyOn(session, "prompt").mockImplementation(prompt);
		const title = titleStates();
		await submitInteractiveInput(mode, session, mode.startPendingSubmission({ text: "fix the build" }));
		expect(title).toHaveBeenLastCalledWith("idle");
	});

	it("keeps the status a started run reported", async () => {
		const { mode, session } = harness;
		vi.spyOn(session, "prompt").mockImplementation(async () => {
			// The run's own transitions, as `EventController` publishes them.
			setRunStatus({ state: "working" });
			setRunStatus({ state: "done" });
			return true;
		});
		const title = titleStates();
		await submitInteractiveInput(mode, session, mode.startPendingSubmission({ text: "fix the build" }));
		expect(title.mock.calls.map(([state]) => state)).toEqual(["working", "working", "idle"]);
	});
});

describe("OSC 7501 probe under a multiplexer", () => {
	const harness = useModeHarness({ terminal: { columns: 120, rows: 32 } });
	const MUX_KEYS = [
		"HERDR_ENV",
		"HERDR_PANE_ID",
		"HERDR_TAB_ID",
		"HERDR_WORKSPACE_ID",
		"TMUX",
		"STY",
		"ZELLIJ",
		"CMUX_WORKSPACE_ID",
		"CMUX_SURFACE_ID",
		"CMUX_REMOTE_TRANSPORT",
		"WMUX",
		"WMUX_SURFACE_ID",
		"ORCA_PANE_KEY",
		"ORCA_WORKTREE_ID",
	] as const;

	it.each([
		{ host: "cmux", env: { CMUX_WORKSPACE_ID: "w1", CMUX_SURFACE_ID: "s1" }, probed: true },
		{ host: "tmux inside cmux", env: { CMUX_WORKSPACE_ID: "w1", TMUX: "/tmp/tmux.sock,42,0" }, probed: false },
	])("asks $host for OSC 7501 support: $probed", async ({ env, probed }) => {
		const saved = MUX_KEYS.map(key => [key, Bun.env[key]] as const);
		for (const key of MUX_KEYS) delete Bun.env[key];
		Object.assign(Bun.env, env);
		const capture = captureTerminalWrites();
		try {
			disableStartupChrome(harness.mode.settings);
			await harness.mode.init({ suppressWelcomeIntro: true });
			const queried = harness.term.memory.output.join("").includes("\x1b]7501;?\x1b\\");
			expect(queried).toBe(probed);
		} finally {
			capture.restore();
			for (const [key, value] of saved) {
				if (value === undefined) delete Bun.env[key];
				else Bun.env[key] = value;
			}
		}
	});
});
