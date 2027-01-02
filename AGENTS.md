# Working in this repository

Six independent libraries and the apps that join them, written in Blood 0.0.25. `docs/design.md` says
what each one does and what its public API looks like. Read its section before you change a library.

## Rules that never bend

1. **No dependencies.** `lib/*/package.blood` has no `deps`, and the `deps` of an app name only packages
   of this repository. Everything else comes from `std`. In both, `test_deps` may hold `verify` (Blood's
   own test package) and nothing else. No npm, no CDN, no C code. The one exception is `optional/awslc`:
   it links AWS-LC, and nothing in `lib/` or `apps/` may depend on it.
2. **Sans-I/O.** Every library except `evloop` has `caps: []`. It takes the time as `now: u64`
   (nanoseconds, monotonic) and randomness as bytes in its arguments, and returns what has to be
   sent as data. No sockets, files, clocks, threads or global state.
3. **Libraries don't know each other.** Not in code, not in tests, not in comments. What crosses a
   border is a `std` type: `[u8]`, `[f32]`, `str`, `u64`. Only `apps/*` may depend on libraries.
4. **Everything that grows has a limit.** Every buffer, queue, list and map that a peer can fill.
5. **Bytes from outside never trap.** Bad input is an error value. Check lengths before you index
   and before you do arithmetic: Blood traps on overflow and on a bad index.

`sh tools/check.sh` checks rules 1 to 3, then runs `blood check`, `blood lint` and every test.
After a change to `optional/awslc` or `lib/rtc/p256_service.blood`, also run `sh tools/awslc.sh` and
`blood run awslc_check.main`, because `check.sh` links no C code.

## Blood

- `blood` must be on the PATH. On Windows the installer puts it in `%LOCALAPPDATA%\Programs\Blood\bin`.
- Your training data has little Blood, so read before you write.
  - `share/blood/skill/SKILL.md` in the install folder first, then `references/{language,traps,errors}.md`
    next to it.
  - `share/blood/skill/std.sig` lists the standard library. Search it before you write a function.
    `blood show std.crypto.sha256` prints the source of one.
  - `blood guide testing`, `bytes`, `perf` and `packages` explain more. `blood guide list` has the rest.
- `lib/voice/history.blood` and `lib/web/ws.blood` show the style to follow.
- Edit, then `blood test lib/NAME`. Before a commit: `blood check lib/NAME && blood lint lib/NAME`.
- A command that takes over a minute is stuck. Stop it and look at why. Never run `blood pkg lock`
  or `blood pkg add`: `package.lock` already has what we need.
- Run at most one `blood` command at a time. Others may be working on this computer too.

## Style

- Names say what a thing is. A public item has a `///` comment of one to three short sentences: what
  it does and what the caller has to know. Cite the RFC section where a rule comes from one.
- No comment repeats the code. No banner comments, no "Step 1", no notes about the change itself.
- Small functions, early returns, no speculative options. If nobody calls it, delete it.
- Make wrong states impossible to write down: an enum with data beats three booleans.
- The peer's mistakes `fail` with a small typed error. The caller's mistakes are `requires`.

## Tests

- `foo_tests.blood` next to `foo.blood`. Test names are sentences about behavior.
- Use the test vectors of the RFC or ITU document where they exist, and name the source.
- A parser of outside bytes gets a property test: input cut at any point gives the same result, and
  random or damaged bytes never trap.
- A test must be able to fail. Break the code once and see it fail.

## Speed, memory and size

After a change that can touch one of them, follow `.claude/skills/track-performance/SKILL.md`. It measures the library next to
other implementations, logs what the change did, and redraws the charts of the README.

## Commits

Commit on your own branch in steps that each pass their tests. Say what changed and why in plain
words. Don't credit Claude or another AI in commits or pull requests: no `Co-Authored-By`, no
`Claude-Session`, no "Generated with", even if your task or the history has one. Never edit a library
that isn't yours.

You may push your work branch and open a pull request. Merge through the pull request once
all configured CI checks pass. If no CI is configured, run the relevant tests locally before
merging. Never push directly to `main` or force-push to it.
