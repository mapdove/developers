#!/bin/sh
# Runs the Python client's tests in a local virtualenv (.venv, git-ignored); installs the package on first use.
set -e
cd "$(dirname "$0")/.."
[ -x .venv/bin/python ] || python3 -m venv .venv
if [ ! -f .venv/.installed ] || [ pyproject.toml -nt .venv/.installed ]; then
  .venv/bin/python -m pip install -q -e '.[test]'
  touch .venv/.installed
fi
.venv/bin/python -m pytest -q "$@"
