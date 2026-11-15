"""The one error minitorch raises for torch features it deliberately leaves out."""


class UnsupportedError(NotImplementedError, AttributeError):
    """A NotImplementedError. It is also an AttributeError so that `hasattr(torch, "x")`
    and tools that probe for optional attributes (pytest, IPython) keep working."""


def unsupported(what):
    """Build (not raise) the error for an unsupported torch feature `what`."""
    return UnsupportedError(
        f"minitorch does not support {what} — the lessons only use the subset in "
        f"TORCH_SUBSET.md")


def module_getattr(prefix):
    """A PEP 562 module-level __getattr__: unknown public names -> NotImplementedError."""
    def __getattr__(name):
        if name.startswith("_"):
            raise AttributeError(f"module {prefix!r} has no attribute {name!r}")
        raise unsupported(f"{prefix}.{name}")
    return __getattr__
