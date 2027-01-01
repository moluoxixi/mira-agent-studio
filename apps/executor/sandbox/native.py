"""One bounded turn of the offline native-resume verifier. No caller-provided paths or engine options."""
import base64
import hashlib
import io
import json
import os
import re
import signal
import subprocess
import sys
import threading
from importlib.metadata import version
from pathlib import Path

sys.path.insert(0, "/opt/mira")
from deepseek_harness import DeepSeekHarness
from engines import Codex, PREFIX
from worker import Broker, Bridge, check_environment, read, require, write

MOUNT = Path("/mnt/mira")
WORK = MOUNT / "workspace"
HOME = Path("/data/mira")
VERSIONS = {"codex": "0.177.3", "dsh": "0.2.3a3"}
FORMAT = "mira-native-v1"
LIMIT = 640 * 1024


def sha(data):
    return hashlib.sha256(data if isinstance(data, bytes) else data.encode("utf-8")).hexdigest()


def only_log(engine, thread, path):
    require(isinstance(thread, str) and re.fullmatch(r"[-A-Za-z0-9_]{1,96}", thread))
    if engine == "codex":
        required = r"sessions/\d{4}/\d\d/\d\d/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-" + re.escape(thread) + r"\.jsonl"
    else:
        required = r"sessions/--mnt-mira-workspace--/" + re.escape(thread) + r"/session\.v4\.jsonl"
    require(isinstance(path, str) and re.fullmatch(required, path))
    return HOME / engine / path


def restore(engine, packet):
    require(isinstance(packet, dict) and set(packet) == {
        "engine", "version", "format", "threadId", "offset", "history", "path", "body", "sha256"
    })
    require(packet["engine"] == engine and packet["version"] == VERSIONS[engine] and packet["format"] == FORMAT)
    history = packet["history"]
    require(isinstance(history, list) and 0 < len(history) == packet["offset"] < 100)
    require(all(isinstance(turn, list) and len(turn) == 2 and
                all(re.fullmatch(r"[a-f0-9]{64}", value) for value in turn) for turn in history))
    path = only_log(engine, packet["threadId"], packet["path"])
    data = base64.b64decode(packet["body"], validate=True)
    require(0 < len(data) <= LIMIT and sha(data) == packet["sha256"] and data.endswith(b"\n"))
    entries = [json.loads(line) for line in data.splitlines()]
    require(entries and all(isinstance(entry, dict) for entry in entries))
    if engine == "codex":
        require(entries[0]["type"] == "session_meta" and entries[0]["payload"]["id"] == packet["threadId"])
    else:
        header, *events = entries
        require(header["type"] == "session" and header["version"] == 4 and header["id"] == packet["threadId"])
        require(header["cwd"] == str(WORK) and header.get("delegationDepth") == 0 and not header["isSeeded"])
        require(all(event["seq"] == n for n, event in enumerate(events)))
        require(sum(event["type"] == "turn/end" for event in events) == packet["offset"])
    path.parent.mkdir(parents=True, mode=0o700)
    with path.open("xb") as target:
        target.write(data)
        target.flush()
        os.fsync(target.fileno())
    return packet["threadId"], history


def snapshot(engine, thread, history):
    home = HOME / engine
    logs = list((home / "sessions").rglob("*.jsonl"))
    require(len(logs) == 1)
    name = str(logs[0].relative_to(home))
    path = only_log(engine, thread, name)
    require(path.resolve() == path and path.is_file() and path.stat().st_nlink == 1)
    require(0 < path.stat().st_size <= LIMIT)
    data = path.read_bytes()
    require(data.endswith(b"\n") and data == path.read_bytes())
    for line in data.splitlines():
        require(isinstance(json.loads(line), dict))
    return dict(engine=engine, version=VERSIONS[engine], format=FORMAT, threadId=thread,
                offset=len(history), history=history, path=name, sha256=sha(data),
                body=base64.b64encode(data).decode("ascii"))


class ResumingCodex(Codex):
    def __init__(self, url, thread):
        home = HOME / "codex"
        binary = "/usr/local/bin/codex"
        self.version = subprocess.check_output(
            [binary, "--version"], timeout=5, text=True, stderr=subprocess.DEVNULL
        ).strip().split()[-1]
        require(self.version == VERSIONS["codex"])
        (home / "config.toml").write_text(f"""
model = "mira"
model_provider = "mira"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false
[model_providers.mira]
name = "Mira"
base_url = "{url}/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
""")
        self.proc = subprocess.Popen(
            [binary, "app-server", "--listen", "stdio://"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=WORK, env={**os.environ, "CODEX_HOME": str(home), "RAYON_NUM_THREADS": "1",
                           "TOKIO_WORKER_THREADS": "2", "RUST_LOG": "off"},
        )
        self.serial = 0
        self.request("initialize", {"clientInfo": {"name": "mira", "title": "Mira", "version": "0.4.0"}})
        self.send({"method": "initialized", "params": {}})
        if thread:
            result = self.request("thread/resume", {"threadId": thread})
        else:
            result = self.request("thread/start", {
                "ephemeral": False, "cwd": str(WORK), "sandbox": "read-only", "approvalPolicy": "never"
            })
        self.thread = result["thread"]["id"]
        require(self.thread and (thread is None or thread == self.thread))
        require(not result["thread"].get("ephemeral") and result["thread"]["cwd"] == str(WORK))


class ResumingDsh:
    protocol = "messages"

    def __init__(self, url, thread):
        self.version = version("deepseek-harness-sdk")
        require(self.version == version("deepseek-harness-runtime-bin") == VERSIONS["dsh"])
        # Ordinary one-shot workers have no durable home. Require local JSONL
        # checkpoints for this profile without enabling shell or remote logging.
        patch = MOUNT / "harness" / "persist.yml"
        patch.write_text("- {id: session-checkpoint-policy, disabled: false}\n")
        self.client = DeepSeekHarness(
            profile="sdk-minimal", model="deepseek-v4-flash", max_tokens=4096,
            dsh_home=str(HOME / "dsh"), cwd=str(WORK), runtime_cwd=str(WORK),
            patches=("/opt/mira/cordis.patch.yml", str(patch)),
            api_key="offline-no-credential", base_url=url, initialize_timeout_seconds=15,
            request_timeout_seconds=75,
            env={"DSH_SYSTEM_PROMPT": "Mira mediated execution.", "DSH_CONTEXT_WINDOW": "1000000"},
        )
        self.session = self.client.resume_session(thread) if thread else self.client.start_session()
        self.thread = self.session.id
        require(self.thread and (thread is None or thread == self.thread))

    def turn(self, payload):
        result = self.session.run(PREFIX + payload)
        require(result.finish_reason == "completed")
        return result.final_response

    def close(self):
        self.client.close()


class Observed(Bridge):
    """Inspect the SDK's complete model input before the broker accepts an answer."""

    def do_POST(self):
        length = int(self.headers["content-length"])
        require(self.server.awaiting and 0 < length <= 12 * 1048576)
        raw = self.rfile.read(length)
        packet = json.loads(raw)
        events = packet["input"] if self.server.protocol == "responses" else packet["messages"]
        user, assistant = [], []
        for event in events:
            role = event.get("role")
            if role not in ("user", "assistant"):
                continue
            content = event["content"]
            blocks = [content] if isinstance(content, str) else [b.get("text", "") for b in content]
            for block in blocks:
                if role == "user" and block.startswith(PREFIX):
                    user.append(sha(block[len(PREFIX):]))
                if role == "assistant" and block:
                    assistant.append(sha(block))
        require(user == [entry[0] for entry in self.server.history] + [sha(self.server.turn)])
        require(assistant == [entry[1] for entry in self.server.history])
        write("observed", user=user, assistant=assistant)
        self.rfile = io.BytesIO(raw)
        super().do_POST()


def execute():
    signal.alarm(100)
    limits = check_environment()
    require(MOUNT.is_dir() and not MOUNT.is_symlink() and not list(MOUNT.iterdir()))
    require(os.statvfs(MOUNT).f_flag & os.ST_NOEXEC)
    for name in ("workspace", "artifacts", "harness"):
        (MOUNT / name).mkdir(mode=0o700)
    os.chdir(WORK)
    boot = json.loads(read())
    require(set(boot) in ({"engine"}, {"engine", "previous"}))
    engine = boot["engine"]
    require(engine in VERSIONS)
    home = HOME / engine
    require(home.is_dir() and not home.is_symlink() and os.statvfs(home).f_flag & os.ST_NOEXEC)
    # The pinned DSH SDK extracts its native JSONL lock provider to a fresh, private
    # cache. Only that cache may load code; it is never a checkpoint input or output.
    if engine == "dsh":
        cache = home / ".cache"
        require(list(home.iterdir()) == [cache] and cache.is_dir() and not cache.is_symlink())
        require(not list(cache.iterdir()) and not (os.statvfs(cache).f_flag & os.ST_NOEXEC))
    else:
        require(not list(home.iterdir()))
    os.environ["HOME"] = str(home)
    thread, history = restore(engine, boot["previous"]) if "previous" in boot else (None, [])
    adapter = ResumingCodex if engine == "codex" else ResumingDsh
    with Broker(("127.0.0.1", 0), Observed) as broker:
        broker.protocol = adapter.protocol
        broker.history = history
        threading.Thread(target=broker.serve_forever, daemon=True).start()
        client = adapter(f"http://127.0.0.1:{broker.server_port}", thread)
        try:
            write("ready", native=True, engine=engine, version=client.version, threadId=client.thread,
                  resumed=thread is not None, protocols=[1], **limits)
            turn = json.loads(read())
            require(turn["type"] == "turn" and turn["protocol"] == turn["n"] == 1 and turn["plan"] is False)
            broker.turn = turn["payload"]
            packet = json.loads(broker.turn)
            require(set(packet) == {"system", "history", "text"} and packet["history"] == [])
            broker.count = len(history) + 1
            broker.complete = threading.Event()
            broker.awaiting = True
            answer = client.turn(broker.turn)
            require(not broker.awaiting and broker.complete.wait(timeout=2))
            history.append([sha(broker.turn), sha(answer)])
        finally:
            client.close()
        state = snapshot(engine, client.thread, history)
        write("done", n=1, text=answer, checkpoint=state)


if __name__ == "__main__":
    try:
        execute()
    except Exception as error:
        line = error.__traceback__
        while line.tb_next and line.tb_next.tb_frame.f_code.co_filename == "<string>":
            line = line.tb_next
        write("error", stage="native-" + str(line.tb_lineno))
        sys.exit(70)
