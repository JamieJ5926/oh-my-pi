// PR 24115 real-API scenario: main turn, aside, main turn, follow-up aside in the same topic.
//   OMP_CMD="bun packages/coding-agent/src/cli.ts" bun .pr24115-scratch/scenario.ts
// OMP_CMD (default `omp`) picks the build. MODEL picks the model. SCENARIO=btw uses the RPC
// `btw` command (replays saved answer text only) instead of the signed-thinking replay.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const cmd = (process.env.OMP_CMD ?? "omp").split(/\s+/);
const model = process.env.MODEL ?? "anthropic/claude-opus-5-6";
const viaBtw = process.env.SCENARIO === "btw";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr24115-"));
const asideOut = path.join(dir, "asides.jsonl");

const child = Bun.spawn(
	[
		...cmd,
		"--mode=rpc",
		`--model=${model}`,
		"--thinking=high",
		`--session-dir=${path.join(dir, "sessions")}`,
		"--tools=",
		"--no-extensions",
		"--no-skills",
		"--no-rules",
		"--no-context-files",
		"--no-title",
		"--no-lsp",
		"-e",
		path.join(import.meta.dir, "aside-extension.ts"),
	],
	{ env: { ...process.env, HOME: "/Users/jamie", ASIDE_OUT: asideOut }, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
);

const frames: any[] = [];
let wake = Promise.withResolvers<void>();
let exited = false;
void (async () => {
	let buffer = "";
	const decoder = new TextDecoder();
	for await (const chunk of child.stdout) {
		buffer += decoder.decode(chunk, { stream: true });
		const lines = buffer.split("\n");
		buffer = lines.pop()!;
		for (const line of lines) {
			if (line.startsWith("{")) frames.push(JSON.parse(line));
		}
		wake.resolve();
	}
	exited = true;
	wake.resolve();
})();
const stderr = new Response(child.stderr).text();

async function waitFor(what: string, match: (frame: any) => boolean): Promise<any> {
	const timeout = setTimeout(() => child.kill(), 240_000);
	try {
		for (;;) {
			const index = frames.findIndex(match);
			if (index >= 0) return frames.splice(index, 1)[0];
			if (exited) throw new Error(`omp exited before ${what}: ${await stderr}`);
			await wake.promise;
			wake = Promise.withResolvers<void>();
		}
	} finally {
		clearTimeout(timeout);
	}
}

let nextId = 0;
async function send(command: Record<string, unknown>): Promise<{ id: string; data: any }> {
	const id = `c${++nextId}`;
	child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
	child.stdin.flush();
	const response = await waitFor(`response to ${command.type}`, f => f.type === "response" && f.id === id);
	if (!response.success) throw new Error(`${command.type} failed: ${response.error}`);
	return { id, data: response.data };
}

async function main(message: string): Promise<void> {
	console.log(`\n== main prompt: ${message}`);
	const { id } = await send({ type: "prompt", message });
	const result = await waitFor("prompt_result", f => f.type === "prompt_result" && f.id === id);
	if (result.status !== "completed") throw new Error(`main turn ${result.status}: ${result.error?.message}`);
	const { data } = await send({ type: "get_last_assistant_text" });
	console.log(`main answer: ${data.text}`);
}

let asides = 0;
let topic: string | undefined;
async function aside(question: string): Promise<void> {
	console.log(`\n== aside ${++asides}: ${question}`);
	if (viaBtw) {
		const { data } = await send({ type: "btw", question, recordId: topic });
		topic = data.record.id;
		const frame = await waitFor(
			"btw_record",
			f => f.type === "btw_record" && (f.record.followUps?.at(-1) ?? f.record).status !== "running",
		);
		const turn = frame.record.followUps?.at(-1) ?? frame.record;
		if (turn.status !== "complete") throw new Error(`aside ${asides} ${turn.status}: ${turn.error}`);
		console.log(`aside ${asides} answer: ${turn.answer}`);
		return;
	}
	await send({ type: "prompt", message: `/aside ${question}` });
	// The response does not wait for the command's side turn: poll for the line it appends.
	const deadline = Date.now() + 240_000;
	let line: string | undefined;
	while (!(line = fs.existsSync(asideOut) ? fs.readFileSync(asideOut, "utf8").split("\n")[asides - 1] : undefined)) {
		if (exited || Date.now() > deadline) throw new Error(`no result for aside ${asides}`);
		await Bun.sleep(200);
	}
	const record = JSON.parse(line);
	console.log(`aside ${asides} wire: signedThinkingSent=${record.sentSignedBlocks} thinking=${JSON.stringify(record.sentThinking)}`);
	if (record.error) throw new Error(`aside ${asides} error (replaying ${record.replayedMessages} messages): ${record.error}`);
	console.log(`aside ${asides} answer: ${record.answer}`);
	console.log(
		`aside ${asides} model=${record.model} signedThinkingBlocks=${record.signedThinkingBlocks} replayedMessages=${record.replayedMessages}`,
	);
	if (asides === 1 && record.signedThinkingBlocks === 0) {
		throw new Error("aside 1 carried no signed thinking: the run proves nothing");
	}
}

let exitCode = 0;
try {
	const version = Bun.spawnSync([...cmd, "--version"]).stdout.toString().trim();
	console.log(`OMP_CMD=${cmd.join(" ")} version=${version} scenario=${viaBtw ? "rpc btw command" : "signed-thinking replay"}`);
	await waitFor("ready", f => f.type === "ready");
	const { data } = await send({ type: "get_state" });
	console.log(`model=${data.model?.provider}/${data.model?.id} thinking=${data.thinkingLevel}`);
	await main("Reply with just: ok");
	await aside("Think carefully: what is the 7th prime after 100? Reply with the number only.");
	await main("Name one fruit. One word.");
	await aside("And the 8th? Reply with the number only.");
	console.log("\nPASS: both asides answered");
} catch (error) {
	console.log(`\nFAIL: ${error instanceof Error ? error.message : String(error)}`);
	exitCode = 1;
} finally {
	child.kill();
	await child.exited;
	fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(exitCode);
