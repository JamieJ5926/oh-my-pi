#!/usr/bin/env python3
import os, pty, select, subprocess, sys, time, tempfile, signal, fcntl, termios, struct, re, json

REPO = "/Users/jamie/Projects/reference/oh-my-pi"
OUTDIR = "/Users/jamie/.frank/agent/scratch/omp-probe-21727"
CMD = ["bun", f"{REPO}/packages/coding-agent/src/cli.ts", "--no-extensions", "--no-session"]
BANG = "!printf 'INPUT_%s: ' READY; stty -echo </dev/tty; IFS= read -r reply </dev/tty; stty echo </dev/tty; printf '\\nRESULT_%s\\n' \"$reply\""
ANSI = re.compile(rb'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][0-9A-Z]|\x1b[_].*?(?:\x1b\\|\x07)|\x1b[=>78cM]|\x1b.', re.S)

def strip(b):
    s = ANSI.sub(b'', b)
    return s.decode(errors='replace')

def run_once(label, extra_env):
    cwd = tempfile.mkdtemp(prefix=f"omp-probe-{label}-")
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    env = dict(os.environ)
    env["TERM"] = "xterm-256color"; env["SHELL"] = "/bin/zsh"; env["HOME"] = "/Users/jamie"
    env["CARGO_TARGET_DIR"] = os.path.expanduser("~/.frank/agent/scratch/omp-target")
    # ensure clean backend for default
    env.pop("PI_TUI_NATIVE", None)
    env.update(extra_env)
    t_start = time.time()
    proc = subprocess.Popen(CMD, stdin=slave, stdout=slave, stderr=slave, cwd=cwd, env=env, close_fds=True, start_new_session=True)
    os.close(slave)
    buf = b""
    def drain(timeout=0.5):
        nonlocal buf
        hard=time.time()+timeout+0.5
        end = time.time()+timeout; out=b""
        while time.time()<end and time.time()<hard:
            r,_,_ = select.select([master], [], [], 0.1)
            if master in r:
                try: data=os.read(master, 65536)
                except OSError: break
                if not data: break
                out+=data; buf+=data; end=min(time.time()+0.2, hard)
        return out
    def wait_for(marker, timeout):
        deadline=time.time()+timeout
        while time.time()<deadline:
            if marker.encode() in buf: return True
            drain(0.5)
            if proc.poll() is not None: drain(0.5); break
        return marker.encode() in buf
    # startup settle (same as probe_variants.py)
    _start=time.time(); _last=len(buf); _stable=0
    while time.time()-_start<25:
        drain(0.8)
        if len(buf)==_last:
            _stable+=1
            if _stable>=3 and len(buf)>500: break
        else: _stable=0; _last=len(buf)
        if proc.poll() is not None: break
    startup_secs = round(time.time()-t_start,2)
    res = {"label": label, "extra_env": extra_env, "cwd": cwd, "startup_secs": startup_secs,
           "startup_len": len(buf), "poll_at_startup": proc.poll(), "repo_head": "5d6a9d5dc583ac50f641fae45284c0090a41ba92"}
    tail=b""
    if proc.poll() is not None:
        res.update(status="FAIL", reason="PROC_EXITED_EARLY", present=False); tail=buf
    else:
        try: os.write(master, BANG.encode()+b"\r")
        except OSError as e: res.update(status="FAIL", reason=f"WRITE_FAILED {e}", present=False); tail=buf
        ok_input = wait_for("INPUT_READY:", timeout=15)
        res["input_ready"]=ok_input; res["secs_to_input_ready_from_bang"]=None if not ok_input else "see_log"
        # (3) hanging-run draft observation window: we do it after sending answer if RESULT delayed >6s
        pre_ans_len=len(buf)
        t0=time.time()
        try: os.write(master, b"omp-probe\r")
        except OSError as e: res["answer_write_error"]=str(e)
        result_at=None; draft_seg=""; marker_seg=""
        deadline=t0+20
        marker_sent_at=None; marker=b"XYZZYDRAFT9"
        while time.time()<deadline:
            drain(0.4)
            if b"RESULT_omp-probe" in buf:
                result_at=time.time()-t0; break
            # if hanging >6s and marker not sent, type marker (no CR) to test composer mutation
            if marker_sent_at is None and time.time()-t0>6:
                marker_sent_at=time.time()-t0
                res["draft_marker_sent_at"]=round(marker_sent_at,2)
                res["buf_len_at_marker"]=len(buf)
                try: os.write(master, marker)
                except OSError as e: res["marker_write_error"]=str(e)
                drain(1.5)
                res["marker_in_post_segment"]= marker.decode() in strip(buf[res["buf_len_at_marker"]:])
                res["omp_probe_in_post_answer_segment"] = "omp-probe" in strip(buf[pre_ans_len:])
                if b"RESULT_omp-probe" in buf:
                    result_at=time.time()-t0; break
            if proc.poll() is not None:
                drain(0.5); break
        res["present"]= b"RESULT_omp-probe" in buf
        res["secs_send_omp_probe_to_RESULT"]= round(result_at,3) if result_at is not None else None
        res["status"]="PASS" if res["present"] else "FAIL"
        # post-answer stripped segment (last 4000 chars stripped) for draft judgement
        res["omp_probe_in_post_answer_segment"]= res.get("omp_probe_in_post_answer_segment", "omp-probe" in strip(buf[pre_ans_len:]))
        tail=buf
        # save segments
        open(f"{OUTDIR}/timing-{label}-postanswer-stripped.txt","w").write(strip(buf[pre_ans_len:]))
    rawpath=f"{OUTDIR}/timing-{label}.txt"
    open(rawpath,"wb").write(tail)
    res["raw"]=rawpath
    res["tail_stripped_last2000"]=strip(tail)[-2000:]
    print(f"RUN {label} extra_env={extra_env} status={res['status']} present={res.get('present')} secs_send_to_RESULT={res.get('secs_send_omp_probe_to_RESULT')} input_ready={res.get('input_ready')} startup_secs={startup_secs} marker_in_post={res.get('marker_in_post_segment')} omp_in_post={res.get('omp_probe_in_post_answer_segment')} cwd={cwd} raw={rawpath}", flush=True)
    print(f"---{label} TAIL-STRIPPED---\n"+res["tail_stripped_last2000"]+f"\n---{label} END---", flush=True)
    try: os.killpg(proc.pid, signal.SIGTERM)
    except Exception: pass
    time.sleep(0.5)
    try: os.killpg(proc.pid, signal.SIGKILL)
    except Exception: pass
    try: proc.wait(timeout=3)
    except Exception: pass
    return res

runs=[]
MAP={"A1":{},"A2":{},"A3":{},"A4":{},"A5":{},"A6":{},"A7":{},"A8":{},"A-terminal":{"PI_TUI_NATIVE":"0"},"A-native":{"PI_TUI_NATIVE":"1"}}
labels=sys.argv[1:] or list(MAP)
for lab in labels:
    runs.append(run_once(lab, MAP[lab]))
open(f"{OUTDIR}/timing-summary-{labels[0]}.json","w").write(json.dumps(runs, indent=2))
print("===SUMMARY===")
for r in runs:
    print(f"{r['label']}: {r['status']} present={r.get('present')} secs={r.get('secs_send_omp_probe_to_RESULT')} env={r['extra_env']} input_ready={r.get('input_ready')} marker_in_post={r.get('marker_in_post_segment')} omp_in_post={r.get('omp_probe_in_post_answer_segment')}")
