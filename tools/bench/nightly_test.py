"""python nightly_test.py : what a night does to the branches, and that nothing it started stays. Makes repositories in a temporary folder."""
import datetime
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import nightly

HISTORY, PAGE, CODE = "docs/benchmark/history/rtc.jsonl", "docs/performance.md", "lib/rtc.blood"
git = nightly.git


def write(tree, files):
    for name, text in files.items():
        (tree / name).parent.mkdir(parents=True, exist_ok=True)
        (tree / name).write_text(text, encoding="utf-8", newline="\n")


def draw(tree):
    drawn = f"drawn {len((tree / HISTORY).read_text().splitlines())}\n"
    write(tree, {PAGE: drawn, "README.md": (tree / "README.md").read_text().splitlines()[0] + "\n" + drawn})


def measure(tree, *args):
    """Stands for track.mjs: each session of a library that is new adds a line to its history."""
    if args[0] == "run" and "new" in (tree / CODE).read_text():
        write(tree, {HISTORY: (tree / HISTORY).read_text() + "2\n"})
    draw(tree)


class Session(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.root, self.work = pathlib.Path(folder.name, "repo"), pathlib.Path(folder.name, "work")
        self.work.mkdir()
        self.root.mkdir()
        nightly.ROOT = self.root
        git("init", "-q", "-b", "public")
        for key, value in {"user.name": "test", "user.email": "test@example.org", "core.autocrlf": "false"}.items():
            git("config", key, value)
        self.on_public({HISTORY: "1\n", PAGE: "drawn 1\n", "README.md": "by hand\ndrawn 1\n", CODE: "new\n",
                        "docs/benchmark/charts/a.svg": "", "docs/benchmark/computers.json": "{}"})

    def on_public(self, files):
        write(self.root, files)
        git("add", "-A")
        git("commit", "-q", "-m", "on public")

    def session(self, track=measure):
        return nightly.session(self.work, "rtc", track)

    def result(self, name):
        return git("show", f"{nightly.RESULTS}:{name}")

    def test_a_session_becomes_a_commit_on_the_branch_and_what_is_not_new_does_not(self):
        self.assertEqual((self.session(), self.result(HISTORY)), ("measured", "1\n2"))
        self.assertEqual(git("log", "-1", "--format=%s", nightly.RESULTS), f"Measure rtc at {git('rev-parse', '--short', 'refs/heads/public')}")
        before = git("rev-parse", nightly.RESULTS)
        self.assertEqual(self.session(lambda tree, *args: draw(tree)), "nothing new")
        self.assertEqual(git("rev-parse", nightly.RESULTS), before)

    def test_the_checkout_of_somebody_is_not_touched(self):
        write(self.root, {PAGE: "somebody writes\n", "docs/private.txt": "secret\n"})
        before = git("status", "--porcelain"), git("rev-parse", "public")
        self.session()
        self.assertEqual((git("status", "--porcelain"), git("rev-parse", "public")), before)
        self.assertNotIn("private", git("ls-tree", "-r", "--name-only", nightly.RESULTS))

    def test_whatever_a_crash_left_in_the_checkout_is_thrown_away(self):
        def crash(tree, *args):
            write(tree, {CODE: "half\n", HISTORY: "half"})
            git("add", "-A", at=tree)
            write(tree, {"index.lock": ""})
            (pathlib.Path(git("rev-parse", "--absolute-git-dir", at=tree)) / "index.lock").touch()
            raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.session(crash)
        self.assertEqual(git("for-each-ref", nightly.RESULTS), "")
        self.assertEqual((self.session(), self.result(HISTORY), self.result(CODE)), ("measured", "1\n2", "new"))

    def test_a_lock_that_a_power_cut_left_goes_away_but_not_a_new_one(self):
        lock = self.root / ".git" / f"{nightly.RESULTS}.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.touch()
        with self.assertRaisesRegex(RuntimeError, "update-ref"):
            self.session()
        os.utime(lock, (0, 0))
        self.assertEqual(self.session(), "measured")

    def test_what_is_drawn_may_clash_and_what_is_written_by_hand_comes_from_public(self):
        self.session()
        self.on_public({PAGE: "other\n", "README.md": "new by hand\nother\n", CODE: "old\n"})
        self.assertEqual(self.session(), "nothing new")
        self.on_public({CODE: "new again\n"})
        self.assertEqual(self.session(), "measured")
        self.assertEqual((self.result(HISTORY), self.result("README.md")), ("1\n2\n2", "new by hand\ndrawn 3"))

    def test_sessions_that_clash_stay_as_they_are(self):
        self.session()
        before = git("rev-parse", nightly.RESULTS)
        self.on_public({HISTORY: "1\nother\n"})
        with self.assertRaisesRegex(RuntimeError, "clashes"):
            self.session()
        self.assertEqual(git("rev-parse", nightly.RESULTS), before)

    def test_a_checkout_that_was_cut_off_while_it_was_made_is_made_again(self):
        self.session()
        (self.root / ".git/worktrees/nightly-checkout/locked").write_text("initializing")  # What git leaves then.
        self.assertEqual(self.session(), "measured")

    def test_a_folder_of_somebody_else_is_not_thrown_away(self):
        for mine in ("nightly-checkout.txt", "nightly-checkout/mine.txt"):
            write(self.work, {mine: "mine"})
            with self.assertRaisesRegex(RuntimeError, "isn't ours"):
                self.session()
            self.assertEqual((self.work / mine).read_text(), "mine")
            (self.work / "nightly-checkout.txt").unlink(missing_ok=True)

    def test_only_what_is_on_public_is_measured(self):
        first = git("rev-parse", "public")
        self.on_public({CODE: "new and newer\n"})
        git("tag", "public", first)
        self.assertEqual((self.session(), self.result(CODE)), ("measured", "new and newer"))
        git("reset", "-q", "--hard", first)
        with self.assertRaisesRegex(RuntimeError, "went back"):
            self.session()

    def test_results_that_somebody_moved_stay_as_they_are(self):
        self.session()

        def meanwhile(tree, *args):
            measure(tree, *args)
            git("update-ref", nightly.RESULTS, "refs/heads/public")
        with self.assertRaisesRegex(RuntimeError, "update-ref"):
            self.session(meanwhile)
        self.assertEqual(git("rev-parse", nightly.RESULTS), git("rev-parse", "public"))


class Run(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.log, self.pid = pathlib.Path(folder.name, "log"), pathlib.Path(folder.name, "pid")
        nightly.ROOT, nightly.POLL_S, nightly.untouched_s = folder.name, 0.2, lambda: 9999

    def run_parent(self, then, seconds):
        """Runs a program that starts another one and then does `then`. Says how the run ended, and whether the other one lives."""
        parent = (f"import subprocess, sys, time; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
                  f"open(r'{self.pid}', 'w').write(str(p.pid)); print('ready', flush=True); {then}")
        ended, said = nightly.run([sys.executable, "-c", parent], dict(os.environ), self.log, datetime.datetime.now() + datetime.timedelta(seconds=seconds))
        time.sleep(0.3)
        listed = subprocess.run(["tasklist", "/NH", "/FI", f"PID eq {self.pid.read_text()}"], capture_output=True, text=True, errors="replace").stdout
        return ended, said, "python" in listed.lower()

    def test_what_a_program_started_ends_with_it(self):
        self.assertEqual(self.run_parent("sys.exit(3)", 30), (3, "ready", False))

    def test_everything_ends_when_the_time_is_over(self):
        self.assertEqual(self.run_parent("time.sleep(60)", 3), (nightly.OVER, "ready", False))

    def test_everything_ends_when_somebody_touches_the_computer(self):
        nightly.untouched_s = lambda: 0 if self.pid.exists() and self.pid.read_text() else 9999
        self.assertEqual(self.run_parent("time.sleep(60)", 30), (nightly.IN_USE, "ready", False))

    def test_nothing_starts_after_the_time_is_over_or_while_somebody_uses_the_computer(self):
        command = [sys.executable, "-c", f"open(r'{self.pid}', 'w')"]
        for untouched, seconds in ((9999, 0), (9999, -3600), (0, 1)):
            nightly.untouched_s = lambda: untouched
            ended, _ = nightly.run(command, dict(os.environ), self.log, datetime.datetime.now() + datetime.timedelta(seconds=seconds))
            self.assertEqual((ended, self.pid.exists()), (nightly.OVER, False))

    def test_a_failure_is_told_as_one(self):
        until = datetime.datetime.now() + datetime.timedelta(seconds=30)
        for code, told in (("print('x'); print('measured')", "measured"), ("print('Error: busy'); print('at line 1'); exit(1)", "failed: Error: busy"), ("exit(2)", "failed: exit code 2"), ("", "failed: it said nothing")):
            self.assertEqual(nightly.outcome([sys.executable, "-c", code], dict(os.environ), self.log, until), told)


    def test_what_the_tracker_says_is_told(self):
        here = pathlib.Path(nightly.__file__).parent
        tree = self.log.parent
        write(tree, {"tools/bench/raised.py": (here / "raised.py").read_text(encoding="utf-8")})
        until = datetime.datetime.now() + datetime.timedelta(seconds=30)
        for does, told in (("console.log('none to measure')", "none to measure"), ("throw new Error('busy')", "failed: Error: busy")):
            write(tree, {"tools/bench/track.mjs": does})
            for args in (("newest",), ("run", "agent")):
                code = f"import sys; sys.path.insert(0, r'{here}'); import nightly; nightly.track(r'{tree}', *{args})"
                self.assertEqual(nightly.outcome([sys.executable, "-c", code], dict(os.environ), self.log, until), told)


unittest.main()
