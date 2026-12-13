"""Game statistics: player funnels, per-stage metrics and a monthly archive (docs/API.md, stats.send).

The client sends batches of named events. Each event has a mode (simple, training…), a stage (a training
lesson, a location…), numbers (distance, boosters, time…) and short string tags (markers: platform,
quality, end reason…). The server does not know the event names: funnels, tables and totals that the bot
shows are described in data/stats_config.json, so a new metric needs no server change.

Storage (SQLite, the analytics database):

- ``stat_events``   raw events, kept ``raw_days`` days (only for months that are already archived);
- ``stat_players``  one row per player and (game, event, mode, stage): count, first and last time,
                    and per number count/sum/min/max. Small and kept for ever: all-time funnels;
- ``stat_users``    first and last activity of a player in a game, sessions, client version;
- ``stat_monthly``  archive: per month and (event, mode, stage) players, events, numbers and tag counts;
- ``stat_months``   archive: one summary per month and game (players, funnels, totals);
- ``stat_batches``  (user, sid, seq) of received batches, so a repeated batch is not counted twice.

Event time is the server receive time, so a closed month never gets new events and its archive is final.
The module uses only the standard library so it can be tested without aiogram.
"""

import json
import math
import os
import re
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone

DAY_SECONDS = 24 * 60 * 60

STATS_CONFIG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "stats_config.json")

SID_RE = re.compile(r"^[0-9a-f]{32}$")
NAME_RE = re.compile(r"^[a-z0-9_.]{1,40}$")
KEY_RE = re.compile(r"^[a-z0-9_]{1,24}$")
GAME_RE = re.compile(r"^[a-z0-9_]{1,24}$")
MAX_SEQ = 1_000_000_000
MAX_TEXT = 40
MAX_NUMS = 32
MAX_TAGS = 8
MAX_NUMBER = 1e9
MAX_TAG_VALUES = 20
DEFAULT_GAME = "rubber"

DEFAULTS = {
    "enabled": True,
    "raw_days": 45,
    "max_events_per_batch": 50,
    "max_events_per_day": 5000,
    "games": {},
}

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS stat_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        game TEXT NOT NULL,
        sid TEXT NOT NULL,
        event TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT '',
        stage TEXT NOT NULL DEFAULT '',
        nums TEXT NOT NULL DEFAULT '{}',
        tags TEXT NOT NULL DEFAULT '{}'
    )""",
    "CREATE INDEX IF NOT EXISTS stat_events_game_ts ON stat_events(game, ts)",
    "CREATE INDEX IF NOT EXISTS stat_events_user_ts ON stat_events(user_id, ts)",
    """CREATE TABLE IF NOT EXISTS stat_players (
        user_id INTEGER NOT NULL,
        game TEXT NOT NULL,
        event TEXT NOT NULL,
        mode TEXT NOT NULL,
        stage TEXT NOT NULL,
        count INTEGER NOT NULL,
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        nums TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (user_id, game, event, mode, stage)
    )""",
    "CREATE INDEX IF NOT EXISTS stat_players_game_event ON stat_players(game, event)",
    """CREATE TABLE IF NOT EXISTS stat_users (
        user_id INTEGER NOT NULL,
        game TEXT NOT NULL,
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        sessions INTEGER NOT NULL DEFAULT 0,
        version TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (user_id, game)
    )""",
    """CREATE TABLE IF NOT EXISTS stat_batches (
        user_id INTEGER NOT NULL,
        sid TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        PRIMARY KEY (user_id, sid, seq)
    )""",
    "CREATE INDEX IF NOT EXISTS stat_batches_ts ON stat_batches(ts)",
    """CREATE TABLE IF NOT EXISTS stat_monthly (
        month TEXT NOT NULL,
        game TEXT NOT NULL,
        event TEXT NOT NULL,
        mode TEXT NOT NULL,
        stage TEXT NOT NULL,
        players INTEGER NOT NULL,
        count INTEGER NOT NULL,
        nums TEXT NOT NULL DEFAULT '{}',
        tags TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (month, game, event, mode, stage)
    )""",
    """CREATE TABLE IF NOT EXISTS stat_months (
        month TEXT NOT NULL,
        game TEXT NOT NULL,
        archived_at INTEGER NOT NULL,
        players INTEGER NOT NULL,
        new_players INTEGER NOT NULL,
        events INTEGER NOT NULL,
        summary TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (month, game)
    )""",
)


# ---------------------------------------------------------------------- time helpers

def month_key(ts):
    return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m")


def month_start(ts):
    moment = datetime.fromtimestamp(int(ts), tz=timezone.utc)
    return int(datetime(moment.year, moment.month, 1, tzinfo=timezone.utc).timestamp())


def month_bounds(key):
    """[start, end) Unix seconds of a "YYYY-MM" month."""
    year, month = (int(part) for part in key.split("-"))
    start = datetime(year, month, 1, tzinfo=timezone.utc)
    end = datetime(year + month // 12, month % 12 + 1, 1, tzinfo=timezone.utc)
    return int(start.timestamp()), int(end.timestamp())


def day_key(ts):
    return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%d")


# ---------------------------------------------------------------------- number aggregates

def num_add(target, key, stat):
    """Merges {"n", "s", "lo", "hi"} into target[key]."""
    current = target.get(key)
    if current is None:
        target[key] = dict(stat)
        return
    current["n"] += stat["n"]
    current["s"] += stat["s"]
    current["lo"] = min(current["lo"], stat["lo"])
    current["hi"] = max(current["hi"], stat["hi"])


def nums_merge(target, nums):
    for key, stat in nums.items():
        num_add(target, key, stat)
    return target


def nums_of_values(values):
    return {key: {"n": 1, "s": value, "lo": value, "hi": value} for key, value in values.items()}


def _round(value):
    if isinstance(value, float):
        value = round(value, 4)
        if value.is_integer():
            return int(value)
    return value


def _clean_nums(nums):
    return {key: {name: _round(value) for name, value in stat.items()} for key, stat in nums.items()}


# ---------------------------------------------------------------------- config

def load_stats_config(path=STATS_CONFIG_PATH):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f).get("stats", {})
    except FileNotFoundError:
        return {}


class StatsConfig:
    def __init__(self, data=None, overrides=None):
        data = dict(data if isinstance(data, dict) else {})
        if isinstance(overrides, dict):
            data.update(overrides)

        def number(key, minimum):
            try:
                return max(minimum, int(data.get(key, DEFAULTS[key])))
            except (TypeError, ValueError):
                return DEFAULTS[key]

        self.enabled = bool(data.get("enabled", DEFAULTS["enabled"]))
        self.raw_days = number("raw_days", 1)
        self.max_events_per_batch = number("max_events_per_batch", 1)
        self.max_events_per_day = number("max_events_per_day", 1)
        games = data.get("games", DEFAULTS["games"])
        self.games = games if isinstance(games, dict) else {}

    def game(self, game):
        section = self.games.get(game)
        return section if isinstance(section, dict) else {}

    def title(self, game):
        return self.game(game).get("title") or game


class Record:
    """One player's events of one (event, mode, stage): a raw event or a stat_players row."""

    __slots__ = ("user_id", "event", "mode", "stage", "count", "nums", "ts")

    def __init__(self, user_id, event, mode, stage, count, nums, ts=0):
        self.user_id = user_id
        self.event = event
        self.mode = mode
        self.stage = stage
        self.count = count
        self.nums = nums
        self.ts = ts


def matches(record, spec):
    """spec: {"event", optional "mode", "stage"}; "*" or a missing key matches any."""
    if spec.get("event") not in (None, "*", record.event):
        return False
    if spec.get("mode") not in (None, "*", record.mode):
        return False
    return spec.get("stage") in (None, "*", record.stage)


def aggregate(records, column):
    """Value of a table or total column over records: players, count, per_player, sum, avg, min, max."""
    selected = [record for record in records if matches(record, column)]
    agg = column.get("agg", "count")
    if agg == "players":
        return len({record.user_id for record in selected})
    if agg == "count":
        return sum(record.count for record in selected)
    if agg == "per_player":
        players = len({record.user_id for record in selected})
        return sum(record.count for record in selected) / players if players else None
    num = column.get("num")
    stats = [record.nums[num] for record in selected if num in record.nums]
    if not stats:
        return None if agg != "sum" else 0
    if agg == "sum":
        return sum(stat["s"] for stat in stats)
    if agg == "avg":
        count = sum(stat["n"] for stat in stats)
        return sum(stat["s"] for stat in stats) / count if count else None
    if agg == "min":
        return min(stat["lo"] for stat in stats)
    if agg == "max":
        return max(stat["hi"] for stat in stats)
    return None


def funnel_players(records, step):
    """Players who reached a funnel step: an event (mode, stage) with at least "count" events and
    numbers at least "min" ({"distance": 300}) in one event."""
    per_user = {}
    for record in records:
        if not matches(record, step):
            continue
        state = per_user.setdefault(record.user_id, {"count": 0, "hi": {}})
        state["count"] += record.count
        for key, stat in record.nums.items():
            state["hi"][key] = max(state["hi"].get(key, stat["hi"]), stat["hi"])
    needed = int(step.get("count", 1) or 1)
    minimum = step.get("min") or {}
    players = set()
    for user_id, state in per_user.items():
        if state["count"] < needed:
            continue
        if all(state["hi"].get(key, -math.inf) >= value for key, value in minimum.items()):
            players.add(user_id)
    return players


# ---------------------------------------------------------------------- service

class StatsService:
    def __init__(self, db_name, config=None, clock=None):
        self.db_name = db_name
        self.config = config if isinstance(config, StatsConfig) else StatsConfig(config)
        self.clock = clock or time.time
        directory = os.path.dirname(db_name)
        if directory:
            os.makedirs(directory, exist_ok=True)
        self.init_tables()

    def now(self):
        return int(self.clock())

    def _connect(self):
        conn = sqlite3.connect(self.db_name, timeout=15, isolation_level=None)
        conn.execute("PRAGMA busy_timeout = 15000")
        return conn

    @contextmanager
    def _transaction(self):
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")
        finally:
            conn.close()

    @contextmanager
    def _read(self):
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    def init_tables(self):
        with self._transaction() as conn:
            for statement in SCHEMA:
                conn.execute(statement)

    # ------------------------------------------------------------------ ingest

    @staticmethod
    def _text(value):
        if value is None:
            return ""
        if type(value) is not str:
            return None
        value = "".join(ch for ch in value if ch.isprintable()).strip()
        return value[:MAX_TEXT]

    @classmethod
    def clean_event(cls, event):
        """Validated (event, mode, stage, numbers, tags) or None for a malformed event."""
        if not isinstance(event, dict):
            return None
        name = event.get("e")
        if type(name) is not str or not NAME_RE.match(name):
            return None
        mode = cls._text(event.get("m"))
        stage = cls._text(event.get("st"))
        if mode is None or stage is None:
            return None
        nums = event.get("n") or {}
        tags = event.get("s") or {}
        if not isinstance(nums, dict) or not isinstance(tags, dict) or len(nums) > MAX_NUMS or len(tags) > MAX_TAGS:
            return None
        clean_nums = {}
        for key, value in nums.items():
            if type(key) is not str or not KEY_RE.match(key):
                return None
            if type(value) not in (int, float) or not math.isfinite(value) or abs(value) > MAX_NUMBER:
                return None
            clean_nums[key] = value
        clean_tags = {}
        for key, value in tags.items():
            if type(key) is not str or not KEY_RE.match(key):
                return None
            text = cls._text(value)
            if text is None:
                return None
            clean_tags[key] = text
        return name, mode, stage, clean_nums, clean_tags

    def ingest(self, user_id, params):
        """stats.send: stores a batch. Returns {"accepted", "skipped", "duplicate"} or raises ValueError
        ("bad_params") for a malformed batch. Malformed events are skipped, the rest is stored."""
        if not self.config.enabled:
            return {"accepted": 0, "skipped": 0, "duplicate": False, "disabled": True}
        sid = params.get("sid")
        seq = params.get("seq")
        events = params.get("events")
        game = params.get("game", DEFAULT_GAME)
        client = params.get("client") or {}
        if type(sid) is not str or not SID_RE.match(sid):
            raise ValueError("bad_params")
        if type(seq) is not int or not 0 <= seq <= MAX_SEQ:
            raise ValueError("bad_params")
        if type(game) is not str or not GAME_RE.match(game):
            raise ValueError("bad_params")
        if not isinstance(events, list) or not 1 <= len(events) <= self.config.max_events_per_batch:
            raise ValueError("bad_params")
        if not isinstance(client, dict):
            raise ValueError("bad_params")
        version = self._text(client.get("ver")) or ""
        platform = self._text(client.get("platform")) or ""

        cleaned = [self.clean_event(event) for event in events]
        valid = [event for event in cleaned if event is not None]
        skipped = len(cleaned) - len(valid)
        now = self.now()

        with self._transaction() as conn:
            inserted = conn.execute(
                "INSERT OR IGNORE INTO stat_batches (user_id, sid, seq, ts) VALUES (?, ?, ?, ?)",
                (user_id, sid, seq, now)).rowcount
            if not inserted:
                return {"accepted": 0, "skipped": 0, "duplicate": True}

            today = now - now % DAY_SECONDS
            used = conn.execute("SELECT COUNT(*) FROM stat_events WHERE user_id = ? AND ts >= ?",
                                (user_id, today)).fetchone()[0]
            room = max(0, self.config.max_events_per_day - used)
            if len(valid) > room:
                skipped += len(valid) - room
                valid = valid[:room]

            sessions = sum(1 for event in valid if event[0] == "session.start")
            conn.execute(
                """INSERT INTO stat_users (user_id, game, first_ts, last_ts, sessions, version, platform)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (user_id, game) DO UPDATE SET
                       last_ts = excluded.last_ts,
                       sessions = sessions + excluded.sessions,
                       version = CASE WHEN excluded.version = '' THEN version ELSE excluded.version END,
                       platform = CASE WHEN excluded.platform = '' THEN platform ELSE excluded.platform END""",
                (user_id, game, now, now, sessions, version, platform))

            players = {}
            for name, mode, stage, nums, tags in valid:
                conn.execute(
                    "INSERT INTO stat_events (ts, user_id, game, sid, event, mode, stage, nums, tags) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (now, user_id, game, sid, name, mode, stage,
                     json.dumps(nums, separators=(",", ":")), json.dumps(tags, ensure_ascii=False, separators=(",", ":"))))
                state = players.setdefault((name, mode, stage), {"count": 0, "nums": {}})
                state["count"] += 1
                nums_merge(state["nums"], nums_of_values(nums))

            for (name, mode, stage), state in players.items():
                row = conn.execute(
                    "SELECT count, nums FROM stat_players WHERE user_id = ? AND game = ? AND event = ? AND mode = ? "
                    "AND stage = ?", (user_id, game, name, mode, stage)).fetchone()
                if row is None:
                    conn.execute(
                        "INSERT INTO stat_players (user_id, game, event, mode, stage, count, first_ts, last_ts, nums) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (user_id, game, name, mode, stage, state["count"], now, now,
                         json.dumps(_clean_nums(state["nums"]), separators=(",", ":"))))
                else:
                    nums = nums_merge(json.loads(row[1]), state["nums"])
                    conn.execute(
                        "UPDATE stat_players SET count = ?, last_ts = ?, nums = ? WHERE user_id = ? AND game = ? "
                        "AND event = ? AND mode = ? AND stage = ?",
                        (row[0] + state["count"], now, json.dumps(_clean_nums(nums), separators=(",", ":")),
                         user_id, game, name, mode, stage))
        return {"accepted": len(valid), "skipped": skipped, "duplicate": False}

    # ------------------------------------------------------------------ reading

    def games(self):
        """Games with data, then configured games without data."""
        with self._read() as conn:
            rows = [row[0] for row in conn.execute("SELECT DISTINCT game FROM stat_users ORDER BY game")]
        for game in self.config.games:
            if game not in rows:
                rows.append(game)
        return rows

    def since(self, days):
        """Start of a window of the last ``days`` days; None for all time."""
        if days is None:
            return None
        return self.now() - int(days) * DAY_SECONDS

    def records(self, game, days=None, events=None, start=None, end=None):
        """Records for reports. All time (days None, no start) reads stat_players; a window reads raw events
        merged per player and (event, mode, stage)."""
        if days is None and start is None:
            query = "SELECT user_id, event, mode, stage, count, nums, last_ts FROM stat_players WHERE game = ?"
            args = [game]
            if events:
                query += f" AND event IN ({','.join('?' * len(events))})"
                args.extend(events)
            with self._read() as conn:
                return [Record(row[0], row[1], row[2], row[3], row[4], json.loads(row[5]), row[6])
                        for row in conn.execute(query, args)]

        start = self.since(days) if start is None else start
        query = "SELECT user_id, event, mode, stage, nums, ts FROM stat_events WHERE game = ? AND ts >= ?"
        args = [game, start]
        if end is not None:
            query += " AND ts < ?"
            args.append(end)
        if events:
            query += f" AND event IN ({','.join('?' * len(events))})"
            args.extend(events)
        merged = {}
        with self._read() as conn:
            for user_id, event, mode, stage, nums, ts in conn.execute(query, args):
                key = (user_id, event, mode, stage)
                record = merged.get(key)
                if record is None:
                    merged[key] = Record(user_id, event, mode, stage, 1, nums_of_values(json.loads(nums)), ts)
                else:
                    record.count += 1
                    record.ts = max(record.ts, ts)
                    nums_merge(record.nums, nums_of_values(json.loads(nums)))
        return list(merged.values())

    def overview(self, game, days=None):
        """Headline numbers: players, new players, sessions, play time, average FPS."""
        start = self.since(days)
        records = self.records(game, days, events=["session.start", "session.time"])
        with self._read() as conn:
            if start is None:
                players, sessions = conn.execute(
                    "SELECT COUNT(*), COALESCE(SUM(sessions), 0) FROM stat_users WHERE game = ?", (game,)).fetchone()
                new_players = players
            else:
                players = conn.execute(
                    "SELECT COUNT(DISTINCT user_id) FROM stat_events WHERE game = ? AND ts >= ?",
                    (game, start)).fetchone()[0]
                new_players = conn.execute(
                    "SELECT COUNT(*) FROM stat_users WHERE game = ? AND first_ts >= ?", (game, start)).fetchone()[0]
                sessions = None
            versions = conn.execute(
                "SELECT version, COUNT(*) FROM stat_users WHERE game = ? AND last_ts >= ? GROUP BY version "
                "ORDER BY COUNT(*) DESC LIMIT 5", (game, start or 0)).fetchall()
        if sessions is None:
            sessions = sum(record.count for record in records if record.event == "session.start")
        time_records = [record for record in records if record.event == "session.time"]
        seconds = sum(record.nums.get("sec", {}).get("s", 0) for record in time_records)
        frames = sum(record.nums.get("frames", {}).get("s", 0) for record in time_records)
        by_area = {}
        for record in time_records:
            by_area[record.stage or "?"] = by_area.get(record.stage or "?", 0) + record.nums.get("sec", {}).get("s", 0)
        timed_players = len({record.user_id for record in time_records})
        return {
            "players": players,
            "new_players": new_players,
            "sessions": sessions,
            "seconds": seconds,
            "seconds_per_player": seconds / timed_players if timed_players else 0,
            "fps": frames / seconds if seconds else None,
            "time_by_area": dict(sorted(by_area.items(), key=lambda item: -item[1])),
            "versions": versions,
        }

    def funnel(self, game, name, days=None, records=None):
        """[(title, players)] for a configured funnel. A funnel is strict by default: a step counts only
        players who also reached the previous steps, so the numbers never grow ("strict": false turns it off)."""
        spec = self.config.game(game).get("funnels", {}).get(name)
        if not spec:
            return []
        steps = spec.get("steps", [])
        if records is None:
            records = self.records(game, days, events=sorted({step["event"] for step in steps}))
        result = []
        reached = None
        for step in steps:
            players = funnel_players(records, step)
            if reached is not None and spec.get("strict", True):
                players &= reached
            reached = players
            result.append((step.get("title") or step["event"], len(players)))
        return result

    def funnels(self, game, days=None):
        """{name: (title, [(step title, players)])} for every configured funnel."""
        result = {}
        for name, spec in self.config.game(game).get("funnels", {}).items():
            result[name] = (spec.get("title") or name, self.funnel(game, name, days))
        return result

    def table(self, game, name, days=None, records=None):
        """(title, column titles, [(stage, [values])]) for a configured stage table."""
        spec = self.config.game(game).get("tables", {}).get(name)
        if not spec:
            return None
        columns = spec.get("columns", [])
        if records is None:
            events = {column["event"] for column in columns} | {spec.get("event")}
            records = self.records(game, days, events=sorted(event for event in events if event))
        stages = list(spec.get("stages") or [])
        if not stages:
            # Stages seen in the data, ordered by the first column (the most played first).
            seen = {}
            for record in records:
                if record.event == spec.get("event"):
                    seen[record.stage] = seen.get(record.stage, 0) + record.count
            stages = sorted(seen, key=lambda stage: -seen[stage])[: int(spec.get("limit", 15))]
        rows = []
        for stage in stages:
            stage_records = [record for record in records if record.stage == stage]
            values = []
            for column in columns:
                value = aggregate(stage_records, column)
                if value is not None and column.get("scale"):
                    value *= float(column["scale"])
                values.append(value)
            rows.append((stage or "—", values))
        return spec.get("title") or name, [column.get("title", "") for column in columns], rows

    def tables(self, game, days=None):
        return {name: self.table(game, name, days) for name in self.config.game(game).get("tables", {})}

    def totals(self, game, days=None, records=None):
        """[(title, value)] for the configured totals."""
        specs = self.config.game(game).get("totals", [])
        if records is None:
            records = self.records(game, days, events=sorted({spec["event"] for spec in specs}))
        return [(spec.get("title", ""), aggregate(records, spec)) for spec in specs]

    def histogram(self, game, days=None):
        """(title, [(label, events)]) of a number of one event, bins from the config. All time uses each
        player's best value; a window counts every event."""
        spec = self.config.game(game).get("histogram")
        if not spec:
            return None
        bins = list(spec.get("bins") or [])
        counts = [0] * len(bins)
        num = spec.get("num")
        if days is None:
            values = [record.nums[num]["hi"] for record in self.records(game, None, events=[spec["event"]])
                      if num in record.nums]
        else:
            values = []
            with self._read() as conn:
                for (nums,) in conn.execute("SELECT nums FROM stat_events WHERE game = ? AND event = ? AND ts >= ?",
                                            (game, spec["event"], self.since(days))):
                    value = json.loads(nums).get(num)
                    if value is not None:
                        values.append(value)
        for value in values:
            index = 0
            for i, edge in enumerate(bins):
                if value >= edge:
                    index = i
            counts[index] += 1
        labels = [f"{bins[i]}–{bins[i + 1]}" if i + 1 < len(bins) else f"{bins[i]}+" for i in range(len(bins))]
        return spec.get("title", num), list(zip(labels, counts)), days is None

    def breakdown(self, game, days=None, records=None):
        """(title, [(key without prefix, sum)]) of numbers with a prefix (booster types)."""
        spec = self.config.game(game).get("breakdown")
        if not spec:
            return None
        if records is None:
            records = self.records(game, days, events=[spec["event"]])
        prefix = spec.get("prefix", "")
        sums = {}
        for record in records:
            if record.event != spec["event"]:
                continue
            for key, stat in record.nums.items():
                if key.startswith(prefix):
                    sums[key[len(prefix):]] = sums.get(key[len(prefix):], 0) + stat["s"]
        return spec.get("title", ""), sorted(sums.items(), key=lambda item: -item[1])

    def tags(self, game, event, days=30, limit=8):
        """{tag: [(value, events)]} of one event in a window: markers such as platform or end reason."""
        counts = {}
        with self._read() as conn:
            for (tags,) in conn.execute("SELECT tags FROM stat_events WHERE game = ? AND event = ? AND ts >= ?",
                                        (game, event, self.since(days))):
                for key, value in json.loads(tags).items():
                    bucket = counts.setdefault(key, {})
                    bucket[value] = bucket.get(value, 0) + 1
        return {key: sorted(values.items(), key=lambda item: -item[1])[:limit] for key, values in counts.items()}

    def events(self, game, days=30):
        """[(event, mode, events, players)] in a window, the most frequent first."""
        with self._read() as conn:
            return conn.execute(
                "SELECT event, mode, COUNT(*), COUNT(DISTINCT user_id) FROM stat_events WHERE game = ? AND ts >= ? "
                "GROUP BY event, mode ORDER BY COUNT(*) DESC", (game, self.since(days))).fetchall()

    def daily(self, game, days=30):
        """[(day, active players, new players, runs)] for the last days, oldest first, days without data
        included."""
        start = (self.now() - (days - 1) * DAY_SECONDS)
        start -= start % DAY_SECONDS
        with self._read() as conn:
            active = dict(conn.execute(
                "SELECT ts - ts % 86400, COUNT(DISTINCT user_id) FROM stat_events WHERE game = ? AND ts >= ? "
                "GROUP BY ts - ts % 86400", (game, start)).fetchall())
            runs = dict(conn.execute(
                "SELECT ts - ts % 86400, COUNT(*) FROM stat_events WHERE game = ? AND ts >= ? AND event = 'run.end' "
                "GROUP BY ts - ts % 86400", (game, start)).fetchall())
            new = dict(conn.execute(
                "SELECT first_ts - first_ts % 86400, COUNT(*) FROM stat_users WHERE game = ? AND first_ts >= ? "
                "GROUP BY first_ts - first_ts % 86400", (game, start)).fetchall())
        return [(day_key(day), active.get(day, 0), new.get(day, 0), runs.get(day, 0))
                for day in range(start, self.now() + 1, DAY_SECONDS)]

    def raw_range(self):
        """(events, oldest ts or None) of the raw table."""
        with self._read() as conn:
            return conn.execute("SELECT COUNT(*), MIN(ts) FROM stat_events").fetchone()

    # ------------------------------------------------------------------ archive

    def months(self, game):
        """Archived months, newest first: [{"month", "players", "new_players", "events", "summary"}]."""
        with self._read() as conn:
            rows = conn.execute(
                "SELECT month, players, new_players, events, summary, archived_at FROM stat_months WHERE game = ? "
                "ORDER BY month DESC", (game,)).fetchall()
        return [{"month": row[0], "players": row[1], "new_players": row[2], "events": row[3],
                 "summary": json.loads(row[4]), "archived_at": row[5]} for row in rows]

    def month_rows(self, game, month):
        """Archived rows of a month: [(event, mode, stage, players, count, nums, tags)]."""
        with self._read() as conn:
            return [(row[0], row[1], row[2], row[3], row[4], json.loads(row[5]), json.loads(row[6]))
                    for row in conn.execute(
                        "SELECT event, mode, stage, players, count, nums, tags FROM stat_monthly WHERE game = ? "
                        "AND month = ? ORDER BY event, mode, stage", (game, month))]

    def archive_month(self, game, month):
        """Builds the summary of a closed month from raw events. Done once: an archived month is final."""
        start, end = month_bounds(month)
        if end > self.now():
            raise ValueError("month is not closed")
        with self._read() as conn:
            if conn.execute("SELECT 1 FROM stat_months WHERE game = ? AND month = ?", (game, month)).fetchone():
                return False

        groups = {}
        events = 0
        users = set()
        with self._read() as conn:
            for user_id, event, mode, stage, nums, tags in conn.execute(
                    "SELECT user_id, event, mode, stage, nums, tags FROM stat_events WHERE game = ? AND ts >= ? "
                    "AND ts < ?", (game, start, end)):
                events += 1
                users.add(user_id)
                group = groups.setdefault((event, mode, stage), {"users": set(), "count": 0, "nums": {}, "tags": {}})
                group["users"].add(user_id)
                group["count"] += 1
                nums_merge(group["nums"], nums_of_values(json.loads(nums)))
                for key, value in json.loads(tags).items():
                    bucket = group["tags"].setdefault(key, {})
                    bucket[value] = bucket.get(value, 0) + 1
            new_players = conn.execute(
                "SELECT COUNT(*) FROM stat_users WHERE game = ? AND first_ts >= ? AND first_ts < ?",
                (game, start, end)).fetchone()[0]

        records = self.records(game, start=start, end=end)
        summary = {
            "funnels": {name: {"title": title, "steps": steps}
                        for name, (title, steps) in
                        ((name, (spec.get("title") or name, self.funnel(game, name, records=records)))
                         for name, spec in self.config.game(game).get("funnels", {}).items())},
            "totals": self.totals(game, records=records),
            "time": sum(record.nums.get("sec", {}).get("s", 0) for record in records if record.event == "session.time"),
            "frames": sum(record.nums.get("frames", {}).get("s", 0) for record in records
                          if record.event == "session.time"),
        }
        with self._transaction() as conn:
            if conn.execute("SELECT 1 FROM stat_months WHERE game = ? AND month = ?", (game, month)).fetchone():
                return False
            for (event, mode, stage), group in groups.items():
                tags = {key: dict(sorted(values.items(), key=lambda item: -item[1])[:MAX_TAG_VALUES])
                        for key, values in group["tags"].items()}
                conn.execute(
                    "INSERT OR REPLACE INTO stat_monthly (month, game, event, mode, stage, players, count, nums, tags) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (month, game, event, mode, stage, len(group["users"]), group["count"],
                     json.dumps(_clean_nums(group["nums"]), separators=(",", ":")),
                     json.dumps(tags, ensure_ascii=False, separators=(",", ":"))))
            conn.execute(
                "INSERT INTO stat_months (month, game, archived_at, players, new_players, events, summary) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (month, game, self.now(), len(users), new_players, events,
                 json.dumps(summary, ensure_ascii=False, separators=(",", ":"))))
        return True

    def archive_closed_months(self):
        """Archives every closed month that has raw events and no archive yet. Returns [(game, month)]."""
        current = month_start(self.now())
        with self._read() as conn:
            rows = conn.execute(
                "SELECT DISTINCT game, strftime('%Y-%m', ts, 'unixepoch') FROM stat_events WHERE ts < ?",
                (current,)).fetchall()
            archived = set(conn.execute("SELECT game, month FROM stat_months").fetchall())
        done = []
        for game, month in sorted(rows):
            if (game, month) not in archived and self.archive_month(game, month):
                done.append((game, month))
        return done

    def purge(self):
        """Deletes raw events older than raw_days, but only of archived months, and old batch ids.
        Returns (events deleted, batches deleted)."""
        cutoff = min(self.now() - self.config.raw_days * DAY_SECONDS, month_start(self.now()))
        deleted = 0
        with self._transaction() as conn:
            for game, month in conn.execute("SELECT game, month FROM stat_months").fetchall():
                start, end = month_bounds(month)
                if start >= cutoff:
                    continue
                deleted += conn.execute("DELETE FROM stat_events WHERE game = ? AND ts >= ? AND ts < ?",
                                        (game, start, min(end, cutoff))).rowcount
            batches = conn.execute("DELETE FROM stat_batches WHERE ts < ?", (cutoff,)).rowcount
        return deleted, batches

    def maintain(self):
        """Archive, then purge: run periodically by the bot. Returns a short report dict."""
        archived = self.archive_closed_months()
        deleted, batches = self.purge()
        return {"archived": archived, "deleted": deleted, "batches": batches}


__all__ = ["StatsService", "StatsConfig", "load_stats_config", "month_key", "month_bounds", "aggregate",
           "funnel_players", "Record"]
