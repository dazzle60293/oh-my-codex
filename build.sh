#!/usr/bin/env bash
# Build the extension package (oh-my-codex-<version>.vsix) from this checkout.
#   ./build.sh [--clean] [--skip-tests]
# Needs Node.js 20+ and npm. Prints the path of the vsix on the last line.
set -euo pipefail
cd "$(dirname "$0")"

clean=0 notest=0
while [ $# -gt 0 ]; do
  case $1 in
    --clean) clean=1 ;;
    --skip-tests) notest=1 ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
command -v node >/dev/null && command -v npm >/dev/null || die "Node.js 20+ and npm are required."
major=$(node -p "process.versions.node.split('.')[0]")
[ "$major" -ge 20 ] || die "Node.js 20 or later is required (found $(node -v))."

[ $clean = 1 ] && rm -rf dist node_modules

# install dependencies unless node_modules is already current
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "==> installing dependencies"
  npm ci --ignore-scripts --include=dev --include=optional
fi

version=$(node -p "require('./package.json').version")
out=oh-my-codex-$version.vsix
if [ $notest = 1 ]; then
  echo "==> building (tests skipped)"
  npm run check && npm run build
  npx --no-install vsce package --out "$out" --no-dependencies --allow-missing-repository --skip-license
else
  echo "==> checking, building, testing, packaging"
  npm run package
fi
[ -f "$out" ] || die "build finished but $out was not created"
echo "==> built $out ($(wc -c <"$out" | tr -d ' ') bytes)"
echo "$PWD/$out"
