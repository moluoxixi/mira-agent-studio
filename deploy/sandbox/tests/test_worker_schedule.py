"""Pause the real loopback response writer after the SDK sees each final event."""
import json
import sys
import threading
import time

sys.path.insert(0, "/opt/mira")
import worker
from example_engine import Example

received = [threading.Event(), threading.Event()]
sent = [threading.Event(), threading.Event()]


class SlowWriter(worker.Bridge):
    def event(self, kind, **fields):
        turn = self.server.count - 1
        super().event(kind, **fields)
        if kind == "message_stop":
            assert received[turn].wait(2)
            # Simulate the writer being descheduled before it reports completion.
            time.sleep(0.05)
            sent[turn].set()


class FastReader(Example):
    def turn(self, payload):
        answer = super().turn(payload)
        received[int(json.loads(payload)["text"]) - 1].set()
        return answer


def frames():
    for n, answer in enumerate(['{"action":"call","name":"核对"}', "已完成"], 1):
        payload = json.dumps(dict(system="测试", text=str(n), history=[]))
        yield json.dumps(dict(type="turn", n=n, protocol=1, plan=True, payload=payload))
        yield json.dumps(dict(type="result", text=answer, tokens=1))


def record(kind, **fields):
    if kind in ("request", "done"):
        assert sent[fields["n"] - 1].is_set()
    print(kind, flush=True)


worker.read = frames().__next__
worker.write = record
worker.Bridge = SlowWriter
worker.ENGINES["example"] = FastReader
worker.execute()
