#!/bin/sh
# These standalone Bun programs only link system libraries. Rewriting their
# ELF layout for an unnecessary RUNPATH breaks startup on Linux ARM64.
case "$1:$3" in
  --set-rpath:*/usr/bin/foxnio-server|--set-rpath:*/usr/bin/omp-core) exit 0 ;;
esac
exec "$FOXNIO_PATCHELF" "$@"
