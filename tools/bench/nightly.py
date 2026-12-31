"""python -I nightly.py WORK [UNTIL [LIBRARY...]] : measures what changed on the branch `public` since the last session, until 08:00.

Each session is measured in a fresh checkout, WORK/nightly-checkout, and becomes a commit at `refs/bench/nightly`. So there is
nothing to repair after a crash, and no other checkout is touched. Nothing is pushed. WORK is BENCH_WORK, with the builds of the
rivals, and `nightly.txt` in it says how the last night went. Everything stops at once when somebody uses the computer or
the time is over, and later runs go on with the trials that are there.
"""
import ctypes as C
import ctypes.wintypes as W
import datetime
import msvcrt
import os
import pathlib
import shutil
import stat
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
# Not a branch, so that nobody can have it in a checkout when it moves.
RESULTS, FOLLOWED = "refs/bench/nightly", "refs/heads/public"
# The short sessions come first, so that a night that ends early has something to show.
LIBRARIES = ["sound", "web", "evloop", "turn", "agent", "rtc"]
# `track.mjs draw` makes these again from the histories.
DRAWN = ("docs/benchmark/charts/", "docs/performance.md", "README.md")
WRITTEN = (*DRAWN, "docs/benchmark/history/", "docs/benchmark/computers.json")
OURS = b"nightly.py throws the folder nightly-checkout away before each session.\n"
UNUSED_S = 600  # Nobody has touched the computer for this long before anything starts.
POLL_S = 5
OLD_LOCK_S = 3600
SUSPENDED, NO_WINDOW = 0x4, 0x08000000
IN_USE, OVER = "the computer is in use", "the time is over"

k32 = C.WinDLL("kernel32", use_last_error=True)
k32.CreateJobObjectW.restype = W.HANDLE
k32.SetInformationJobObject.argtypes = [W.HANDLE, C.c_int, C.c_void_p, W.DWORD]
k32.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
k32.CloseHandle.argtypes = [W.HANDLE]
ntdll = C.WinDLL("ntdll")
ntdll.NtResumeProcess.argtypes = [W.HANDLE]


# One session, which may be ended at any moment.

def git(*args, at=None, check=True):
    done = subprocess.run(["git", *args], cwd=at or ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
    if check and done.returncode:
        raise RuntimeError(f"git {args[0]}: {done.stderr.strip() or done.stdout.strip()}")
    return done.stdout.strip()


def fresh_checkout(work, commit):
    """The folder is always the same, because the trials of a session name the files that a contestant is started with."""
    tree, mark = work / "nightly-checkout", work / "nightly-checkout.txt"
    says = mark.read_bytes() if mark.exists() else b""  # A power cut may leave it empty, but then there is no folder yet.
    if says not in (OURS, b"") or tree.exists() and says != OURS:
        raise RuntimeError(f"{tree} or {mark.name} isn't ours")
    if says != OURS:
        mark.write_bytes(OURS)
    if tree.exists():
        def force(function, path, _):
            os.chmod(path, stat.S_IWRITE)
            function(path)
        shutil.rmtree(tree, onexc=force)
    git("worktree", "add", "--force", "--force", "--detach", str(tree), commit)  # Twice, or the lock of one that was cut off stays.
    return tree


def commit_if_changed(tree, message):
    git("add", "-A", "--", *WRITTEN, at=tree)
    if git("diff", "--cached", "--name-only", at=tree):
        git("commit", "-m", message, at=tree)


def merge(tree, commit, track):
    """Brings `commit` into `tree`. Only what is drawn from the histories may clash."""
    git("merge", "--no-edit", commit, at=tree, check=False)
    clashing = git("diff", "--name-only", "--diff-filter=U", at=tree).splitlines()
    if not all(file.startswith(DRAWN) for file in clashing):
        raise RuntimeError(f"{FOLLOWED} clashes with the sessions of earlier nights in {', '.join(clashing)}")
    if clashing:
        git("checkout", "--theirs", "--", *clashing, at=tree)
        git("add", "--", *clashing, at=tree)
        git("commit", "--no-edit", at=tree)
    if git("rev-list", "--count", f"HEAD..{commit}", at=tree) != "0":
        raise RuntimeError(f"{FOLLOWED} can't be merged")
    if other := git("diff", "--name-only", commit, "HEAD", "--", ".", *(f":!{path}" for path in WRITTEN), at=tree):
        raise RuntimeError(f"{RESULTS} has more than sessions, or {FOLLOWED} went back: {other.splitlines()[0]} differs")
    track(tree, "draw")
    commit_if_changed(tree, f"Draw the charts again after a merge of {FOLLOWED}")


def session(work, library, track):
    """Measures `library` if it changed, and says whether it did. The branch gets all of it at once or nothing."""
    lock = ROOT / git("rev-parse", "--git-path", f"{RESULTS}.lock")
    if lock.exists() and time.time() - lock.stat().st_mtime > OLD_LOCK_S:
        lock.unlink()  # A power cut left it.
    before = git("rev-parse", "--verify", "--quiet", RESULTS, check=False)
    commit = git("rev-parse", "--verify", FOLLOWED)
    tree = fresh_checkout(work, before or commit)
    merge(tree, commit, track)
    merged = git("rev-parse", "HEAD", at=tree)
    track(tree, "run", library)
    commit_if_changed(tree, f"Measure {library} at {git('rev-parse', '--short', commit)}")
    after = git("rev-parse", "HEAD", at=tree)
    if after == merged:
        return "nothing new"
    git("update-ref", RESULTS, after, before or "0" * 40)  # Only if nobody has moved it since.
    return "measured"


def track(tree, *args):
    # The first sessions of the voice agents ran with a raised priority, so all others have to.
    raised = [sys.executable, "-I", "tools/bench/raised.py"] if "agent" in args else []
    # Named, or a program without a window would print nowhere.
    done = subprocess.run([*raised, "node", "tools/bench/track.mjs", *args], cwd=tree, creationflags=NO_WINDOW, stdout=sys.stdout, stderr=sys.stderr)
    if done.returncode:
        sys.exit(done.returncode)  # It has said why.


# The night, which starts one session after the other and ends them.

class LastInput(C.Structure):
    _fields_ = [("size", C.c_uint), ("tick", C.c_uint)]


def untouched_s():
    last = LastInput(C.sizeof(LastInput), 0)
    C.windll.user32.GetLastInputInfo(C.byref(last))
    return ((k32.GetTickCount() - last.tick) & 0xFFFFFFFF) / 1000


def job():
    """A Windows job whose processes end when its handle is closed, so also when this program ends in whatever way."""
    handle = k32.CreateJobObjectW(None, None)
    limits = (C.c_uint32 * 36)()  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    limits[4] = 0x2000  # its LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not k32.SetInformationJobObject(handle, 9, limits, C.sizeof(limits)):
        raise C.WinError(C.get_last_error())
    return handle


def left_s(until):
    return (until - datetime.datetime.now()).total_seconds()


def run(command, env, log, until):
    """The exit code of `command`, or why it was ended or not started, and what it printed. Nothing that it started stays."""
    while untouched_s() < UNUSED_S and left_s(until) > 0:
        time.sleep(min(POLL_S, left_s(until)))
    if left_s(until) <= 0:
        return OVER, ""
    size = log.stat().st_size if log.exists() else 0
    tree = job()
    try:
        began = time.monotonic()
        with open(log, "ab") as out:
            child = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=out, creationflags=NO_WINDOW | SUSPENDED)
        if not k32.AssignProcessToJobObject(tree, int(child._handle)):
            child.kill()
            raise C.WinError(C.get_last_error())
        ntdll.NtResumeProcess(int(child._handle))
        ended = None
        while ended is None:
            try:
                ended = child.wait(max(0, min(POLL_S, left_s(until))))
            except subprocess.TimeoutExpired:
                ended = OVER if left_s(until) <= 0 else IN_USE if untouched_s() < time.monotonic() - began else None
    finally:
        k32.CloseHandle(tree)
    child.wait()
    with open(log, "rb") as file:
        file.seek(size)
        return ended, file.read().decode("utf-8", "replace").strip()


def outcome(command, env, log, until):
    """What `command` said at last, or why it said nothing. It starts again as often as somebody's use of the computer ends it."""
    ended = IN_USE
    while ended == IN_USE:
        ended, said = run(command, env, log, until)
    if ended == OVER:
        return f"not finished: {OVER}"
    lines = said.splitlines()
    if ended == 0:
        return lines[-1] if lines else "failed: it said nothing"
    return f"failed: {next((line for line in reversed(lines) if 'Error: ' in line), f'exit code {ended}')}"


def night(work, until, libraries):
    logs = work / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    blood = pathlib.Path(os.environ["LOCALAPPDATA"], "Programs/Blood/bin")
    env = {**os.environ, "BENCH_WORK": str(work), "BENCH_PYTHON": sys.executable, "PATH": f"{blood};{os.environ['PATH']}"}
    alone = open(work / "nightly.lock", "w")
    msvcrt.locking(alone.fileno(), msvcrt.LK_NBLCK, 1)  # Fails if another night runs. Windows frees it in whatever way we end.

    def note(line):
        with open(work / "nightly.txt", "a", encoding="utf-8") as file:
            file.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M} {line}\n")

    (work / "nightly.txt").write_text("", encoding="utf-8")
    note("started")
    for library in libraries:
        note(f"{library}: {outcome([sys.executable, '-I', __file__, str(work), '--session', library], env, logs / f'nightly_{library}.log', until)}")
    if datetime.date.today().weekday() == 0:
        note(f"newer releases of the others: {outcome([sys.executable, '-I', __file__, str(work), '--newest'], env, logs / 'nightly_newest.log', until)}")
    note("ended")


def main():
    work, *rest = sys.argv[1:]
    work = pathlib.Path(work).resolve()
    if rest[:1] == ["--session"]:
        print(session(work, rest[1], track), flush=True)
        return
    if rest[:1] == ["--newest"]:
        track(fresh_checkout(work, FOLLOWED), "newest")
        return
    hour, minute = map(int, (rest[0] if rest else "08:00").split(":"))
    night(work, datetime.datetime.now().replace(hour=hour, minute=minute, second=0, microsecond=0), rest[1:] or LIBRARIES)


if __name__ == "__main__":
    main()
