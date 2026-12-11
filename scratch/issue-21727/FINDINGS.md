# Issue 21727 — bang TUI /dev/tty read on macOS: findings (lane-58806, uncommitted product code)

## Verdict so far
- Installed **omp 19.4.9 PASSES** the exact issue repro under a PTY on this macOS arm64 host:
  `python3 scratch/issue-21727/pty_repro.py omp-stty` -> `INPUT_READY seen: True`,
  `RESULT_omp-probe seen within 6s: True`, `[omp-stty] RESULT=PASS`, exit 0.
- Plain variant (no stty -echo) also PASS. Plain zsh PTY control PASS.
- Reporter LZong-tw verified working on **19.4.7** (gh issue 21727 comments, via diagnose lane-58823).
- Candidate fix in range 19.4.3..19.4.7: **0c552a8d8a** PR #21761 "harden terminal state
  restoration on exit" — bullet "Preserve active terminal stdin listeners across withHostGuard
  driver transitions" (`packages/tui/src/driver/process/terminal-input.ts`). It IS an ancestor
  of HEAD 5d6a9d5dc5 (`git merge-base --is-ancestor 0c552a8d8a HEAD` -> IS ancestor).
- HEAD source (omp/19.4.11) PTY verdict PENDING: child lane-59434 building natives
  (`bun run build:native`, CARGO_TARGET_DIR=$HOME/.frank/agent/scratch/omp-target) then runs
  omp-stty/omp-plain/omp-nopty via this script with OMP_BIN="bun <abs>/cli.ts".

## Root-cause chain (diagnose lane-58823, code+history evidence)
- #17210 fixed by #17213 (forward keys to running ! pty: onStdin + interceptInput).
- 7784896434 (2026-11-24 TUI rebuild) rewrote forwarding -> regression window for 19.4.3.
- Hypothesis (c): terminal-input stdin listeners lost across driver transitions -> cheap test:
  HEAD PTY repro. If PASS: close #21727 as fixed by 0c552a8d8a/#21761 (issue still OPEN;
  aws-vault nested-prompt caveat remains per maintainer comment — retest separately).
  If NO-RESULT on HEAD: instrument #forwardKeysToPty command-controller.ts:2110-2123
  (focus gate :2112, passthrough composer.tsx:3251, silent catch bash-executor.ts:784-791).

## To finish (next lane)
1. Get lane-59434 report (build + 3 variants on HEAD). Its script exits 2 if 45s alarm hits
   during cleanup waitpid after RESULT printed — RESULT line is the verdict.
2. If PASS: ROUTINE — `gh issue close 21727 --comment "Fixed on the trunk by 0c552a8d8a
   (PR #21761): <what it does>"` (HOME=/Users/jamie), quote PTY output, no code change,
   no changelog/PR. Verify 0c552a8d8a ancestor (done above).
   If NO-RESULT: fix forwarding chain, repro before/after on HEAD build, changelog in
   packages/coding-agent/CHANGELOG.md [Unreleased] Fixed, gate (`bun check`), PR Fixes #21727.
3. Dead lane: lane-59024 (Repro21727) hung 60min in pty_repro waitpid cleanup; told to stop.
   Its script was harvested; the copy here has SIGALRM deadline + startup dump.
4. Repo defects: no docs/code-map.md, no tools/ dir (no problem-bank.py/prior-art.py/
   build-slot.sh) in this worktree — searches/builds done directly per assignment override.

## Script bug found
Original pty_repro.py cleanup `os.kill(pid,9); os.waitpid(pid,0)` can hang (child in own
session); added `signal.alarm(45)` deadline. zsh control variant exits 2 via alarm after
printing RESULT — cosmetic, RESULT line already printed.
