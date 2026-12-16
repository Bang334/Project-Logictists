"""Portable Windows runner for the December 75/150 rolling experiment."""
import concurrent.futures
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent
d = ROOT / "work"
lock = threading.Lock()
groups = ["C4", "D8", "C7", "Dc", "Ca", "Di"]


def save(path: Path, content: str) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(content, encoding="utf8")
    tmp.replace(path)


def result(k: str) -> dict | None:
    path = d / f"st{k}.json"
    if not path.exists():
        return None
    rows = json.loads(path.read_bytes())
    first = rows[0]
    return dict(rows[-1], hours=first["hours"], drivers=first["drivers"],
                first=first["first"], placed=first["scheduled"])


def call(k: str) -> None:
    if result(k):
        return
    print("Running", k, flush=True)
    for script, output in [("smrun", "res"), ("smstats", "st")]:
        if (d / f"{output}{k}.json").exists():
            continue
        for attempt in range(2):
            log_path = d / f"{script}{k}.{attempt}.log"
            with log_path.open("w", encoding="utf8") as log:
                p = subprocess.Popen([sys.executable, "-X", "utf8", str(ROOT / (script + ".py")), k],
                                     stdout=log, stderr=subprocess.STDOUT)
                try:
                    code = p.wait(timeout=1200)
                except subprocess.TimeoutExpired:
                    subprocess.run(["taskkill.exe", "/PID", str(p.pid), "/T", "/F"], check=True)
                    code = 1
            if code == 0:
                break
        if code:
            raise RuntimeError(f"Failed {k}, see {log_path}")
    with lock:
        print(time.strftime("%H:%M:%S"), k, result(k), flush=True)
        subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "report.py")], check=True)


def scenarios(s: str):
    seen = set()
    for m in ["4", "3", "5", "2", "3.5", "2.5", "4.5"]:
        raw = json.loads((d / f"sm{s}{m}.json").read_bytes())
        ids = tuple(o["id"] for o in raw["orders"])
        if ids not in seen:
            seen.add(ids)
            yield s + m


def rank(k: str) -> tuple:
    r = result(k)
    if not r:
        raise ValueError(k)
    return (-r["scheduled"], r["total"], -r["hours"], r["late"], r["elapsed"])


def batch(keys: list[str]) -> None:
    with concurrent.futures.ThreadPoolExecutor(max_workers=int(os.environ.get("BENCH_WORKERS", "1"))) as ex:
        list(ex.map(call, keys))
    if not all(result(k) for k in keys):
        raise RuntimeError("Incomplete batch")


def prepare() -> list[str]:
    from app.models import FleetOptimizationRequest
    d.mkdir(exist_ok=True)
    data = json.loads(gzip.decompress((ROOT / "inputs.json.gz").read_bytes()))
    save(d / "windows.json", json.dumps(data.pop("windows")))
    for name, payload in data.items():
        FleetOptimizationRequest.model_validate(payload)
        save(d / f"sm{name}.json", json.dumps(payload))
    sets = {s: list(scenarios(s)) for s in groups}
    first = [sets[s][i] + "-30-40" for i in range(7) for s in groups if i < len(sets[s])]
    if len(first) != 40:
        raise ValueError("Invalid candidate sets")
    for k, rows in json.loads((ROOT / "checkpoint.json").read_bytes()).items():
        if k not in first or not rows or rows[-1]["key"] != k:
            raise ValueError(f"Invalid checkpoint {k}")
        if not result(k):
            save(d / f"st{k}.json", json.dumps(rows))
    print("Round 1 verified:", sum(bool(result(k)) for k in first), "/ 40", flush=True)
    return first


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Validation requires Python without -O")
    first = prepare()
    if "--check" in sys.argv:
        print("Next:", next((k for k in first if not result(k)), "round 2 or later"))
        sys.exit(0)
    batch(first)
    best = {s: sorted([k for k in first if k.startswith(s)], key=rank)[:2] for s in groups}
    second = [best[s][i].split("-")[0] + "-" + t
              for t in ["15-20", "60-80", "10-15", "45-60", "90-120"] for i in range(2) for s in groups]
    batch(second)
    winners = {s: sorted([k for k in second + best[s] if k.startswith(s)], key=rank)[:2] for s in groups}
    batch([winners[s][i] + "-" + str(n) for n in [2, 3] for i in range(2) for s in groups])
    print("COMPLETE", flush=True)
