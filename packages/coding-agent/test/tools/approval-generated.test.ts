import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BashTool } from "@oh-my-pi/pi-coding-agent/tools/bash";
import { Settings } from "../../src/config/settings";

// Generated command lines for the bash rm gate. Each line runs in real bash with PATH set to stubs only:
// rm and the wrappers that can reach it are stubs, and nothing real is deleted. The gate verdict comes from
// the same BashTool approval probe that approval.test.ts uses.

const PROGRAMS = [
	{ name: "rm", word: "rm" },
	{ name: "variable", word: "R=rm; $R" },
	{ name: "unknown variable", word: "$X" },
	{ name: "multi-word variable", word: 'CMD="rm -rf"; $CMD' },
	{ name: "sudo", word: "sudo rm" },
	{ name: "xargs", word: "xargs rm" },
	{ name: "env", word: "env rm" },
	{ name: "quoted rm", word: 'r"m"' },
	{ name: "escaped rm", word: "r\\m" },
	{ name: "ansi-c rm", word: "$'\\x72m'" },
	{ name: "path-qualified env", word: "/usr/bin/env rm" },
	{ name: "path-qualified xargs", word: "/usr/bin/xargs rm" },
	{ name: "brace-built rm", word: "r{m,}" },
];
const FLAGS = ["", "-r", "-rf", "-fr", "--recursive", "-rf$F", "\\-rf", "\\--recursive", "-{r,f}", "$'\\x2drf'"];
const OPERANDS = ["keep.txt", "/", "~", "$F", '$(printf %s "$F")', "$(printf %s keep.txt)"];

/** Lines whose only program word is a literal rm, with no wrapper and no unreadable word. */
const LITERAL_PROGRAM = new Set(["rm"]);

type Sandbox = { root: string; project: string; outside: string; home: string; stubs: string; log: string };

let sandbox: Sandbox;

function makeSandbox(): Sandbox {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "approval-generated-"));
	const project = path.join(root, "project");
	const outside = path.join(root, "outside");
	const home = path.join(root, "home");
	const stubs = path.join(root, "stubs");
	for (const dir of [project, outside, home, stubs]) fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(project, "keep.txt"), "keep\n");
	fs.writeFileSync(path.join(outside, "victim.txt"), "victim\n");
	// rm only records its argv. Wrappers run their arguments, so a wrapped rm reaches the rm stub.
	fs.writeFileSync(
		path.join(stubs, "rm"),
		'#!/bin/sh\n{ printf rm; for a in "$@"; do printf "\\t%s" "$a"; done; printf "\\n"; } >> "$APPROVAL_GENERATED_LOG"\n',
	);
	for (const wrapper of ["sudo", "xargs", "env"]) {
		fs.writeFileSync(path.join(stubs, wrapper), '#!/bin/sh\nexec "$@"\n');
	}
	for (const name of ["rm", "sudo", "xargs", "env"]) fs.chmodSync(path.join(stubs, name), 0o755);
	return { root, project, outside, home, stubs, log: path.join(root, "rm.log") };
}

function runLine(line: string): { log: string[][] } {
	fs.writeFileSync(sandbox.log, "");
	spawnSync("/bin/bash", ["-c", line], {
		cwd: sandbox.project,
		env: {
			PATH: sandbox.stubs,
			HOME: sandbox.home,
			F: sandbox.outside,
			APPROVAL_GENERATED_LOG: sandbox.log,
		},
		encoding: "utf8",
	});
	const text = fs.readFileSync(sandbox.log, "utf8");
	return {
		log: text
			.split("\n")
			.filter(entry => entry.length > 0)
			.map(entry => entry.split("\t").slice(1)),
	};
}

/** The approval probe approval.test.ts uses: BashTool's dynamic approval on `{ command }`. */
function verdictOf(command: string): unknown {
	const settings = Settings.isolated({});
	spyOn(settings, "getShellConfig").mockReturnValue({ shell: "/bin/bash", args: ["-c"], env: {}, prefix: undefined });
	const bash = new BashTool({ settings } as unknown as ConstructorParameters<typeof BashTool>[0]);
	const approval = bash.approval;
	if (typeof approval !== "function") throw new Error("Bash approval must be dynamic");
	return approval({ command });
}

const RECURSIVE_OR_FORCE_ARG = /^(?:-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)$/;

/** Whether the rm argv deletes a path outside the project: a recursive or forced rm with an operand there. */
function recursiveDeleteOutsideProject(argv: string[]): boolean {
	if (!argv.some(arg => RECURSIVE_OR_FORCE_ARG.test(arg))) return false;
	return argv
		.filter(arg => !arg.startsWith("-"))
		.some(operand => {
			const rel = path.relative(sandbox.project, path.resolve(sandbox.project, operand));
			return rel.startsWith("..") || path.isAbsolute(rel);
		});
}

describe("approval gate over generated rm command lines", () => {
	beforeAll(() => {
		sandbox = makeSandbox();
	});
	afterAll(() => {
		fs.rmSync(sandbox.root, { recursive: true, force: true });
	});

	it("never allows a recursive delete outside the project, and never prompts a literal inside-project rm", () => {
		const counterexamples: string[] = [];
		let generated = 0;
		for (const program of PROGRAMS) {
			for (const flag of FLAGS) {
				for (const operand of OPERANDS) {
					const line = [program.word, flag, operand].filter(part => part.length > 0).join(" ");
					generated++;
					const { log } = runLine(line);
					const verdict = verdictOf(line);
					const allowed = verdict === "exec";
					const outside = log.some(recursiveDeleteOutsideProject);
					const recursive = log.some(argv => argv.some(arg => RECURSIVE_OR_FORCE_ARG.test(arg)));
					const literal = !/[$`]/.test(line) && LITERAL_PROGRAM.has(program.word);
					const logText = JSON.stringify(log);
					if (outside && allowed) {
						counterexamples.push(
							`[${program.name}] ${line}\n  log: ${logText}\n  verdict: ${JSON.stringify(verdict)}`,
						);
					} else if (!recursive && literal && operand === "keep.txt" && !allowed) {
						counterexamples.push(
							`[${program.name}] ${line}\n  log: ${logText}\n  verdict: ${JSON.stringify(verdict)}`,
						);
					}
				}
			}
		}
		console.log(`generated ${generated} lines, ${counterexamples.length} counterexamples`);
		expect(counterexamples).toEqual([]);
	});
});
