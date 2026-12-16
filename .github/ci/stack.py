"""Docker Desktop-style callbacks for Mira's disposable GitHub Linux runner."""

import os
import subprocess
import sys
from pathlib import Path

import psutil


# Only these integration fixtures have callbacks from service containers.
FIXTURES = {f"{name}.integration.ts" for name in
            ("edge", "forge", "full", "gateway", "identity", "ragflow")}


def callbacks(parent):
    ports = set()
    for process in parent.children(recursive=True):
        try:
            if process.name() not in ("node", "MainThread"):
                continue
            args = process.cmdline()
            if "--test" in args or not any(
                (Path(a).parent.name == "stack" and Path(a).name in FIXTURES)
                or a == "server/main.ts" for a in args[1:]
            ):
                continue
            # Ubuntu 24.04 packages psutil 5.x. Newer releases renamed connections.
            connections = getattr(process, "net_connections", None) or process.connections
            for sock in connections(kind="tcp4"):
                if sock.status == psutil.CONN_LISTEN and sock.laddr.ip == "127.0.0.1":
                    ports.add(sock.laddr.port)
        except (psutil.NoSuchProcess, ProcessLookupError):
            continue
    return ports


def stop(process):
    process.terminate()
    process.wait(timeout=5)


def main():
    host = os.environ["MIRA_CI_BRIDGE"]
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or host != "172.30.0.1":
        raise RuntimeError("Only supported on the disposable GitHub runner bridge")
    stage = os.environ["STAGE"]
    if stage not in ("stack", "all"):
        raise ValueError(stage)
    relays = {}
    child = subprocess.Popen(["node", "scripts/verify.ts", stage, "--save",
                              f"--report=reports/{stage}.json"])
    parent = psutil.Process(child.pid)
    try:
        while child.poll() is None:
            try:
                active = callbacks(parent)
            except psutil.NoSuchProcess:
                break
            for port in relays.keys() - active:
                stop(relays.pop(port))
            for port in active - relays.keys():
                relays[port] = subprocess.Popen([
                    "socat", f"TCP4-LISTEN:{port},bind={host},fork,reuseaddr",
                    f"TCP4:127.0.0.1:{port}",
                ])
            if any(proc.poll() is not None for proc in relays.values()):
                raise RuntimeError("A Docker callback relay exited unexpectedly")
            try:
                child.wait(timeout=0.25)
            except subprocess.TimeoutExpired:
                pass
        return child.wait()
    finally:
        for proc in relays.values():
            stop(proc)
        if child.poll() is None:
            child.terminate()
            child.wait()


if __name__ == "__main__":
    sys.exit(main())
