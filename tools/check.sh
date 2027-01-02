#!/bin/sh
# Checks that the libraries stay independent, then type checks, lints and tests everything.
# Usage: sh tools/check.sh [--rules]   (--rules stops after the independence rules)
set -eu
cd "$(dirname "$0")/.."

bad=0
complain() { echo "rule broken: $1" >&2; bad=1; }

names=""
for dir in lib/*/; do names="$names $(basename "$dir")"; done

# A comment and a generated *_page.blood, which holds HTML and JavaScript, may use any word.
for dir in lib/*/; do
    name=$(basename "$dir")
    manifest="${dir}package.blood"
    [ -f "$manifest" ] || { complain "$manifest is missing"; continue; }
    if grep -qE '(^|[^_a-z])deps:' "$manifest"; then complain "$manifest has deps"; fi
    if grep -oE 'Dep \{ *name: "[^"]*"' "$manifest" | grep -qv '"verify"'; then
        complain "$manifest has a test dependency other than verify"
    fi
    if [ "$name" != evloop ] && ! grep -qE '^ *caps: \[\]' "$manifest"; then
        complain "$manifest must say caps: []"
    fi
    if grep -qE 'ffi' "$manifest"; then complain "$manifest uses C code"; fi
    # `caps: []` stops a package from doing I/O by itself, but not a function that asks its caller for the right.
    # `P256` of rtc is no I/O: it lets a program replace our P-256.
    if [ "$name" != evloop ] && grep -nE '(^|[^A-Za-z0-9_])(needs|provide)[[:space:]]*(\{|$)|std\.(os|perf)\.' "$dir"*.blood |
        grep -vE '^[^:]*(_page\.blood:|_tests\.blood:|:[0-9]+: *//)' | sed -E 's/(needs|provide) \{ P256(\.Plain)? \}//g' |
        grep -E '[^A-Za-z0-9_](needs|provide)[[:space:]]*(\{|$)|std\.(os|perf)\.' >&2; then
        complain "$name asks for I/O"
    fi
    for other in $names; do
        [ "$other" = "$name" ] && continue
        if grep -nE "(^|[^A-Za-z0-9_.\"])$other\.[A-Za-z]" "$dir"*.blood | grep -vE '^[^:]*(_page\.blood:|:[0-9]+: *//)' >&2; then
            complain "$name uses $other"
        fi
    done
done

# Whoever does not ask for the C code of optional/ must not have to build it.
if git grep --untracked -nE 'name *: *"awslc"' -- '*package.blood' ':!optional/awslc' ':!tools/e2e/awslc_check' >&2; then
    complain "a program that is built by default depends on optional/awslc"
fi

mark=$(printf '\357\273\277')
marked=$(git grep -lI "^$mark" -- '*.blood' '*.sh' '*.js' '*.mjs' || true)
[ -z "$marked" ] || complain "byte order mark in: $(echo "$marked" | tr '\n' ' ')"

sh lib/studio/editor/embed.sh --check >/dev/null || complain "lib/studio/editor_page.blood is older than lib/studio/editor/"
sh apps/parrot/page/embed.sh --check apps/parrot/page_html.blood >/dev/null ||
    complain "apps/parrot/page_html.blood is older than apps/parrot/page/"

for manifest in apps/*/package.blood; do
    [ -f "$manifest" ] || continue
    if grep -q 'ffi' "$manifest"; then complain "$manifest uses C code"; fi
    if grep -vE '^ *test_deps: \[Dep \{ name: "verify", source: \.Blood \}\]$' "$manifest" | grep -qE 'source *:'; then
        complain "$manifest has an outside dependency other than verify for its tests"
    fi
done

[ "$bad" -eq 0 ] || exit 1
echo "ok: the libraries are independent"
[ "${1:-}" != --rules ] || exit 0

blood check
blood lint
blood test
