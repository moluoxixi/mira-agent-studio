"""Private OpenSandbox controller. Stdio accepts only create/release/ping, no user data."""
import asyncio
import importlib.metadata
import json
import os
import re
import sys
import time
from pathlib import Path

from docker.errors import NotFound
from opensandbox_server.config import load_config
from opensandbox_server.api.schema import CreateSandboxRequest
from opensandbox_server.services.docker import DockerSandboxService

IMAGE = sys.argv[1]
if (not re.fullmatch(r"sha256:[a-f0-9]{64}", IMAGE)
        or importlib.metadata.version("opensandbox-server") != "1.3.0"):
    raise RuntimeError("Unsupported execution image or OpenSandbox version")


class WebSandbox(DockerSandboxService):
    def _restore_existing_sandboxes(self):
        # Other OpenSandbox instances can exist on this engine. Never adopt their containers.
        # Each Mira lease also has an independent process deadline and Docker auto-remove.
        pass

    def _prepare_sandbox_runtime(self, container, sandbox_id, platform=None):
        # OpenSandbox normally injects execd using put_archive, which needs a writable root.
        # Our pinned image already contains the runtime and the SDK's bootstrap path.
        if container.labels.get("io.mira.worker") != "mira-0.4.0-execd-1.1.0":
            raise ValueError("Missing preinstalled sandbox runtime")

    def _create_and_start_container(self, sandbox_id, image_uri, bootstrap_command, labels,
                                    environment, host_config_kwargs, exposed_ports, platform,
                                    unconfine_system_paths=False):
        # OpenSandbox v1.3 reserves host ports even with network_mode=none.
        # Remove them before create. Data goes over exec stdio exclusively.
        host = dict(host_config_kwargs)
        if image_uri != IMAGE or host.get("network_mode") != "none" or unconfine_system_paths:
            raise ValueError("Worker profile changed")
        if host.get("binds") or host.get("cap_add") or host.get("privileged"):
            raise ValueError("Unexpected runtime capabilities")
        host.pop("port_bindings", None)
        host.update(memswap_limit=host["mem_limit"], auto_remove=True, read_only=True,
                    tmpfs={"/tmp": "rw,nosuid,nodev,exec,size=64m"})
        return super()._create_and_start_container(
            sandbox_id, image_uri, bootstrap_command, labels, environment, host, None, platform)


def reply(request, **result):
    print(json.dumps({"id": request, **result}), flush=True)


async def main():
    os.umask(0o077)
    config = load_config(Path(__file__).with_name("controller.toml"))
    service = WebSandbox(config)
    active = {}

    def release(nonce):
        identifier = active.get(nonce)
        if not identifier:
            raise ValueError("Unknown lease")
        try:
            service.delete_sandbox(identifier)
        except Exception:
            # Docker auto-remove may race with the final delete. A 404 from
            # the engine is required before considering this a success.
            for _ in range(40):
                try:
                    service.docker_client.containers.get("sandbox-" + identifier)
                except NotFound:
                    service._remove_expiration_tracking(identifier)
                    service._metadata_store.delete(identifier)
                    break
                time.sleep(0.05)
            else:
                raise
        del active[nonce]

    try:
        while line := await asyncio.to_thread(sys.stdin.buffer.readline, 1024):
            packet = json.loads(line)
            rid, nonce = packet["id"], packet["nonce"]
            try:
                if not re.fullmatch(r"[a-zA-Z0-9_-]{16}" if packet["op"] == "ping" else r"[0-9a-f]{24}", nonce):
                    raise ValueError("Invalid lease")
                if packet["op"] == "ping":
                    service.docker_client.images.get(IMAGE)
                    reply(rid, ok=True)
                elif packet["op"] in ("start", "warm") and nonce not in active:
                    extra = 15 if packet["op"] == "warm" else 0
                    service.docker_client.images.get(IMAGE)
                    request = CreateSandboxRequest.model_validate({
                        "image": {"uri": IMAGE}, "timeout": 165 + extra, "entrypoint": ["/bin/sleep", str(155 + extra)],
                        "resourceLimits": {"cpu": "1", "memory": "512Mi"},
                        "metadata": {"mira-lease": nonce},
                    })
                    worker = await service.create_sandbox(request)
                    active[nonce] = worker.id
                    reply(rid, ok=True, ref="sandbox-" + worker.id)
                elif packet["op"] == "release":
                    release(nonce)
                    reply(rid, ok=True)
                else:
                    reply(rid, ok=False)
            except Exception as error:
                print("OpenSandbox operation failed:", type(error).__name__, file=sys.stderr, flush=True)
                reply(rid, ok=False)
    finally:
        for nonce in list(active):
            try:
                release(nonce)
            except Exception:
                pass
        service.docker_client.close()


if __name__ == "__main__":
    asyncio.run(main())
