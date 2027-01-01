"""A dependency-free reference adapter. Only the worker-provided broker is used."""
import json
from http.client import HTTPConnection


class Example:
    protocol = "messages"
    version = "1.0.0"

    def __init__(self, url):
        host, port = url.rsplit(":", 1)
        if host != "http://127.0.0.1" or not port.isdecimal():
            raise ValueError("offline broker required")
        self.port = int(port)

    def turn(self, payload):
        from engines import PREFIX
        body = {"stream": True, "model": "example",
                "messages": [{"role": "user", "content": [{"type": "text", "text": PREFIX + payload}]}]}
        connection = HTTPConnection("127.0.0.1", self.port, timeout=125)
        try:
            connection.request("POST", "/v1/messages", json.dumps(body).encode(),
                               {"Content-Type": "application/json"})
            response = connection.getresponse()
            if response.status != 200:
                raise ValueError("broker error")
            answer = []
            for line in response:
                if not line.startswith(b"data: "):
                    continue
                event = json.loads(line[6:])
                if event["type"] == "content_block_delta":
                    answer.append(event["delta"]["text"])
                if event["type"] == "message_stop":
                    return "".join(answer)
            raise ValueError("incomplete reply")
        finally:
            connection.close()

    def close(self):
        pass
