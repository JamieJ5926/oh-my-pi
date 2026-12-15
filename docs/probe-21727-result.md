# Probe 21727 — PTY repro result (no source edits)

Issue: bang (`!`) command that reads from /dev/tty does not receive
terminal input typed after `INPUT_READY:`.

## Environment tested
- oh-my-pi HEAD: `5d6a9d5dc583ac50f641fae45284c0090a41ba92`
  (`git -C /Users/jamie/Projects/reference/oh-my-pi rev-parse HEAD`)
- Version (dev entrypoint, root `dev` script):
  `bun packages/coding-agent/src/cli.ts --version` → `omp/19.6.1`, exit 0
  (installed `~/.local/bin/omp` is 19.5.1 and was NOT used)
- SHELL: `/bin/zsh`
- Build: checked package.json first; root `build` runs workspace builds,
  `build:native` skipped per TypeScript-only brief. Ran
  `bun install --frozen-lockfile` only (fixed stale node_modules symlinks
  to a deleted lane worktree; `Cannot find package '@oh-my-pi/pi-catalog'`).
  `export CARGO_TARGET_DIR=$HOME/.frank/agent/scratch/omp-target` preceded
  every bun/cargo command.

## Probe (uncommitted scratch script)
`/Users/jamie/.frank/agent/scratch/omp-probe-21727/probe.py`
(temp cwd, `omp --no-extensions --no-session`, sends bang line, waits
`INPUT_READY:`, sends `omp-probe`+Enter, waits 5s):

    !printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\nRESULT_%s\n' "$reply"

Verbatim last run:

    CMD=bun /Users/jamie/Projects/reference/oh-my-pi/packages/coding-agent/src/cli.ts --no-extensions --no-session
    INPUT_READY_seen=True poll=None
    RESULT_omp-probe absent
    exit_poll=-9

Raw buffer (`raw.txt` in same scratch dir): `INPUT_READY` at stripped
offset 25961; `RESULT_omp-probe` absent. omp's in-buffer next-turn
narration: "The previous turn ran a command printf 'INPUT_READY: ' then
stty -echo, IFS= read -r reply </dev/tty, which timed out waiting for
TTY input."

## Conclusion
Reproduced on HEAD 5d6a9d5: input typed while a bang command blocks on
`/dev/tty` read is not delivered to that read (RESULT absent).

Caveat: child probe forced HOME=/Users/jamie (fresh HOME hits the
first-run setup wizard before the composer). No source files changed.
