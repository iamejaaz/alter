"""Run the quit command on a clean Mac runner with the CDP port unresponsive."""

import os
import select
import socket
import subprocess
import sys
import time

pid = int(sys.argv[-1])
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 9333))
    listener.listen()
    subprocess.run(sys.argv[1:], check=True)
    start = time.monotonic()
    while time.monotonic() - start < 5:
        if select.select([listener], [], [], 0.05)[0]:
            sys.exit("Alter contacted the browser during shutdown")
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            print("Quit completed in %.2fs" % (time.monotonic() - start))
            sys.exit(0)
    sys.exit("Alter took over five seconds to quit")
