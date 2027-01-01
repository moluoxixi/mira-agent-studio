"""Local SDK adapters. Both use only the per-lease loopback broker."""
import json
import os
import subprocess
from importlib.metadata import version
from pathlib import Path

from deepseek_harness import DeepSeekHarness
from example_engine import Example

ROOT = Path("/dev/shm/mira")
PREFIX = "Mira Web / approved input\n"


class Dsh:
    protocol = "messages"

    def __init__(self, url):
        self.version = version("deepseek-harness-sdk")
        if version("deepseek-harness-runtime-bin") != self.version:
            raise RuntimeError("incompatible harness runtime")
        self.client = DeepSeekHarness(
            profile="sdk-minimal", model="deepseek-v4-flash", max_tokens=4096,
            dsh_home=str(ROOT / "home"), cwd=str(ROOT),
            patches=("/opt/mira/cordis.patch.yml",),
            api_key="offline-no-credential", base_url=url,
            initialize_timeout_seconds=15, request_timeout_seconds=125,
            env={"DSH_SYSTEM_PROMPT": "Mira mediated execution.", "DSH_CONTEXT_WINDOW": "1000000"},
        )

    def turn(self, payload):
        result = self.client.run(PREFIX + payload, session_id="mira")
        if result.finish_reason != "completed" or not any(e.get("type") == "assistant/message" for e in result.events):
            raise RuntimeError("incomplete DSH turn")
        return result.final_response

    def close(self):
        self.client.close()


class Codex:
    """One ephemeral App Server thread per worker. All native tool requests are denied."""
    protocol = "responses"

    def __init__(self, url):
        self.version = subprocess.check_output(
            ["/usr/local/bin/codex", "--version"], timeout=5, text=True, stderr=subprocess.DEVNULL,
        ).strip().split()[-1]
        home = ROOT / "codex"
        home.mkdir(mode=0o700)
        config = '\n'.join([
            'model = "mira"',
            'model_provider = "mira"',
            'approval_policy = "never"',
            'sandbox_mode = "read-only"',
            'web_search = "disabled"',
            'check_for_update_on_startup = false',
            '[model_providers.mira]',
            'name = "Mira"',
            'base_url = "' + url + '/v1"',
            'wire_api = "responses"',
            'supports_websockets = false',
            'requires_openai_auth = false',
            'request_max_retries = 0',
            'stream_max_retries = 0',
            '[analytics]',
            'enabled = false',
        ])
        (home / 'config.toml').write_text(config)
        self.proc = subprocess.Popen(
            ["/usr/local/bin/codex", "app-server", "--listen", "stdio://"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=ROOT, env={**os.environ, "CODEX_HOME": str(home), "RAYON_NUM_THREADS": "1",
                           "TOKIO_WORKER_THREADS": "2", "RUST_LOG": "off"},
        )
        self.serial = 0
        self.request("initialize", {"clientInfo": {"name": "mira", "title": "Mira", "version": "0.4.0"}})
        self.send({"method": "initialized", "params": {}})
        result = self.request("thread/start", {"ephemeral": True, "cwd": str(ROOT),
                                               "sandbox": "read-only", "approvalPolicy": "never"})
        self.thread = result["thread"]["id"]

    def send(self, msg):
        self.proc.stdin.write(json.dumps(msg, ensure_ascii=False).encode() + b"\n")
        self.proc.stdin.flush()

    def receive(self):
        msg = json.loads(self.proc.stdout.readline(4_194_304))
        if "method" in msg and "id" in msg:
            self.send({"id": msg["id"], "error": {"code": -32601, "message": "Use Mira capabilities only"}})
            raise RuntimeError("native tool rejected")
        return msg

    def request(self, method, params):
        self.serial += 1
        self.send({"method": method, "id": self.serial, "params": params})
        while True:
            msg = self.receive()
            if msg.get("id") == self.serial:
                return msg["result"]

    def turn(self, payload):
        result = self.request("turn/start", {"threadId": self.thread, "input": [
            {"type": "text", "text": PREFIX + payload}
        ]})
        parts = []
        while True:
            msg = self.receive()
            event = msg.get("method")
            params = msg.get("params", {})
            if params.get("threadId") != self.thread:
                continue
            if event == "item/completed":
                item = params["item"]
                if item.get("type") == "agentMessage":
                    parts.append(item["text"])
            elif event == "turn/completed":
                turn = params["turn"]
                if turn["status"] != "completed" or turn["id"] != result["turn"]["id"] or len(parts) != 1:
                    raise RuntimeError("incomplete Codex turn")
                return parts[0]

    def close(self):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()

# Each adapter declares its broker protocol and reports the installed version.
ENGINES = {"dsh": Dsh, "codex": Codex, "example": Example}
