"""Where the Learn runtime and the installed-by-default pack live in this repo (docs/learn/pack-contract.md).

The runtime (minitorch, lab, the checker) stays in python/learn/. Each pack is a folder under packs/:
    packs/<pack id>/pack.toml      the pack's identity
    packs/<pack id>/content/       curriculum.toml, concepts/, glossary.toml, … (the pack's text)
    packs/<pack id>/python/        the pack's teaching modules and their tests
Set LEARN_PACK to work on another pack; it defaults to "ai".
"""
import os
from pathlib import Path

RUNTIME_DIR = Path(__file__).resolve().parent
REPO = RUNTIME_DIR.parents[1]
PACK_ID = os.environ.get("LEARN_PACK", "ai")
PACK_DIR = REPO / "packs" / PACK_ID
PACK_CONTENT = PACK_DIR / "content"
PACK_PYTHON = PACK_DIR / "python"
