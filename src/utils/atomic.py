"""Replace complete files without exposing a partly-written image or setting."""
import os
import tempfile
from pathlib import Path


def atomic_write(path: Path, contents: bytes):
    path = Path(path)
    temporary = tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False)
    try:
        with temporary as stream:
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary.name, path)
        if hasattr(os, "O_DIRECTORY"):
            folder = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(folder)
            finally:
                os.close(folder)
    finally:
        Path(temporary.name).unlink(missing_ok=True)
