#!/usr/bin/env python3
"""Issue 21727 repro: drive omp (or zsh control) under a PTY and report RESULT_ output.

usage: pty_repro.py <variant>
  omp-stty   omp bang with stty -echo (issue repro)
  omp-plain  omp bang, read </dev/tty without stty -echo
  omp-nopty  omp bang with stty -echo and PI_NO_PTY=1
  zsh        plain zsh PTY, stty -echo command, no bang
"""
import os, pty, select, signal, sys, time, tempfile, re

def _deadline(sig, frame):
    print(f"[deadline] hard 45s deadline hit, exiting", flush=True)
    os._exit(2)

signal.signal(signal.SIGALRM, _deadline)
signal.alarm(45)

ISSUE_CMD = "printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\\nRESULT_%s\\n' \"$reply\""
PLAIN_CMD = "printf 'INPUT_%s: ' READY; IFS= read -r reply </dev/tty; printf '\\nRESULT_%s\\n' \"$reply\""
VARIANTS = {
    "omp-stty": ("omp", ISSUE_CMD, {}),
    "omp-plain": ("omp", PLAIN_CMD, {}),
    "omp-nopty": ("omp", ISSUE_CMD, {"PI_NO_PTY": "1"}),
    "zsh": ("zsh", ISSUE_CMD, {}),
}
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07")


def read_for(fd, seconds, buf):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            buf.extend(data)


def wait_for(fd, pattern, timeout, buf):
    end = time.time() + timeout
    while time.time() < end:
        read_for(fd, 0.2, buf)
        if re.search(pattern, buf.decode("utf-8", "replace")):
            return True
    return False


def main():
    variant = sys.argv[1]
    prog, cmd, extra_env = VARIANTS[variant]
    cwd = tempfile.mkdtemp(prefix="omp-21727-")
    env = dict(os.environ, TERM="xterm-256color", HOME="/Users/jamie")
    env.update(extra_env)
    if prog == "omp":
        omp_bin = os.environ.get("OMP_BIN", "omp")
        argv = omp_bin.split() + ["--no-extensions", "--no-session"]
        typed = "!" + cmd + "\r"
    else:
        argv = ["zsh", "-f"]
        typed = cmd + "\r"
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execvpe(argv[0], argv, env)
    buf = bytearray()
    read_for(fd, 8 if prog == "omp" else 1.5, buf)  # startup
    try:
        os.write(fd, typed.encode())
    except OSError as e:
        print(f"[{variant}] startup write failed: {e}")
        tail = ANSI.sub("", buf.decode("utf-8", "replace"))
        print(f"[{variant}] startup output ({len(buf)} bytes), last 30 lines:")
        for line in tail.splitlines()[-30:]:
            print("   | " + line)
        try:
            os.kill(pid, 9); os.waitpid(pid, 0)
        except OSError:
            pass
        sys.exit(3)
    got_input = wait_for(fd, r"INPUT_READY:", 15, buf)
    print(f"[{variant}] INPUT_READY seen: {got_input}")
    got_result = False
    if got_input:
        os.write(fd, b"omp-probe\r")
        got_result = wait_for(fd, r"RESULT_omp-probe", 6, buf)
    print(f"[{variant}] RESULT_omp-probe seen within 6s: {got_result}")
    tail = ANSI.sub("", buf.decode("utf-8", "replace"))
    print(f"[{variant}] last 25 lines of captured output:")
    for line in tail.splitlines()[-25:]:
        print("   | " + line)
    try:
        os.write(fd, b"\x03")
    except OSError:
        pass
    time.sleep(0.5)
    try:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
    except OSError:
        pass
    print(f"[{variant}] RESULT={'PASS' if got_result else 'NO-RESULT'}")
    sys.exit(0 if got_result else 1)


if __name__ == "__main__":
    main()
