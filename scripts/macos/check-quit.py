"""Run the quit command on a clean Mac runner with the CDP port unresponsive."""

import os
import select
import socket
import subprocess
import sys
import time


def request_line(listener):
    connection, _ = listener.accept()
    with connection:
        connection.settimeout(0.5)
        try:
            return connection.recv(200).split(b"\r\n", 1)[0].decode(errors="replace")
        except OSError:
            return "(no request)"


pid = int(sys.argv[-1])
with socket.socket() as listener:
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", 9333))
    listener.listen()
    quit_command = subprocess.Popen(sys.argv[1:])
    while quit_command.poll() is None:
        if select.select([listener], [], [], 0.05)[0]:
            print("Before quit: " + request_line(listener))
    if quit_command.returncode:
        sys.exit("The quit command failed")
    start = time.monotonic()
    while time.monotonic() - start < 5:
        if select.select([listener], [], [], 0.05)[0]:
            sys.exit("Alter contacted the browser during shutdown: " + request_line(listener))
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            print("Quit completed in %.2fs" % (time.monotonic() - start))
            sys.exit(0)
    sys.exit("Alter took over five seconds to quit")
