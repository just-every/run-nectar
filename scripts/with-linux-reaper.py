"""Run a command with a child-process reaper in a Linux container."""

import ctypes
import os
import signal
import subprocess
import sys


def main(command):
    if sys.platform != "linux" or not command:
        sys.exit("Usage on Linux: python3 scripts/with-linux-reaper.py COMMAND [ARGS...]")

    # PR_SET_CHILD_SUBREAPER makes this process adopt orphaned descendants
    # instead of leaving them to a container PID 1 that may never wait on them.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Cannot become a child-process reaper")

    with subprocess.Popen(command) as child:
        def forward(signum, _frame):
            try:
                os.kill(child.pid, signum)
            except ProcessLookupError:
                pass

        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, forward)

        while True:
            pid, status = os.waitpid(-1, 0)
            if pid == child.pid:
                child.returncode = os.waitstatus_to_exitcode(status)
                break

        # Reap exited children without waiting for detached, live commands.
        try:
            while os.waitpid(-1, os.WNOHANG)[0]:
                pass
        except ChildProcessError:
            pass

    return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
