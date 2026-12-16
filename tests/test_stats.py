"""Tests for game statistics: stats.send, funnels, tables, monthly archive and purge (docs/API.md, stats.send).

Run from the repository root:
    python3 -m unittest discover -s tests -v
"""

import asyncio
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT))
os.environ.setdefault("CONFIG", "example")

import stats  # noqa: E402
from stats import StatsConfig, StatsService, load_stats_config, month_bounds  # noqa: E402

try:
    import matplotlib  # noqa: F401
    HAS_MATPLOTLIB = True
except ImportError:
    HAS_MATPLOTLIB = False

try:
    import aiogram  # noqa: F401
    HAS_AIOGRAM = True
except ImportError:
    HAS_AIOGRAM = False


def ts(year, month, day, hour=12):
    return int(datetime(year, month, day, hour, tzinfo=timezone.utc).timestamp())


class Clock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


SID = "0123456789abcdef0123456789abcdef"


def run_end(distance, boosters=0, bombs=0, stage="Forest", **extra):
    nums = {"distance": distance, "score": distance * 2, "boosters": boosters, "bombs": bombs, **extra}
    return {"e": "run.end", "m": "simple", "st": stage, "n": nums, "s": {"end": "stop"}}


class StatsCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.clock = Clock(ts(2026, 11, 10))
        self.stats = StatsService(os.path.join(self.dir.name, "analytic.db"),
                                  StatsConfig(load_stats_config()), clock=self.clock)
        self.seq = 0

    def tearDown(self):
        self.dir.cleanup()

    def send(self, user_id, events, sid=SID, seq=None, **extra):
        if seq is None:
            self.seq += 1
            seq = self.seq
        return self.stats.ingest(user_id, {"sid": sid, "seq": seq, "events": events,
                                           "client": {"ver": "0.2.12", "platform": "WebGLPlayer"}, **extra})


class IngestTest(StatsCase):
    def test_accepts_and_dedupes_batch(self):
        result = self.send(1, [{"e": "session.start"}, run_end(120)], seq=1)
        self.assertEqual(result, {"accepted": 2, "skipped": 0, "duplicate": False})
        again = self.send(1, [{"e": "session.start"}, run_end(120)], seq=1)
        self.assertTrue(again["duplicate"])
        self.assertEqual(self.stats.totals("rubber", None)[0], ("Бросков", 1))
        self.assertEqual(self.stats.overview("rubber")["sessions"], 1)

    def test_cheat_signal(self):
        self.send(1, [{"e": "run.cheat", "m": "simple", "s": {"reason": "motion"}}], seq=1)
        self.assertIn(("Сигналы античита", 1), self.stats.totals("rubber", None))

    def test_skips_bad_events(self):
        result = self.send(1, [
            {"e": "Bad Name"},
            {"e": "run.end", "n": {"distance": "far"}},
            {"e": "run.end", "n": {"distance": float("inf")}},
            {"e": "run.end", "n": {"ok": True}},
            {"e": "run.end", "s": {"k": 5}},
            {"e": "run.end", "n": {f"k{i}": 1 for i in range(stats.MAX_NUMS + 1)}},
            {"e": "run.end", "st": "x" * 100, "n": {"distance": 5}},
        ])
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(result["skipped"], 6)
        record = self.stats.records("rubber", None, events=["run.end"])[0]
        self.assertEqual(len(record.stage), stats.MAX_TEXT)

    def test_rejects_bad_batch(self):
        for params in (
                {"sid": "short", "seq": 1, "events": [{"e": "a"}]},
                {"sid": SID, "seq": -1, "events": [{"e": "a"}]},
                {"sid": SID, "seq": 1, "events": []},
                {"sid": SID, "seq": 1, "events": [{"e": "a"}] * 51},
                {"sid": SID, "seq": 1, "events": [{"e": "a"}], "game": "Bad Game"},
        ):
            with self.assertRaises(ValueError):
                self.stats.ingest(1, params)

    def test_daily_limit(self):
        self.stats.config.max_events_per_day = 3
        self.assertEqual(self.send(1, [{"e": "a"}, {"e": "b"}])["accepted"], 2)
        result = self.send(1, [{"e": "c"}, {"e": "d"}])
        self.assertEqual((result["accepted"], result["skipped"]), (1, 1))
        self.clock.now += stats.DAY_SECONDS
        self.assertEqual(self.send(1, [{"e": "e"}])["accepted"], 1)

    def test_disabled(self):
        self.stats.config.enabled = False
        self.assertTrue(self.send(1, [{"e": "a"}])["disabled"])

    def test_player_row_merges_numbers(self):
        self.send(1, [run_end(100, boosters=1), run_end(300, boosters=2)])
        self.send(1, [run_end(50, boosters=0)])
        record = self.stats.records("rubber", None, events=["run.end"])[0]
        self.assertEqual(record.count, 3)
        self.assertEqual(record.nums["distance"], {"n": 3, "s": 450, "lo": 50, "hi": 300})
        self.assertEqual(record.nums["boosters"]["s"], 3)


class ReportTest(StatsCase):
    def fill(self):
        # Player 1: training done, long throws. Player 2: one training lesson, short throw. Player 3: only started.
        self.send(1, [{"e": "session.start"}, {"e": "training.open"},
                      {"e": "training.try", "m": "training", "st": "Throw"},
                      {"e": "training.try", "m": "training", "st": "Throw"},
                      {"e": "training.win", "m": "training", "st": "Throw", "n": {"time": 4.5}},
                      {"e": "training.win", "m": "training", "st": "Wind", "n": {"time": 9}},
                      {"e": "training.leave", "m": "training", "st": "Throw", "n": {"sec": 120}},
                      run_end(150, boosters=2, bombs=1, b_gas=1, b_up=1), run_end(1200, boosters=1, bombs=3, b_up=1),
                      {"e": "session.time", "st": "simple", "n": {"sec": 100, "frames": 5000}}])
        self.send(2, [{"e": "session.start"}, {"e": "training.open"},
                      {"e": "training.try", "m": "training", "st": "Throw"},
                      {"e": "training.win", "m": "training", "st": "Throw", "n": {"time": 6.5}},
                      run_end(40, stage="Field"), {"e": "run.out", "m": "simple"},
                      {"e": "session.time", "st": "training", "n": {"sec": 50, "frames": 1500}}], sid="1" * 32)
        self.send(3, [{"e": "session.start"}], sid="2" * 32)

    def test_funnels(self):
        self.fill()
        steps = dict(self.stats.funnel("rubber", "training"))
        self.assertEqual(steps["Запустил игру"], 3)
        self.assertEqual(steps["Открыл тренировку"], 2)
        self.assertEqual(steps["Бросок: прошёл"], 2)
        self.assertEqual(steps["Ветер: прошёл"], 1)
        self.assertEqual(steps["Молния: прошёл"], 0)
        simple = dict(self.stats.funnel("rubber", "simple"))
        self.assertEqual(simple["Первый бросок"], 2)
        distance = dict(self.stats.funnel("rubber", "distance"))
        self.assertEqual(distance["≥ 100"], 1)
        self.assertEqual(distance["≥ 1000"], 1)
        self.assertEqual(distance["≥ 3000"], 0)
        self.assertEqual(simple["Бросков ≥ 3"], 0)
        self.assertEqual(dict(self.stats.totals("rubber"))["Игроков с 0 бросков"], 1)
        # The window reads raw events and gives the same answer.
        self.assertEqual(dict(self.stats.funnel("rubber", "simple", days=7)), simple)

    def test_training_table(self):
        self.fill()
        title, columns, rows = self.stats.table("rubber", "training")
        rows = dict(rows)
        throw = dict(zip(columns, rows["Throw"]))
        self.assertEqual(throw["Игроков"], 2)
        self.assertEqual(throw["Попыток"], 3)
        self.assertEqual(throw["Попыток/игрок"], 1.5)
        self.assertEqual(throw["Прошли"], 2)
        self.assertEqual(throw["Рекорд, с"], 4.5)
        self.assertEqual(throw["Ср. время, с"], 5.5)
        self.assertAlmostEqual(throw["В уроке, мин"], 2, places=2)
        self.assertEqual(dict(zip(columns, rows["Lightning"]))["Игроков"], 0)

    def test_locations_table_and_totals(self):
        self.fill()
        _title, columns, rows = self.stats.table("rubber", "locations")
        self.assertEqual([stage for stage, _ in rows], ["Forest", "Field"])
        totals = dict(self.stats.totals("rubber"))
        self.assertEqual(totals["Бросков"], 3)
        self.assertEqual(totals["Бустеров собрано"], 3)
        self.assertEqual(totals["Бомб взорвано"], 4)
        self.assertEqual(totals["Рекорд дальности"], 1200)

    def test_overview_histogram_breakdown_tags(self):
        self.fill()
        overview = self.stats.overview("rubber")
        self.assertEqual(overview["players"], 3)
        self.assertEqual(overview["seconds"], 150)
        self.assertAlmostEqual(overview["fps"], 6500 / 150)
        self.assertEqual(overview["time_by_area"], {"simple": 100, "training": 50})
        window = self.stats.overview("rubber", 7)
        self.assertEqual(window["players"], 3)
        self.assertEqual(window["sessions"], 3)

        _title, bins, best_only = self.stats.histogram("rubber")
        self.assertTrue(best_only)
        bins = dict(bins)
        self.assertEqual(bins["1000–2000"], 1)
        self.assertEqual(bins["25–50"], 1)
        _title, bins, _ = self.stats.histogram("rubber", 7)
        self.assertEqual(sum(count for _label, count in bins), 3)

        _title, items = self.stats.breakdown("rubber")
        self.assertEqual(dict(items), {"up": 2, "gas": 1})
        self.assertEqual(self.stats.tags("rubber", "run.end")["end"], [("stop", 3)])
        self.assertEqual(self.stats.daily("rubber", 3)[-1][1:], (3, 3, 3))


class ArchiveTest(StatsCase):
    def test_archive_and_purge(self):
        self.clock.now = ts(2026, 10, 5)
        self.send(1, [{"e": "session.start"}, run_end(500, bombs=2)])
        self.send(2, [{"e": "session.start"}, run_end(80)], sid="1" * 32)
        self.clock.now = ts(2026, 11, 2)
        self.send(1, [run_end(900)])

        report = self.stats.maintain()
        self.assertEqual(report["archived"], [("rubber", "2026-10")])
        self.assertEqual(report["deleted"], 0)  # still within raw_days
        month = self.stats.months("rubber")[0]
        self.assertEqual((month["month"], month["players"], month["new_players"], month["events"]),
                         ("2026-10", 2, 2, 4))
        steps = dict(month["summary"]["funnels"]["distance"]["steps"])
        self.assertEqual(steps["Первый бросок"], 2)
        self.assertEqual(steps["≥ 300"], 1)
        rows = {(row[0], row[2]): row for row in self.stats.month_rows("rubber", "2026-10")}
        self.assertEqual(rows[("run.end", "Forest")][3:5], (2, 2))
        self.assertEqual(rows[("run.end", "Forest")][5]["bombs"]["s"], 2)
        self.assertEqual(rows[("run.end", "Forest")][6]["end"], {"stop": 2})

        # Archiving again changes nothing.
        self.assertEqual(self.stats.maintain()["archived"], [])

        self.clock.now = ts(2026, 12, 20)
        report = self.stats.maintain()
        self.assertEqual(report["archived"], [("rubber", "2026-11")])
        # October and November 2 are older than raw_days (45) on December 20 and both months are archived.
        self.assertEqual(report["deleted"], 5)
        self.assertEqual(self.stats.raw_range()[0], 0)
        # The all-time player rows and the archive survive the purge.
        self.assertEqual(dict(self.stats.funnel("rubber", "distance"))["≥ 300"], 1)
        self.assertEqual(self.stats.months("rubber")[1]["month"], "2026-10")

    def test_unclosed_month_is_not_archived(self):
        with self.assertRaises(ValueError):
            self.stats.archive_month("rubber", "2026-11")
        self.assertEqual(month_bounds("2026-12"), (ts(2026, 12, 1, 0), ts(2027, 1, 1, 0)))


@unittest.skipUnless(HAS_MATPLOTLIB, "matplotlib is not installed")
class ReportRenderTest(StatsCase):
    def test_texts_and_dashboard(self):
        import stats_report
        ReportTest.fill(self)
        self.clock.now = ts(2026, 12, 3)
        self.stats.maintain()
        for view in stats_report.VIEWS:
            text = stats_report.text(self.stats, view, "rubber", 30)
            self.assertTrue(text and len(text) < 4096, view)
        self.assertIn("2026-11", stats_report.text(self.stats, "archive", "rubber", None))
        csv_bytes = stats_report.month_csv(self.stats, "rubber", "2026-11")
        self.assertIn(b"run.end", csv_bytes)
        image = stats_report.dashboard(self.stats, "rubber", 30)
        self.assertTrue(image.startswith(b"\x89PNG"))
        empty = StatsService(os.path.join(self.dir.name, "empty.db"), StatsConfig(load_stats_config()),
                             clock=self.clock)
        self.assertTrue(stats_report.dashboard(empty, "rubber", 30).startswith(b"\x89PNG"))


@unittest.skipUnless(HAS_AIOGRAM and HAS_MATPLOTLIB, "aiogram or matplotlib is not installed")
class StatsBotTest(StatsCase):
    """/stats buttons with a fake bot_main: views, the month CSV and the dashboard."""

    def setUp(self):
        super().setUp()
        import types
        from routers import admins
        self.admins = admins
        self.sent = []
        test = self

        class User:
            username = "novusis"

        class Game:
            stats = self.stats

            @staticmethod
            def get_user_by_username(_name):
                return User()

        class Bot:
            async def send_photo(self, **kwargs):
                test.sent.append(("photo", kwargs))

            async def send_document(self, **kwargs):
                test.sent.append(("document", kwargs))

        fake = types.ModuleType("bot_main")
        fake.game = Game()
        fake.bot = Bot()
        saved = sys.modules.get("bot_main")
        sys.modules["bot_main"] = fake
        self.addCleanup(lambda: sys.modules.pop("bot_main") if saved is None else
                        sys.modules.__setitem__("bot_main", saved))

    def press(self, data):
        test = self

        class Message:
            class chat:
                id = 5

            async def edit_text(self, text, reply_markup=None):
                test.sent.append(("edit", text, reply_markup))

        class From:
            username = "novusis"

        class Callback:
            pass

        callback = Callback()
        callback.data = data
        callback.from_user = From()
        callback.message = Message()

        async def answer(*_args, **_kwargs):
            return None

        callback.answer = answer
        asyncio.run(self.admins.admin_stats_callback(callback))
        return self.sent[-1]

    def test_buttons(self):
        ReportTest.fill(self)
        self.clock.now = ts(2026, 12, 3)
        self.stats.maintain()
        kind, text, markup = self.press("st|funnels|rubber|0")
        self.assertEqual(kind, "edit")
        self.assertIn("Тренировка", text)
        buttons = [button.callback_data for row in markup.inline_keyboard for button in row]
        self.assertIn("std|rubber|30", buttons)
        _kind, text, markup = self.press("st|archive|rubber|7")
        buttons = [button.callback_data for row in markup.inline_keyboard for button in row]
        self.assertIn("stm|rubber|2026-11", buttons)
        kind, kwargs = self.press("stm|rubber|2026-11")
        self.assertEqual(kind, "document")
        kind, kwargs = self.press("std|rubber|30")
        self.assertEqual(kind, "document")
        self.assertEqual(self.sent[-2][0], "photo")


@unittest.skipUnless(HAS_AIOGRAM, "aiogram is not installed")
class StatsApiTest(StatsCase):
    def test_stats_send_method(self):
        from web import game_api
        from web.game_api import GameApi

        class Game:
            pass

        class Bot:
            token = "123456:TEST"

        game = Game()
        game.stats = self.stats
        api = GameApi(game, Bot())
        saved = game_api.verify_game_launch
        game_api.verify_game_launch = lambda token, _bot_token: {"user_id": 77} if token == "ok" else None
        self.addCleanup(setattr, game_api, "verify_game_launch", saved)
        token = "ok"

        def call(params):
            message = {"v": 1, "id": 3, "m": "stats.send", "a": token, "p": params}
            return asyncio.run(api.handle_message(message))

        ok = call({"sid": SID, "seq": 1, "events": [{"e": "session.start"}]})
        self.assertEqual(ok, {"v": 1, "id": 3, "ok": True,
                              "r": {"accepted": 1, "skipped": 0, "duplicate": False}})
        self.assertEqual(call({"sid": SID, "seq": 1, "events": []})["e"], "bad_params")
        self.assertEqual(self.stats.overview("rubber")["players"], 1)


if __name__ == "__main__":
    unittest.main()
