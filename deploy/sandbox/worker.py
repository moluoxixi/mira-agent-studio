"""One DSH turn, offline. Only the pinned broker outside the container calls a model."""
import hashlib
import json
import os
import resource
import signal
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from deepseek_harness import DeepSeekHarness

ROOT = Path("/dev/shm/mira")
MAX_LINE = 1_048_576
PREFIX = "Mira Web / one authorized turn\n"


def require(ok):
    if not ok:
        raise ValueError("run policy rejected")


def write(kind, **data):
    print(json.dumps({"type": kind, **data}, ensure_ascii=False, separators=(",", ":")), flush=True)


def read():
    line = sys.stdin.buffer.readline(MAX_LINE + 1)
    require(0 < len(line) <= MAX_LINE and line.endswith(b"\n"))
    return line[:-1].decode()


def check_environment():
    # No task input is read until both inspector (host) and worker (guest) agree.
    require(os.geteuid() == os.getegid() == 65532)
    require(not Path("/var/run/docker.sock").exists())
    require(not os.access("/opt/mira", os.W_OK))
    status = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines())
    require(int(status["CapEff"], 16) == int(status["CapBnd"], 16) == 0)
    require(int(status["NoNewPrivs"]) == 1 and int(status["Seccomp"]) == 2)
    require(not "".join(Path("/proc/net/route").read_text().splitlines()[1:]).strip())
    cg = Path("/sys/fs/cgroup")
    cpu, period = map(int, (cg / "cpu.max").read_text().split())
    mem = int((cg / "memory.max").read_text())
    pids = int((cg / "pids.max").read_text())
    require(0 < cpu <= period and 0 < mem <= 536870912 and 0 < pids <= 64)
    require(any(row.startswith("shm /dev/shm tmpfs ") for row in Path("/proc/mounts").read_text().splitlines()))
    # Route selection only. No payload is sent, and the documentation address is not a service.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        require(probe.connect_ex(("192.0.2.1", 9)) != 0)
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH="/usr/local/bin:/usr/bin:/bin", HOME=str(ROOT), TMPDIR="/tmp", LANG="C.UTF-8")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024 * 1024,) * 2)
    ROOT.mkdir(mode=0o700, exist_ok=False)
    os.chdir(ROOT)
    return dict(uid=os.geteuid(), pids=pids, memory=mem, cpu=cpu / period, network="none")


class Bridge(BaseHTTPRequestHandler):
    """Translate the SDK's loopback-only Messages request to the one approved model call."""
    def log_message(self, *args):
        pass

    def event(self, kind, **fields):
        payload = json.dumps({"type": kind, **fields}, ensure_ascii=False, separators=(",", ":"))
        self.wfile.write(f"event: {kind}\ndata: {payload}\n\n".encode())
        self.wfile.flush()

    def do_POST(self):
        size = int(self.headers.get("content-length", "0"))
        require(0 < size < 3 * MAX_LINE and self.path == "/v1/messages")
        req = json.loads(self.rfile.read(size))
        require(req.get("stream") is True and not req.get("tools") and self.server.calls == 0)
        require(len(req["messages"]) == 1 and req["messages"][0]["role"] == "user")
        first = req["messages"][0]["content"][0]
        require(first["type"] == "text" and first["text"] == PREFIX + self.server.turn)
        self.server.calls += 1
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.event("message_start", message={
            "id": "msg_mira", "type": "message", "role": "assistant", "content": [],
            "model": req["model"], "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 0, "output_tokens": 0},
        })
        self.event("content_block_start", index=0, content_block={"type": "text", "text": ""})
        # Only a digest leaves the sandbox. It cannot supply a URL, role, command, or model.
        write("generate", digest=hashlib.sha256(self.server.turn.encode()).hexdigest())
        total = 0
        while True:
            frame = json.loads(read())
            if frame["type"] == "finish":
                break
            require(frame["type"] == "delta" and isinstance(frame["text"], str))
            total += len(frame["text"])
            require(total <= 150000)
            self.event("content_block_delta", index=0, delta={"type": "text_delta", "text": frame["text"]})
        self.event("content_block_stop", index=0)
        self.event("message_delta", delta={"stop_reason": "end_turn", "stop_sequence": None},
                   usage={"output_tokens": frame["tokens"]})
        self.event("message_stop")
        self.server.complete = True


class Once(HTTPServer):
    calls = 0
    complete = False

    def handle_error(self, *_):
        write("error", stage="bridge")
        os._exit(70)


def execute():
    signal.alarm(145)
    limits = check_environment()
    with Once(("127.0.0.1", 0), Bridge) as broker:
        threading.Thread(target=broker.serve_forever, daemon=True).start()
        with DeepSeekHarness(
            profile="sdk-minimal", model="deepseek-v4-flash", max_tokens=4096,
            dsh_home=str(ROOT / "home"), cwd=str(ROOT),
            patches=("/opt/mira/cordis.patch.yml",),
            # The bundled adapter requires a nonempty value. This is a literal placeholder.
            api_key="offline-no-credential", base_url=f"http://127.0.0.1:{broker.server_port}",
            initialize_timeout_seconds=15, request_timeout_seconds=125,
            env={"DSH_SYSTEM_PROMPT": "Mira single authorized text turn. No tools.", "DSH_CONTEXT_WINDOW": "1000000"},
        ) as harness:
            write("ready", **limits)
            broker.turn = read()
            request = json.loads(broker.turn)
            require(set(request) == {"system", "text", "history"})
            # Never interpret a user's slash command as a native harness command.
            result = harness.run(PREFIX + broker.turn)
            require(result.finish_reason == "completed" and broker.calls == 1 and broker.complete)
            require(sum(e.get("type") == "assistant/message" for e in result.events) == 1)
            write("done", text=result.final_response)


if __name__ == "__main__":
    try:
        execute()
    except Exception:
        write("error", stage="harness")
        sys.exit(70)
