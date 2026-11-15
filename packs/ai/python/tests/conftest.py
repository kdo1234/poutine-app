"""Registers the `B` fixture (real torch and minitorch) for every test in this folder.
The helpers live in lesson_backends.py: a module named `conftest` would clash with
python/learn/minitorch/tests/conftest.py when both folders run in one pytest session."""

from lesson_backends import B  # noqa: F401
