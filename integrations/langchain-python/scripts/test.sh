#!/bin/sh
# Runs the tests in a local virtualenv (.venv, git-ignored). The mapdove client comes from packages/sdk-python (it is
# not on PyPI yet). PYTHON picks the interpreter (default: the newest python3.1x found, langchain-core needs 3.10+).
set -e
cd "$(dirname "$0")/.."
if [ ! -x .venv/bin/python ]; then
  py="${PYTHON:-}"
  if [ -z "$py" ]; then
    for v in 3.13 3.12 3.11 3.10; do command -v "python$v" >/dev/null 2>&1 && py="python$v" && break; done
  fi
  "${py:-python3}" -m venv .venv
fi
if [ ! -f .venv/.installed ] || [ pyproject.toml -nt .venv/.installed ]; then
  .venv/bin/python -m pip install -q -e ../../packages/sdk-python -e '.[test]'
  touch .venv/.installed
fi
.venv/bin/python -m pytest -q "$@"
