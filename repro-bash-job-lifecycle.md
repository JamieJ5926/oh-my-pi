# Repro: bash-job-lifecycle.test.ts bypasses runRootCommand / model wake

HEAD reproduced: 150cfd7767a012241480fc52cd89db82f3feaa28 ("fix(coding-agent): protocol --wait-async holds finite shell jobs (#22872)")
Repo: /Users/jamie/.frank/agent/lanes/lane-81696/wt
File: packages/coding-agent/test/bash-job-lifecycle.test.ts lines 176-216

## Lines 176-216 (the two #22872 tests)
176: it("external host with --wait-async opt-in: finite child holds and wakes (#22872)", async () => {
178:	const tool = new BashTool({
179:		...session(),
180:		backgroundLifecycle: "externalHost",
181:		timedPromotion: false,
182:		waitShellJobs: true,
183:	});
184:	const result = await tool.execute("wait-async-child", { command, timeout: 2 });
189:	expect(job.holdsRun).toBe(true);
190:	expect(holdsOwnerRun(job)).toBe(true);
191:	expect(computeOwnerWake(manager, undefined, job.ownerId).jobs).toContain(job.id);
202: it("external host without --wait-async: finite child stays passive and does not wake (#22872)", async () => {
204:	const tool = new BashTool({ ...session(), backgroundLifecycle: "externalHost", timedPromotion: false });
205:	const result = await tool.execute("passive-child", { command, timeout: 2 });
210:	expect(job.holdsRun).toBe(false);
211:	expect(holdsOwnerRun(job)).toBe(false);
212:	expect(computeOwnerWake(manager, undefined, job.ownerId).jobs).not.toContain(job.id);

`new BashTool(` also at lines 41,51,64,78,99,118,134,143,157,165,231,281.

## Grep
$ grep -n -E 'runRootCommand|waitForSettled|RpcClient' packages/coding-agent/test/bash-job-lifecycle.test.ts
(no output) grep exit=1

## Acceptance run (in lane-81696 wt, after symlinking an existing checkout's node_modules and copying its prebuilt pi_natives addon; both removed afterwards)
$ export CARGO_TARGET_DIR=$HOME/.frank/agent/scratch/omp-target; bun test packages/coding-agent/test/bash-job-lifecycle.test.ts 2>&1 | tail -20
bun test v1.4.4 (38afee6c8)

 13 pass
 0 fail
 51 expect() calls
Ran 13 tests across 1 file. [7.16s]
EXIT=0

Conclusion: tests pass despite constructing BashTool directly; they never run runRootCommand/model wake/RpcClient, so that path's bypass/wake behaviour is unexercised.
