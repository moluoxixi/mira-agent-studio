"""Offline Mira worker. Each SDK turn requires a fresh authorization from the host."""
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

sys.path.insert(0, "/opt/mira")
from engines import ENGINES, PREFIX

ROOT = Path("/dev/shm/mira")
MAX_LINE = 1_048_576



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
    """Validate the SDK request, then adapt the authorised model reply to its event format."""

    def log_message(self, *args):
        pass

    def event(self, kind, **fields):
        payload = json.dumps({"type": kind, **fields}, ensure_ascii=False, separators=(",", ":"))
        self.wfile.write(f"event: {kind}\ndata: {payload}\n\n".encode())
        self.wfile.flush()

    def do_POST(self):
        size = int(self.headers.get("content-length", "0"))
        require(0 < size < 12 * MAX_LINE)
        req = json.loads(self.rfile.read(size))
        require(req.get("stream") is True and self.server.awaiting)
        responses = self.server.protocol == "responses"
        if responses:
            require(self.path == "/v1/responses")
            messages = [m for m in req["input"] if m.get("role") == "user"]
            block = messages[-1]["content"][-1]
            require(block["type"] == "input_text")
        else:
            require(self.path == "/v1/messages" and not req.get("tools"))
            require(req["messages"][-1]["role"] == "user")
            block = req["messages"][-1]["content"][0]
            require(block["type"] == "text")
        require(block["text"] == PREFIX + self.server.turn)
        self.server.awaiting = False
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        key = str(self.server.count)
        message = {"id": "msg_" + key, "type": "message", "role": "assistant", "content": []}
        if responses:
            response = {"id": "resp_" + key, "object": "response", "status": "in_progress", "output": []}
            self.event("response.created", response=response)
            self.event("response.output_item.added", output_index=0, item=message)
        else:
            self.event("message_start", message={
                **message, "model": req["model"], "stop_reason": None, "stop_sequence": None,
                "usage": {"input_tokens": 0, "output_tokens": 0},
            })
            self.event("content_block_start", index=0, content_block={"type": "text", "text": ""})
        write("generate", digest=hashlib.sha256(self.server.turn.encode()).hexdigest())
        result = json.loads(read())
        require(result["type"] == "result" and isinstance(result["text"], str))
        text = result["text"]
        require(0 < len(text) <= 150000)
        if responses:
            self.event("response.output_text.delta", item_id=message["id"], output_index=0, content_index=0, delta=text)
            message.update(status="completed", content=[{"type": "output_text", "text": text, "annotations": []}])
            self.event("response.output_item.done", item=message, output_index=0)
            response.update(status="completed", output=[message])
            self.event("response.completed", response=response)
        else:
            self.event("content_block_delta", index=0, delta={"type": "text_delta", "text": text})
            self.event("content_block_stop", index=0)
            self.event("message_delta", delta={"stop_reason": "end_turn", "stop_sequence": None},
                       usage={"output_tokens": result["tokens"]})
            self.event("message_stop")
        self.server.complete.set()


class Broker(HTTPServer):
    awaiting = False
    count = 0

    def handle_error(self, *_):
        write("error", stage="bridge")
        os._exit(70)


def decision(answer):
    value = answer.strip()
    if value.startswith(("\x60\x60\x60json", "\x60\x60\x60")):
        value = value.strip("\x60").removeprefix("json").strip()
    try:
        command = json.loads(value)
    except ValueError:
        return None
    if isinstance(command, dict) and command.get("action") == "call":
        return command
    return None


def execute():
    signal.alarm(145)
    limits = check_environment()
    engine = sys.argv[1] if len(sys.argv) == 2 else "dsh"
    require(engine in ENGINES)
    adapter = ENGINES[engine]
    with Broker(("127.0.0.1", 0), Bridge) as broker:
        broker.protocol = adapter.protocol
        require(broker.protocol in ("responses", "messages"))
        threading.Thread(target=broker.serve_forever, daemon=True).start()
        client = adapter(f"http://127.0.0.1:{broker.server_port}")
        try:
            write("ready", engine=engine, version=client.version, maxRounds=9,
                  protocols=[1], capabilities=["model", "proposal", "usage"], **limits)
            # The harness owns the loop. An action is just a proposal. Only the
            # server can execute it and send the next bounded, approved context.
            for n in range(1, 10):
                frame = json.loads(read())
                require(frame["type"] == "turn" and frame["n"] == n and frame.get("protocol", 1) == 1)
                broker.count = n
                broker.turn = frame["payload"]
                require(set(json.loads(broker.turn)) == {"system", "text", "history"})
                # The SDK can observe the terminal event before the writer
                # returns from flush(). Never reuse a previous turn's signal.
                broker.complete = threading.Event()
                broker.awaiting = True
                answer = client.turn(broker.turn)
                require(not broker.awaiting and broker.complete.wait(timeout=2))
                op = decision(answer) if frame["plan"] else None
                if not op:
                    write("done", text=answer, n=n)
                    return
                write("request", action=op, text=answer, n=n)
            raise ValueError("step limit")
        finally:
            client.close()


if __name__ == "__main__":
    try:
        execute()
    except Exception:
        write("error", stage="harness")
        sys.exit(70)
