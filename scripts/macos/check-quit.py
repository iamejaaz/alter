"""Run the quit command on a clean Mac runner and check that Alter exits in time."""

import os
import subprocess
import sys
import time

pid = int(sys.argv[-1])
if subprocess.run(sys.argv[1:]).returncode:
    sys.exit("The quit command failed")
start = time.monotonic()
while time.monotonic() - start < 5:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        print("Quit completed in %.2fs" % (time.monotonic() - start))
        sys.exit(0)
    time.sleep(0.05)
sys.exit("Alter took over five seconds to quit")
