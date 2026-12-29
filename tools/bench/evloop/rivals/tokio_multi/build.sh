#!/bin/sh
# tokio on its default multi-thread runtime, built with the current-thread one: sh build.sh WORK [VERSION]
exec sh "$(dirname "$0")/../tokio/build.sh" "$@"
