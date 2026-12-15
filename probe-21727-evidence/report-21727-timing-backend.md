# Issue 21727 probe — timing/backend discrimination

Repo tested: /Users/jamie/Projects/reference/oh-my-pi
`git -C /Users/jamie/Projects/reference/oh-my-pi rev-parse HEAD` -> 5d6a9d5dc583ac50f641fae45284c0090a41ba92

Harness: /Users/jamie/.frank/agent/scratch/omp-probe-21727/probe_timing.py (new, scratch only; no source edits)
Reuses probe_variants.py variant A semantics: CMD = `bun packages/coding-agent/src/cli.ts --no-extensions --no-session`, HOME=/Users/jamie SHELL=/bin/zsh TERM=xterm-256color temp cwd, PTY 40x120, BANG=`!printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\nRESULT_%s\n' "$reply"` + CR, then `omp-probe`+CR timed to `RESULT_omp-probe`, cap 20s.
CARGO_TARGET_DIR=$HOME/.frank/agent/scratch/omp-target exported for every command (no cargo/bun build/test invoked; probe drives bun cli.ts directly).

## (2) Backend-selection env vars found in packages/tui/src
- `PI_TUI_NATIVE` — packages/tui/src/driver/process/terminal-input.ts:988-998 `#tspBlocker()`: `0` -> blocks TSP hello (terminal backend); `1` -> forces hello (native/Tern backend, except tmux); unset -> allowed unless multiplexer/devenv blocker. Tests: packages/tui/test/driver-io/terminal-input.test.ts:811-819.
- No other `PI_*`/`OMP_*` backend switch found by grep of packages/tui/src for `PI_[A-Z_]+|OMP_[A-Z_]+|TERN[A-Z_]*` (other hits: OMP_TUI_DEBUG debug server host.ts:369, PI_NO_SYNC_OUTPUT etc. in driver/caps/env.ts — capability, not backend selection).

## (1) Variant A x3 default (unset PI_TUI_NATIVE), verbatim SUMMARY lines
```
RUN A1 extra_env={} status=PASS present=True secs_send_to_RESULT=0.237 input_ready=True startup_secs=9.04 marker_in_post=None omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A1-mbf57aav raw=/Users/jamie/.frank/agent/scratch/omp-probe-21727/timing-A1.txt
A1: PASS present=True secs=0.237 env={} input_ready=True marker_in_post=None omp_in_post=True
RUN A2 extra_env={} status=PASS present=True secs_send_to_RESULT=0.237 input_ready=True startup_secs=8.06 marker_in_post=None omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A2-wc89mg41 raw=/Users/jamie/.frank/agent/scratch/omp-probe-21727/timing-A2.txt
A2: PASS present=True secs=0.237 env={} input_ready=True marker_in_post=None omp_in_post=True
RUN A3 extra_env={} status=PASS present=True secs_send_to_RESULT=0.238 input_ready=True startup_secs=8.07 marker_in_post=None omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A3-1h4ysh1x raw=/Users/jamie/.frank/agent/scratch/omp-probe-21727/timing-A3.txt
A3: PASS present=True secs=0.238 env={} input_ready=True marker_in_post=None omp_in_post=True
```
Extra default runs A4-A8 (same harness): all PASS, secs 0.243/0.241/0.239/0.239/0.236, input_ready=True. 8/8 default PASS incl. A1-A3.
Original-harness control: `python3 probe_variants.py A` -> `VARIANT A: PASS present=True input_ready=True poll_startup=None startup_len=69071` EXIT:0.

## (2) Forced backends, verbatim
```
RUN A-terminal extra_env={'PI_TUI_NATIVE': '0'} status=PASS present=True secs_send_to_RESULT=0.237 input_ready=True startup_secs=8.04 marker_in_post=None omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A-terminal-k6xk00vs raw=/Users/jamie/.frank/agent/scratch/omp-probe-21727/timing-A-terminal.txt
A-terminal: PASS present=True secs=0.237 env={'PI_TUI_NATIVE': '0'} input_ready=True marker_in_post=None omp_in_post=True
RUN A-native extra_env={'PI_TUI_NATIVE': '1'} status=PASS present=True secs_send_to_RESULT=0.241 input_ready=True startup_secs=8.06 marker_in_post=None omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A-native-id36pals raw=/Users/jamie/.frank/agent/scratch/omp-probe-21727/timing-A-native.txt
A-native: PASS present=True secs=0.241 env={'PI_TUI_NATIVE': '1'} input_ready=True marker_in_post=None omp_in_post=True
```
Discrimination: RESULT appears ~0.24s in BOTH forced terminal (PI_TUI_NATIVE=0) and forced native (PI_TUI_NATIVE=1) and default. No timing/backend discrimination observed in this PTY (no real Tern terminal responds to TSP hello, so native-forced still renders via terminal frames here — [INFERENCE] from identical stripped tails; backend forcing only toggles hello emission per terminal-input.ts:988-998).

Note secs measurement floor is the 0.1s select poll + drain cadence; all values 0.236-0.243 indicate one drain cycle, not a timing spread.

## (3) Hanging-run composer draft mutation
No hang occurred in the 10 capped runs (all RESULT <0.25s, marker never sent: marker_sent_at unset, marker_in_post=None), so the in-harness marker test did not fire.
One hang WAS observed in the first, pre-fix A1 run (drain() without hard deadline; bash timed out at 600s, process killed by timeout):
- Verbatim: `RUN A1 extra_env={} status=PASS present=False secs_send_to_RESULT=None input_ready=True startup_secs=8.08 marker_in_post=True omp_in_post=True cwd=/Users/jamie/.frank/agent/lanes/lane-81935/tmp/omp-probe-A1-0giq8_sr` (status field was computed before kill window in that buggy run; present=False is the load-bearing field)
- Tail stripped (timing-A1-postanswer-stripped.txt head, verbatim): ` omp-probe` on its own line, then repeated ` Working…` spinner frames with `0s · GLM 5.3 Flash · omp-probe-A1-0giq8_sr`.
- Interpretation: during that hang the answer `omp-probe`(+CR) appeared as a standalone composer/submitted line and the app sat in `Working…` (agent turn running — the bang shell tool call), i.e. keys WERE delivered and acted on (tool ran, turn started), but `RESULT_omp-probe` never appeared because the shell's `read reply </dev/tty` was starved — the `omp-probe\r` went to the app composer path, not the shell's tty read. The later XYZZYDRAFT9 marker also appeared in post-answer segment (marker_in_post=True), consistent with composer still echoing/mutating while Working.
- Caveat: that run's drain bug means segments were collected over ~600s. Its raw files (timing-A1.txt, timing-A1-postanswer-stripped.txt, 15821 bytes at 15:41) were OVERWRITTEN by the later PASS A1 rerun (583 bytes at 15:46, `grep -c XYZZYDRAFT9` = 0, `grep -c RESULT_omp-probe timing-A1.txt` = 1). The hung-run evidence surviving is only the verbatim RUN line and stripped head quoted above (initial tool output). Do not cite timing-A1.txt for the hang.

## Conclusion
At HEAD 5d6a9d5, variant A passes deterministically (~0.24s, 8/8 default + both PI_TUI_NATIVE forcings + original harness). Neither timing nor backend (PI_TUI_NATIVE 0/1) discriminates the result in this PTY. The single observed hang shows the failure mode is input-routing (answer reaches composer/app, shell read starves, app enters Working) rather than slow RESULT rendering — but that hang did not reproduce in 10 subsequent runs, so its trigger is unverified [INFERENCE: race in stty -echo/read handoff].
