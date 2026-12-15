#!/usr/bin/env python3
import os, pty, select, subprocess, sys, time, tempfile, signal, fcntl, termios, struct, re, json
REPO = "/Users/jamie/.frank/agent/lanes/lane-81812/wt"
MAIN = "/Users/jamie/Projects/reference/oh-my-pi"
OUTDIR = "/Users/jamie/.frank/agent/scratch/omp-probe-82389"
CMD = ["bun", f"{REPO}/packages/coding-agent/src/cli.ts", "--no-extensions", "--no-session"]
ANSI = re.compile(rb'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][0-9A-Z]|\x1b[_].*?(?:\x1b\\|\x07)|\x1b[=>78cM]|\x1b.', re.S)
def strip(b):
    return ANSI.sub(b'', b).decode(errors='replace')

# variants: label -> (bang_command, extra_env, mode)
# mode: "fixed8" submit at 8s, observe to 30s; "late" wait INPUT_READY then send answer, 30s cap
VARIANTS = {
 "V1": ("!tty; printf '\\nRESULT_MARK_%s\\n' done", {}, "fixed8"),
 "V2": ("!printf 'INPUT_READY: '; sleep 1; printf '\\nRESULT_MARK2\\n'", {}, "fixed8"),
 "V3": ("!printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\\nRESULT_%s\\n' \"$reply\"", {}, "late"),
 "V4": ("!tty; printf '\\nRESULT_MARK_%s\\n' done", {"PI_NO_PTY":"1"}, "fixed8"),
 "V3E": ("!printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\\nRESULT_%s\\n' \"$reply\"", {}, "early8"),
}

def run_once(label):
    bang, extra_env, mode = VARIANTS[label]
    cwd = tempfile.mkdtemp(prefix=f"omp-probe-{label}-")
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    env = dict(os.environ)
    env["TERM"]="xterm-256color"; env["SHELL"]="/bin/zsh"; env["HOME"]="/Users/jamie"
    env["CARGO_TARGET_DIR"]=os.path.expanduser("~/.frank/agent/scratch/omp-target")
    env.pop("PI_NO_PTY", None); env.pop("PI_TUI_NATIVE", None)
    env.update(extra_env)
    # Native addon symlink from main checkout if missing in worktree
    src_node = f"{MAIN}/packages/natives/native/pi_natives.darwin-arm64.node"
    dst_node = f"{REPO}/packages/natives/native/pi_natives.darwin-arm64.node"
    symlinked = False
    if not os.path.exists(dst_node) and os.path.exists(src_node):
        os.symlink(src_node, dst_node); symlinked=True
    t_start=time.time()
    # ensure node_modules via symlink? Try bun run from repo; bun resolves its own? Check later.
    # If no node_modules in worktree, symlink from main (remove after) - per brief native addon only mentioned, but needed.
    nm_dst = f"{REPO}/node_modules"; nm_src=f"{MAIN}/node_modules"
    nm_sym=False
    if not os.path.exists(nm_dst) and os.path.isdir(nm_src):
        os.symlink(nm_src, nm_dst); nm_sym=True
    proc = subprocess.Popen(CMD, stdin=slave, stdout=slave, stderr=slave, cwd=cwd, env=env, close_fds=True, start_new_session=True)
    os.close(slave)
    buf=b""; submitted_at=None; input_seen_at=None; result_seen_at=None
    markers = [b"RESULT_MARK_done", b"RESULT_MARK2", b"RESULT_omp-probe", b"INPUT_READY:", b"/dev/ttys", b"not a tty"]
    def drain(timeout=0.4):
        nonlocal buf
        end=time.time()+timeout
        hard=min(time.time()+2.0, t_start+45)
        while time.time()<end and time.time()<hard:
            r,_,_=select.select([master],[],[],0.1)
            if master in r:
                try: data=os.read(master,65536)
                except OSError: break
                if not data: break
                buf+=data; end=min(time.time()+0.2, hard)
    def check():
        nonlocal input_seen_at, result_seen_at
        if input_seen_at is None and b"INPUT_READY:" in buf: input_seen_at=round(time.time()-t_start,2)
        for m in (b"RESULT_MARK_done", b"RESULT_MARK2", b"RESULT_omp-probe"):
            if m in buf and result_seen_at is None:
                result_seen_at=round(time.time()-t_start,2); break
    try:
        if mode in ("fixed8", "early8"):
            while time.time()-t_start < 8:
                drain(0.4); check()
                if proc.poll() is not None: break
            if proc.poll() is None:
                os.write(master, bang.encode()+b"\r"); submitted_at=round(time.time()-t_start,2)
                if mode=="early8":
                    os.write(master, b"omp-probe\r")
            deadline=t_start+38
            while time.time()<deadline:
                drain(0.4); check()
                if result_seen_at is not None:
                    # give a bit extra to capture tty line ordering
                    drain(0.8); check(); break
                if proc.poll() is not None: drain(0.4); break
        else: # late
            while time.time()-t_start < 8:
                drain(0.4); check()
                if proc.poll() is not None: break
            if proc.poll() is None:
                os.write(master, bang.encode()+b"\r"); submitted_at=round(time.time()-t_start,2)
                # wait INPUT_READY up to 30s cap overall
                while time.time()-t_start < 30 and input_seen_at is None:
                    drain(0.4); check()
                    if proc.poll() is not None: break
                if input_seen_at is not None and proc.poll() is None:
                    os.write(master, b"omp-probe\r")
                    while time.time()-t_start < 30:
                        drain(0.4); check()
                        if result_seen_at is not None: break
                        if proc.poll() is not None: break
                else:
                    drain(1.0); check()
    finally:
        try: os.killpg(proc.pid, signal.SIGTERM)
        except Exception: pass
        time.sleep(0.5)
        try: os.killpg(proc.pid, signal.SIGKILL)
        except Exception: pass
        try: proc.wait(timeout=3)
        except Exception: pass
        if symlinked:
            try: os.unlink(dst_node)
            except FileNotFoundError: pass
        if nm_sym:
            try: os.unlink(nm_dst)
            except FileNotFoundError: pass
    stripped=strip(buf)
    rawpath=f"{OUTDIR}/{label}.txt"; open(rawpath,"wb").write(buf)
    open(f"{OUTDIR}/{label}-stripped.txt","w").write(stripped)
    # verbatim relevant lines
    lines=[l for l in stripped.splitlines() if any(k in l for k in ("RESULT","INPUT_READY","/dev/ttys","not a tty","omp-probe"))]
    res={"label":label,"mode":mode,"env":extra_env,"bang":bang,"submitted_at":submitted_at,
         "input_ready_at":input_seen_at,"result_at":result_seen_at,"poll":proc.poll(),
         "has_tty_path":"/dev/ttys" in stripped, "has_not_a_tty":"not a tty" in stripped,
         "has_RESULT_MARK_done":"RESULT_MARK_done" in stripped, "has_RESULT_MARK2":"RESULT_MARK2" in stripped,
         "has_RESULT_omp":"RESULT_omp-probe" in stripped, "has_INPUT_READY":"INPUT_READY" in stripped,
         "cwd":cwd,"raw":rawpath,"relevant_lines":lines[-20:],"tail":stripped[-1500:]}
    print(f"=== {label} mode={mode} env={extra_env} submitted={submitted_at} input_at={input_seen_at} result_at={result_seen_at} poll={proc.poll()} ===",flush=True)
    for l in lines[-20:]: print(repr(l),flush=True)
    print(f"---{label} tail---\n"+stripped[-1500:]+f"\n---{label} end raw={rawpath}---",flush=True)
    return res

labels=sys.argv[1:] or list(VARIANTS)
runs=[run_once(l) for l in labels]
open(f"{OUTDIR}/summary.json","w").write(json.dumps(runs,indent=2))
print("===SUMMARY===")
for r in runs: print(r["label"], "result_at",r["result_at"],"input",r["input_ready_at"],"tty_path",r["has_tty_path"],"not_a_tty",r["has_not_a_tty"],"lines",r["relevant_lines"])
