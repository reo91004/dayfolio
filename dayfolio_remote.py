#!/usr/bin/env python3
"""Dayfolio MCP inbox for a user's own remote Linux account. Python 3.8+, stdio only."""
import datetime
import json
import sys
import os
import uuid
from pathlib import Path
import fcntl

HERE = Path.home()/".local"/"share"/"dayfolio"
STR = {"type": "string"}
TOOL = {
    "name": "suggest_entry",
    "description": "Queue a concise research log draft for explicit review in Dayfolio. Include only completed work, omit secrets and private transcripts. Supply the user's local date in YYYY-MM-DD format.",
    "inputSchema": {
        "type": "object",
        "properties": {"text": STR, "date": STR, "source": STR,
                       "project": STR, "learn": STR,
                       "next": {"type": "array", "items": STR}},
        "required": ["text"], "additionalProperties": False
    }
}


def suggest(a):
    now = datetime.datetime.now(datetime.timezone.utc)
    d = a.get("date") or now.astimezone().date().isoformat()
    if datetime.date.fromisoformat(d).isoformat() != d or not a["text"].strip():
        raise ValueError("Supply a date and a brief summary.")
    if any(not isinstance(a.get(k, ""), str) for k in ("text", "learn", "source", "project")):
        raise TypeError("Invalid fields")
    if not isinstance(a.get("next", []), list) or any(not isinstance(t, str) for t in a.get("next", [])):
        raise TypeError("Invalid tasks")
    draft = {k: a[k] for k in TOOL["inputSchema"]["properties"] if k in a}
    draft.update(id=uuid.uuid4().hex, date=d, created=now.isoformat())
    payload = (json.dumps(draft, ensure_ascii=False) + "\n").encode("utf-8")
    if len(payload) > 131072:
        raise ValueError("Draft is too long.")
    HERE.mkdir(parents=True, exist_ok=True, mode=0o700)
    file = HERE / (d + ".jsonl")
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "ab") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.write(payload)
        f.flush()
        os.fsync(f.fileno())
    return "Queued on server for " + d + ". Use Dayfolio to pull and approve."


def dispatch(r):
    method = r.get("method")
    params = r.get("params", {})
    if method == "initialize":
        ver = params.get("protocolVersion")
        if ver not in ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"):
            ver = "2025-11-25"
        return {"protocolVersion": ver, "capabilities": {"tools": {}},
                "serverInfo": {"name": "dayfolio-remote", "version": "1.0.0"}}
    if method == "tools/list":
        return {"tools": [TOOL]}
    if method == "ping":
        return {}
    if method == "tools/call":
        try:
            if params.get("name") != "suggest_entry":
                raise ValueError("Unknown tool")
            result = suggest(params.get("arguments", {}))
            failed = False
        except Exception as err:
            result, failed = str(err), True
        return {"content": [{"type": "text", "text": result}], "isError": failed}
    raise LookupError()


if __name__ == "__main__":
    os.umask(0o077)
    for line in sys.stdin.buffer:
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            request = json.loads(line)
            if "id" not in request:
                continue
            reply["id"] = request["id"]
            reply["result"] = dispatch(request)
        except LookupError:
            reply["error"] = {"code": -32601, "message": "Method not found"}
        except Exception:
            reply["error"] = {"code": -32600, "message": "Invalid request"}
        print(json.dumps(reply), flush=True)
