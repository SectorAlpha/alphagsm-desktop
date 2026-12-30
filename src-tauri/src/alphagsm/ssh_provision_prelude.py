# Must run before every other import: under `python3 -` and `-c` the remote
# user's home (the working directory) would otherwise shadow the standard library.
import sys
sys.path[:] = [entry for entry in sys.path if entry not in ("", ".")]
import os
if sys.path and sys.path[0] == os.getcwd():
    del sys.path[0]
