"""Runtime tests (the checker): put python/learn on sys.path so `import check_concept` works."""
import os
import sys

RUNTIME = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if RUNTIME not in sys.path:
    sys.path.insert(0, RUNTIME)
