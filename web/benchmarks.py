"""One immutable pair per completed run. The metadata file publishes the sample file."""
import json
import re
import threading
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path("db/benchmarks")
TEST = "rubber-20261215-210629"
LOCK = threading.Lock()
FIELDS = {"id", "replay", "version", "build", "platform", "renderer", "quality", "width", "height", "scale", "speed", "samples"}
STRIDE = 10


def validate(data):
    if set(data) != FIELDS or data["replay"] != TEST:
        raise ValueError
    if not isinstance(data["id"], str) or not re.fullmatch("[a-f0-9]{32}", data["id"]):
        raise ValueError
    if data["quality"] not in ("Simple", "Height", "Ultra", "Super"):
        raise ValueError
    for key in ("version", "build", "platform"):
        value = data[key]
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._ +()-]{1,64}", value):
            raise ValueError
    renderer = data["renderer"]
    if not isinstance(renderer, str) or not re.fullmatch(r"[^<>\x00-\x1f]{1,128}", renderer):
        raise ValueError
    for key in ("width", "height"):
        if type(data[key]) is not int or not 1 <= data[key] <= 32768:
            raise ValueError
    for key in ("scale", "speed"):
        if type(data[key]) not in (int, float) or not 0 < data[key] <= 10:
            raise ValueError
    values = data["samples"]
    if not isinstance(values, list) or not 1 <= len(values) <= 160 * STRIDE or len(values) % STRIDE:
        raise ValueError
    if any(type(v) is not int or not -1 <= v <= 60000000 for v in values):
        raise ValueError
    previous = 0
    for i in range(0, len(values), STRIDE):
        t, frames, elapsed, p95, peak, cpu, gpu, draws, memory, slow = values[i:i + STRIDE]
        if not (previous < t <= 143050 and frames > 0 and elapsed > 0 and
                0 <= p95 <= peak and memory >= 0 and 0 <= slow <= frames):
            raise ValueError
        previous = t
    if previous != 143050:
        raise ValueError


def save(data):
    validate(data)
    key = data["id"]
    meta = {k: v for k, v in data.items() if k != "samples"}
    samples = data["samples"]
    with LOCK:
        ROOT.mkdir(parents=True, exist_ok=True)
        header = ROOT / f"{key}.meta.json"
        series = ROOT / f"{key}.samples.json"
        if header.exists():
            old = json.loads(header.read_text())
            old.pop("created")
            if old != meta or json.loads(series.read_text()) != samples:
                raise ValueError
            return {"id": key, "duplicate": True}
        meta["created"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        for path, content in ((series, samples), (header, meta)):
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(content, separators=(",", ":")), encoding="utf8")
            tmp.replace(path)
    return {"id": key, "duplicate": False}


def _headers():
    return sorted(ROOT.glob("*.meta.json"), key=lambda p: p.stat().st_mtime_ns, reverse=True)


def listing(page=1):
    with LOCK:
        headers = _headers()
        return [json.loads(p.read_text()) for p in headers[(page-1)*15:page*15]], len(headers)


def _resolve(headers, prefix):
    if not re.fullmatch("[a-f0-9]{12,32}", prefix):
        raise ValueError
    matches = [p for p in headers if p.name.startswith(prefix)]
    if len(matches) != 1:
        raise ValueError
    return matches[0]


def delete(prefix):
    with LOCK:
        header = _resolve(_headers(), prefix)
        header.unlink()
        header.with_name(header.name.replace(".meta.", ".samples.")).unlink(missing_ok=True)


def report(prefixes=()):
    if len(prefixes) > 30:
        raise ValueError
    runs = []
    with LOCK:
        headers = _headers()
        selected = [_resolve(headers, key) for key in dict.fromkeys(prefixes)] if prefixes else headers[:30]
        for header in selected:
            run = json.loads(header.read_text())
            run["samples"] = json.loads(header.with_name(header.name.replace(".meta.", ".samples.")).read_text())
            runs.append(run)
    template = Path(__file__).with_name("benchmarks.html").read_text(encoding="utf8")
    return template.replace("__RUNS__", json.dumps(runs, separators=(",", ":")).replace("<", "\\u003c"))
