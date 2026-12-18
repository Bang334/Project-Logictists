"""Windows-only host launched outside the calling terminal by windows_optimizer.ps1."""

import os
from pathlib import Path
import subprocess
import sys
import time
from datetime import datetime, timezone


def supervise(port: int, log_path: Path) -> int:
    failures = 0
    with log_path.open("a", encoding="utf-8", buffering=1) as log:
        def record(message: str) -> None:
            print(datetime.now(timezone.utc).isoformat(), f"host={os.getpid()}", message, file=log)

        while True:
            started = time.monotonic()
            process = subprocess.Popen(
                [sys.executable, "-X", "faulthandler", "-u", "-m", "uvicorn", "app.main:app",
                 "--host", "127.0.0.1", "--port", str(port), "--timeout-keep-alive", "75", "--no-access-log"],
                cwd=Path(__file__).resolve().parents[1],
                stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            record(f"started pid={process.pid} port={port}")
            code = process.wait()
            uptime = time.monotonic() - started
            record(f"exit pid={process.pid} code={code} uptime={uptime:.1f}s")
            if code == 0:
                return 0
            failures = 1 if uptime >= 300 else failures + 1
            if failures > 3:
                record("restart limit exceeded")
                return code
            time.sleep(2 ** (failures - 1))


if __name__ == "__main__":
    sys.exit(supervise(int(sys.argv[1]), Path(sys.argv[2])))
