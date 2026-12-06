"""Tests for throws, attempts, friends, invites, daily rewards and purchases (docs/API.md 1.1).

Run from the repository root:
    python3 -m unittest discover -s tests -v

ThrowsService and GameController tests use only the standard library. GameApi tests
need aiogram (requirements.txt) and are skipped when it is not installed.
"""

import asyncio
import copy
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT))
# GameConfig loads data/app_config_<CONFIG>.json at import; the example config is in the repository.
os.environ["CONFIG"] = "example"

import throws  # noqa: E402
from throws import ThrowsConfig, ThrowsError, ThrowsService, day_key, week_start  # noqa: E402

# Fixed economy for the business-logic tests, so tuning data/share_config.json does not break them.
# ConfigTest checks the real file separately (REAL_DEFAULTS).
TEST_ECONOMY = {
    "start_balance": 20,
    "regen_cap": 10,
    "regen_interval_seconds": 900,
    "booster_bonus": 1,
    "booster_limit_per_attempt": 3,
    "invite_bonus": 10,
    "share_friends_limit": 20,
    "daily_base": 3,
    "daily_per_friend": 1,
    "daily_max_friends": 5,
}
REAL_DEFAULTS = dict(throws.DEFAULTS)


def setUpModule():
    throws.DEFAULTS.update(TEST_ECONOMY)


def tearDownModule():
    throws.DEFAULTS.clear()
    throws.DEFAULTS.update(REAL_DEFAULTS)

try:
    import aiogram  # noqa: F401
    HAS_AIOGRAM = True
except ImportError:
    HAS_AIOGRAM = False


def ts(*args):
    return int(datetime(*args, tzinfo=timezone.utc).timestamp())


# Wednesday 2026-12-02 12:00:00 UTC
T0 = ts(2026, 12, 2, 12, 0, 0)


class Clock:
    def __init__(self, now=T0):
        self.now = now

    def __call__(self):
        return self.now


def aid(n):
    return f"{n:032x}"


def make_users_tables(db):
    with sqlite3.connect(db) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, bot BLOB,
                        external_id TEXT, username TEXT, chat_id INTEGER, name TEXT, scores INTEGER, coins INTEGER)""")
        conn.execute("""CREATE TABLE IF NOT EXISTS user_followers (id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER, user_to_follow_id INTEGER, took_bonus_time INTEGER)""")


def add_user(db, user_id, name, scores=0):
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO users (id, bot, external_id, username, chat_id, name, scores, coins) "
                     "VALUES (?, 0, ?, ?, 0, ?, ?, 0)", (user_id, str(1000 + user_id), name.lower(), name, scores))


def follow(db, user_id, other_id):
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO user_followers (user_id, user_to_follow_id, took_bonus_time) VALUES (?, ?, 0)",
                     (user_id, other_id))


class ServiceCase(unittest.TestCase):
    config = None

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "test.db")
        make_users_tables(self.db)
        for user_id, name in ((1, "Anna"), (2, "Boris"), (3, "Clara"), (4, "Dan"), (5, "Eva"), (6, "Fil"), (7, "Gleb")):
            add_user(self.db, user_id, name)
        self.clock = Clock()
        self.service = ThrowsService(self.db, ThrowsConfig(self.config), self.clock)

    def tearDown(self):
        self.tmp.cleanup()

    def set_balance(self, user_id, balance, regen_at=0):
        self.service.get_throws(user_id)
        with sqlite3.connect(self.db) as conn:
            conn.execute("UPDATE throw_wallets SET balance = ?, regen_at = ? WHERE user_id = ?", (balance, regen_at, user_id))


class TimeHelpersTest(unittest.TestCase):
    def test_week_starts_monday_utc(self):
        monday = ts(2026, 11, 30)
        self.assertEqual(week_start(T0), monday)
        self.assertEqual(week_start(monday), monday)
        self.assertEqual(week_start(monday - 1), ts(2026, 11, 23))
        self.assertEqual(datetime.fromtimestamp(week_start(T0), tz=timezone.utc).weekday(), 0)

    def test_day_key(self):
        self.assertEqual(day_key(ts(2026, 12, 2, 23, 59, 59)), "2026-12-02")
        self.assertEqual(day_key(ts(2026, 12, 3)), "2026-12-03")


class WalletTest(ServiceCase):
    def test_start_grant_once(self):
        view = self.service.get_throws(1)
        self.assertEqual(view, {"balance": 20, "regen_cap": 10, "regen_interval": 900, "next_in": 0})
        self.service.get_throws(1)
        self.service.init_tables()  # restart
        self.assertEqual(self.service.get_throws(1)["balance"], 20)
        with sqlite3.connect(self.db) as conn:
            rows = conn.execute("SELECT delta FROM throw_ledger WHERE user_id = 1 AND reason = 'start'").fetchall()
        self.assertEqual(rows, [(20,)])

    def test_drop_below_cap_starts_timer(self):
        self.set_balance(1, 10)
        view = self.service.start_attempt(1, aid(1))
        self.assertEqual((view["balance"], view["next_in"]), (9, 900))
        self.clock.now += 100
        view = self.service.start_attempt(1, aid(2))
        # The timer is not restarted by further debits below the cap.
        self.assertEqual((view["balance"], view["next_in"]), (8, 800))

    def test_regen_to_cap_and_pause(self):
        self.set_balance(1, 7, T0 + 900)
        self.clock.now = T0 + 899
        self.assertEqual(self.service.get_throws(1)["balance"], 7)
        self.clock.now = T0 + 900
        self.assertEqual(self.service.get_throws(1), {"balance": 8, "regen_cap": 10, "regen_interval": 900, "next_in": 900})
        self.clock.now = T0 + 2700
        self.assertEqual(self.service.get_throws(1)["balance"], 10)
        self.assertEqual(self.service.get_throws(1)["next_in"], 0)
        self.clock.now = T0 + 10_000
        self.assertEqual(self.service.get_throws(1)["balance"], 10)

    def test_offline_regen_many_intervals(self):
        self.set_balance(1, 0, T0 + 900)
        self.clock.now = T0 + 900 * 4 + 10  # four intervals and a bit
        view = self.service.get_throws(1)
        self.assertEqual((view["balance"], view["next_in"]), (4, 890))
        self.clock.now = T0 + 86400
        self.assertEqual(self.service.get_throws(1)["balance"], 10)

    def test_credit_above_cap_and_restart_after_drop(self):
        self.set_balance(1, 9, T0 + 100)
        applied, view = self.service.credit(1, 5, "test", "a")
        self.assertTrue(applied)
        self.assertEqual((view["balance"], view["next_in"]), (14, 0))
        applied, view = self.service.credit(1, 5, "test", "a")
        self.assertFalse(applied)
        self.assertEqual(view["balance"], 14)
        self.set_balance(1, 10)
        self.clock.now += 50
        view = self.service.start_attempt(1, aid(9))
        self.assertEqual((view["balance"], view["next_in"]), (9, 900))

    def test_credit_below_cap_keeps_timer(self):
        self.set_balance(1, 3, T0 + 120)
        _applied, view = self.service.credit(1, 2, "test", "b")
        self.assertEqual((view["balance"], view["next_in"]), (5, 120))


class AttemptTest(ServiceCase):
    def test_no_throws(self):
        self.set_balance(1, 0, T0 + 900)
        with self.assertRaises(ThrowsError) as error:
            self.service.start_attempt(1, aid(1))
        self.assertEqual(error.exception.code, "no_throws")
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 0)

    def test_repeat_start_not_charged_twice(self):
        self.set_balance(1, 5, T0 + 900)
        self.assertEqual(self.service.start_attempt(1, aid(1))["balance"], 4)
        self.assertEqual(self.service.start_attempt(1, aid(1))["balance"], 4)
        self.service.finish_attempt(1, aid(1), 10)
        self.assertEqual(self.service.start_attempt(1, aid(1))["balance"], 4)

    def test_foreign_and_bad_attempt_id(self):
        self.service.start_attempt(1, aid(1))
        for user_id, attempt_id in ((2, aid(1)), (1, "ABC"), (1, aid(0xabc).upper()), (1, aid(1) + "\n"), (1, None), (1, 5)):
            with self.assertRaises(ThrowsError) as error:
                self.service.start_attempt(user_id, attempt_id)
            self.assertEqual(error.exception.code, "bad_attempt")

    def test_concurrent_start_at_balance_one(self):
        self.set_balance(1, 1, T0 + 900)
        results = []
        barrier = threading.Barrier(2)

        def run(n):
            service = ThrowsService(self.db, ThrowsConfig(), self.clock)
            barrier.wait()
            try:
                service.start_attempt(1, aid(n))
                results.append("ok")
            except ThrowsError as error:
                results.append(error.code)

        threads = [threading.Thread(target=run, args=(n,)) for n in (1, 2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(results), ["no_throws", "ok"])
        self.assertEqual(self.service.get_throws(1)["balance"], 0)

    def test_booster_idempotent_and_limit(self):
        self.set_balance(1, 5, T0 + 900)
        self.service.start_attempt(1, aid(1))
        credited, view = self.service.booster(1, aid(1), 0)
        self.assertEqual((credited, view["balance"]), (True, 5))
        credited, view = self.service.booster(1, aid(1), 0)
        self.assertEqual((credited, view["balance"]), (False, 5))
        self.service.booster(1, aid(1), 1)
        self.service.booster(1, aid(1), 2)
        with self.assertRaises(ThrowsError) as error:
            self.service.booster(1, aid(1), 3)
        self.assertEqual(error.exception.code, "booster_limit")
        self.assertEqual(self.service.get_throws(1)["balance"], 7)

    def test_booster_errors(self):
        with self.assertRaises(ThrowsError) as error:
            self.service.booster(1, aid(1), 0)
        self.assertEqual(error.exception.code, "attempt_not_found")
        self.service.start_attempt(1, aid(1))
        with self.assertRaises(ThrowsError) as error:
            self.service.booster(2, aid(1), 0)
        self.assertEqual(error.exception.code, "attempt_not_found")
        self.service.finish_attempt(1, aid(1), 5)
        with self.assertRaises(ThrowsError) as error:
            self.service.booster(1, aid(1), 0)
        self.assertEqual(error.exception.code, "attempt_finished")

    def test_finish_idempotent_and_bests(self):
        self.service.start_attempt(1, aid(1))
        result = self.service.finish_attempt(1, aid(1), 150)
        self.assertEqual((result["best"], result["week_best"], result["score"], result["best_updated"]), (150, 150, 150, True))
        repeat = self.service.finish_attempt(1, aid(1), 999)
        self.assertEqual((repeat["best"], repeat["week_best"], repeat["score"], repeat["finished_now"]), (150, 150, 150, False))

        self.service.start_attempt(1, aid(2))
        result = self.service.finish_attempt(1, aid(2), 90)
        self.assertEqual((result["best"], result["week_best"], result["best_updated"]), (150, 150, False))

    def test_week_boundary(self):
        self.clock.now = ts(2026, 12, 6, 23, 59, 59)  # Sunday
        self.service.start_attempt(1, aid(1))
        self.service.finish_attempt(1, aid(1), 100)
        self.assertEqual(self.service.week_best(1), 100)
        self.clock.now = ts(2026, 12, 7)  # Monday 00:00 UTC
        self.assertEqual(self.service.week_best(1), 0)
        self.service.start_attempt(1, aid(2))
        result = self.service.finish_attempt(1, aid(2), 40)
        self.assertEqual((result["best"], result["week_best"]), (100, 40))

    def test_finish_zero_score_and_expiry(self):
        self.service.start_attempt(1, aid(1))
        result = self.service.finish_attempt(1, aid(1), 0)
        self.assertEqual((result["best"], result["week_best"], result["score"]), (0, 0, 0))
        self.service.start_attempt(1, aid(2))
        self.clock.now += 7 * 86400 + 1
        with self.assertRaises(ThrowsError) as error:
            self.service.finish_attempt(1, aid(2), 10)
        self.assertEqual(error.exception.code, "attempt_not_found")
        with self.assertRaises(ThrowsError) as error:
            self.service.finish_attempt(2, aid(1), 10)
        self.assertEqual(error.exception.code, "attempt_not_found")


class FriendsTest(ServiceCase):
    def test_friends_union_and_week_rating(self):
        follow(self.db, 1, 2)
        follow(self.db, 2, 1)  # both directions count once
        follow(self.db, 3, 1)  # incoming only
        self.service.apply_referral(1, 4, "1004", True)  # referral without follower rows
        self.assertEqual(self.service.friend_ids(1), [2, 3, 4])
        for user_id, score in ((2, 180), (4, 50), (5, 999)):
            self.service.start_attempt(user_id, aid(user_id))
            self.service.finish_attempt(user_id, aid(user_id), score)
        week, ends_in, rows = self.service.friends_week(1)
        self.assertEqual(week, ts(2026, 11, 30))
        self.assertEqual(ends_in, ts(2026, 12, 7) - T0)
        self.assertEqual([(row["user_id"], row["score"]) for row in rows], [(2, 180), (4, 50), (1, 0)])


class InviteTest(ServiceCase):
    def test_code_stable_and_resolves(self):
        code = self.service.referral_code(1)
        self.assertRegex(code, r"^[0-9a-z]{8}$")
        self.assertEqual(self.service.referral_code(1), code)
        self.assertEqual(self.service.resolve_referral_code(code), 1)
        self.assertIsNone(self.service.resolve_referral_code("nope"))
        self.assertIsNone(self.service.resolve_referral_code("BAD CODE"))

    def test_bonus_once(self):
        self.assertEqual(self.service.apply_referral(1, 2, "1002", True)[0], 10)
        self.assertEqual(self.service.get_throws(1)["balance"], 30)
        self.assertEqual(self.service.apply_referral(1, 2, "1002", True)[0], 0)  # re-link
        self.assertEqual(self.service.apply_referral(3, 2, "1002", True)[0], 0)  # other inviter
        self.assertEqual(self.service.apply_referral(1, 1, "1001", True)[0], 0)  # self
        self.assertEqual(self.service.apply_referral(1, 4, "1004", False)[0], 0)  # existing player
        self.assertEqual(self.service.apply_referral(1, 9, "1002", True)[0], 0)  # same Telegram account re-registered
        self.assertEqual(self.service.get_throws(1)["balance"], 30)


class ShareTest(ServiceCase):
    def test_play_on_shared_message_makes_friends_once(self):
        self.service.record_share("msg1", 1)
        self.service.record_share("msg1", 3)  # the first sender stays
        self.assertEqual(self.service.join_share("msg1", 2, True), (1, True))
        self.assertEqual(self.service.friend_ids(1), [2])
        self.assertEqual(self.service.friend_ids(2), [1])
        self.assertEqual(self.service.join_share("msg1", 2, True), (None, False))  # repeated press
        self.assertEqual(self.service.join_share("msg1", 1, True), (None, False))  # own message
        self.assertEqual(self.service.join_share("unknown", 4, True), (None, False))
        self.service.record_share("msg2", 1)
        self.assertEqual(self.service.join_share("msg2", 2, True), (1, False))  # already friends
        # Players with a bot chat do not get a pending inviter.
        self.assertIsNone(self.service.take_pending_referral(2))

    def test_limit_per_message(self):
        service = ThrowsService(self.db, ThrowsConfig({"share_friends_limit": 2}), self.clock)
        service.record_share("group", 1)
        self.assertEqual([service.join_share("group", user, True)[0] for user in (2, 3, 4)], [1, 1, None])
        disabled = ThrowsService(self.db, ThrowsConfig({"share_friends_limit": 0}), self.clock)
        self.assertEqual(disabled.join_share("group", 5, True), (None, False))

    def test_pending_inviter_credited_on_first_bot_start(self):
        self.service.record_share("a", 1)
        self.service.record_share("b", 3)
        self.service.join_share("a", 2, False)
        self.service.join_share("b", 2, False)  # the first sharer stays the inviter
        self.assertEqual(self.service.get_throws(1)["balance"], 20)  # nothing before the bot start
        inviter = self.service.take_pending_referral(2)
        self.assertEqual(inviter, 1)
        self.assertIsNone(self.service.take_pending_referral(2))
        self.assertEqual(self.service.apply_referral(inviter, 2, "1002", True)[0], 10)
        self.assertEqual(self.service.get_throws(1)["balance"], 30)
        self.assertEqual(self.service.apply_referral(None, 4, "1004", True)[0], 0)

    def test_no_pending_inviter_after_referral(self):
        self.service.apply_referral(3, 2, "1002", True)
        self.service.record_share("a", 1)
        self.service.join_share("a", 2, False)
        self.assertIsNone(self.service.take_pending_referral(2))


class DailyTest(ServiceCase):
    def test_amount_with_active_friends_and_cap(self):
        for friend in range(2, 8):
            follow(self.db, 1, friend)
        yesterday = T0 - 86400
        for friend in (2, 3, 4, 5, 6, 7):
            self.service.record_activity(friend, yesterday)
        self.service.record_activity(1, T0)  # today does not count

        preview = self.service.daily_preview(1)
        self.assertEqual((preview["amount"], len(preview["counted_friends"]), preview["claimed"]), (8, 5, False))

        claim = self.service.daily_claim(1)
        self.assertTrue(claim["credited"])
        self.assertEqual(claim["throws"]["balance"], 28)
        again = self.service.daily_claim(1)
        self.assertFalse(again["credited"])
        self.assertEqual(again["throws"]["balance"], 28)
        self.assertTrue(self.service.daily_preview(1)["claimed"])

    def test_only_yesterday_counts_and_day_boundary(self):
        follow(self.db, 1, 2)
        follow(self.db, 3, 1)
        self.service.record_activity(2, T0 - 86400)  # yesterday
        self.service.record_activity(3, T0 - 2 * 86400)  # two days ago
        self.assertEqual(self.service.daily_claim(1)["amount"], 4)

        self.clock.now = ts(2026, 12, 2, 23, 59, 59)
        self.assertFalse(self.service.daily_claim(1)["credited"])
        self.clock.now = ts(2026, 12, 3)
        claim = self.service.daily_claim(1)
        self.assertTrue(claim["credited"])
        self.assertEqual(claim["amount"], 3)  # nobody active on 2026-12-02
        self.assertEqual(claim["next_in"], 86400)

    def test_record_activity_external(self):
        self.service.record_activity_external(1002)
        self.service.record_activity_external("999999")  # unknown user is ignored
        with sqlite3.connect(self.db) as conn:
            rows = conn.execute("SELECT user_id, day FROM bot_activity").fetchall()
        self.assertEqual(rows, [(2, "2026-12-02")])


class PurchaseServiceTest(ServiceCase):
    def test_credit_once_per_charge(self):
        applied, view = self.service.credit_purchase(1, "charge-1", 10)
        self.assertEqual((applied, view["balance"]), (True, 30))
        applied, view = self.service.credit_purchase(1, "charge-1", 10)
        self.assertEqual((applied, view["balance"]), (False, 30))
        applied, _view = self.service.credit_purchase(2, "charge-1", 10)
        self.assertFalse(applied)
        self.assertEqual(self.service.get_throws(2)["balance"], 20)


class RestoreNotifyTest(ServiceCase):
    def test_regen_to_cap_is_reported_once(self):
        self.set_balance(1, 10)
        self.service.start_attempt(1, aid(1))
        self.service.start_attempt(1, aid(2))
        self.assertEqual(self.service.take_restored(), [])
        self.clock.now = T0 + 900
        self.assertEqual(self.service.take_restored(), [])  # 9 of 10
        self.clock.now = T0 + 1800
        self.assertEqual(self.service.take_restored(), [(1, 10)])
        self.assertEqual(self.service.take_restored(), [])
        self.assertEqual(self.service.get_throws(1)["balance"], 10)

    def test_regen_applied_on_read_is_still_reported(self):
        self.set_balance(1, 10)
        self.service.start_attempt(1, aid(1))
        self.clock.now = T0 + 900
        self.assertEqual(self.service.get_throws(1)["balance"], 10)
        self.assertEqual(self.service.take_restored(), [(1, 10)])

    def test_credit_to_cap_is_not_reported(self):
        self.set_balance(1, 10)
        self.service.start_attempt(1, aid(1))
        self.service.credit_purchase(1, "charge-1", 5)
        self.clock.now = T0 + 10_000
        self.assertEqual(self.service.take_restored(), [])

    def test_credit_below_cap_keeps_flag(self):
        self.set_balance(1, 10)
        self.service.start_attempt(1, aid(1))
        self.service.start_attempt(1, aid(2))
        self.service.booster(1, aid(2), 0)  # 9, still below the cap
        self.clock.now = T0 + 900
        self.assertEqual(self.service.take_restored(), [(1, 10)])

    def test_disabled(self):
        service = ThrowsService(self.db, ThrowsConfig({"regen_notify": False}), self.clock)
        self.set_balance(1, 10)
        service.start_attempt(1, aid(1))
        self.clock.now = T0 + 900
        self.assertEqual(service.take_restored(), [])
        self.assertEqual(self.service.take_restored(), [])

    def test_old_database_gets_column(self):
        db = os.path.join(self.tmp.name, "old.db")
        with sqlite3.connect(db) as conn:
            conn.execute("CREATE TABLE throw_wallets (user_id INTEGER PRIMARY KEY, balance INTEGER NOT NULL, "
                         "regen_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)")
            conn.execute("INSERT INTO throw_wallets VALUES (1, 5, 0, 0)")
        ThrowsService(db, ThrowsConfig(), self.clock)
        with sqlite3.connect(db) as conn:
            self.assertEqual(conn.execute("SELECT restore_notify FROM throw_wallets").fetchone(), (0,))


class ConfigTest(unittest.TestCase):
    def test_defaults_when_missing(self):
        config = ThrowsConfig(None)
        self.assertEqual((config.start_balance, config.regen_cap, config.regen_interval),
                         (TEST_ECONOMY["start_balance"], TEST_ECONOMY["regen_cap"], TEST_ECONOMY["regen_interval_seconds"]))
        self.assertEqual(config.product("throws_10"), {"count": 10, "stars": 5, "enabled": True})
        self.assertFalse(config.require_attempts)

    def test_share_config_economy(self):
        from throws import SHARE_CONFIG, SHARED_KEYS
        self.assertEqual(set(SHARE_CONFIG), set(SHARED_KEYS))
        for key in SHARED_KEYS:
            self.assertEqual(REAL_DEFAULTS[key], SHARE_CONFIG[key])

    def test_share_config_missing_key(self):
        from throws import load_share_config
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "share_config.json")
            Path(path).write_text('{"throws": {"start_balance": 20}}')
            with self.assertRaises(KeyError):
                load_share_config(path)

    def test_server_config_cannot_override_economy(self):
        from data.game_config import GameConfig
        saved = GameConfig.app_config
        try:
            GameConfig.app_config = {"throws": {"invite_bonus": 3, "start_balance": 1, "require_attempts": True}}
            self.assertEqual(GameConfig.throws(), {"require_attempts": True})
            config = ThrowsConfig(GameConfig.throws())
            self.assertEqual((config.invite_bonus, config.start_balance, config.require_attempts), (10, 20, True))
        finally:
            GameConfig.app_config = saved

    def test_bot_shop_products(self):
        config = ThrowsConfig(None)
        self.assertEqual(
            [(product_id, product["count"], product["stars"]) for product_id, product in config.shop_products()],
            [("throws_5", 5, 5), ("throws_20", 20, 10), ("throws_50", 50, 25)])
        # Disabled and unknown products are skipped; the order follows bot_shop.
        config = ThrowsConfig({
            "products": {"a": {"count": 1, "stars": 1}, "b": {"count": 2, "stars": 2, "enabled": False}},
            "bot_shop": ["missing", "b", "a"],
        })
        self.assertEqual([product_id for product_id, _product in config.shop_products()], ["a"])

    def test_disabled_product(self):
        config = ThrowsConfig({"products": {"throws_10": {"count": 10, "stars": 5, "enabled": False}}})
        self.assertIsNone(config.product("throws_10"))
        self.assertIsNone(config.product("missing"))


# ---------------------------------------------------------------- GameController and GameApi


def make_game(tmp_dir, throws_config=None):
    from data.game_config import GameConfig
    import utils

    config = copy.deepcopy(GameConfig.app_config)
    config["application"]["db_uri"] = os.path.join(tmp_dir, "app.db")
    if throws_config is not None:
        config["throws"] = throws_config
    else:
        config.pop("throws", None)
    GameConfig.app_config = config
    utils.CacheManager.cache_items.clear()

    from simple_game import GameController
    return GameController(None, None)


class GameControllerPaymentTest(unittest.TestCase):
    def setUp(self):
        from data.game_config import GameConfig
        self.saved_config = GameConfig.app_config
        self.tmp = tempfile.TemporaryDirectory()
        self.game = make_game(self.tmp.name)
        self.anna = self.game.register_user(111, "anna", "Anna", 111)
        self.boris = self.game.register_user(222, "boris", "Boris", 222)

    def tearDown(self):
        from data.game_config import GameConfig
        GameConfig.app_config = self.saved_config
        self.tmp.cleanup()

    def test_payment_validation_and_single_credit(self):
        invoice_id = self.game.create_throws_invoice(self.anna, "throws_10")
        payload = f"throws_{invoice_id}"
        self.assertIsNone(self.game.check_throws_payment(payload, 111, "XTR", 5)[2])
        self.assertEqual(self.game.check_throws_payment(payload, 222, "XTR", 5)[2], "wrong_user")
        self.assertEqual(self.game.check_throws_payment(payload, 111, "XTR", 4)[2], "wrong_amount")
        self.assertEqual(self.game.check_throws_payment(payload, 111, "USD", 5)[2], "wrong_amount")
        self.assertEqual(self.game.check_throws_payment("throws_999", 111, "XTR", 5)[2], "invoice_not_found")
        self.assertEqual(self.game.check_throws_payment("throws_x", 111, "XTR", 5)[2], "invoice_not_found")

        invoice, product, _error = self.game.check_throws_payment(payload, 111, "XTR", 5, allow_paid=True)
        credited, view = self.game.complete_throws_payment(invoice, product, "charge-A")
        self.assertEqual((credited, view["balance"]), (True, 30))
        self.assertEqual(self.game.invoices.get(invoice_id).invoice_status, "success")
        # Pre-checkout refuses a paid invoice; a repeated successful_payment is not credited again.
        self.assertEqual(self.game.check_throws_payment(payload, 111, "XTR", 5)[2], "already_paid")
        invoice, product, error = self.game.check_throws_payment(payload, 111, "XTR", 5, allow_paid=True)
        self.assertIsNone(error)
        credited, view = self.game.complete_throws_payment(invoice, product, "charge-A")
        self.assertEqual((credited, view["balance"]), (False, 30))

    def test_records_pages_and_place(self):
        users = [self.anna, self.boris] + [self.game.register_user(300 + n, f"u{n}", f"U{n}", 300 + n) for n in range(3)]
        for user, score in zip(users, [50, 0, 80, 50, 10]):
            if score:
                self.game.set_user_score(user.external_id, score)
        self.assertEqual(self.game.count_top_players(), 4)
        first = self.game.get_top_page(0, 2)
        second = self.game.get_top_page(2, 2)
        # Equal scores keep the users.id order, as in top.get.
        self.assertEqual([u.name for u in first + second], ["U0", "Anna", "U1", "U2"])
        self.assertEqual(self.game.get_player_place(self.anna), (2, 50))
        self.assertEqual(self.game.get_player_place(users[3]), (3, 50))
        self.assertEqual(self.game.get_player_place(users[4]), (4, 10))
        self.assertEqual(self.game.get_player_place(self.boris), (None, 0))

    def test_finish_updates_cached_user(self):
        self.game.throws.start_attempt(self.anna.id, aid(1))
        self.game.finish_attempt(self.anna, aid(1), 77)
        self.assertEqual(self.game.get_user(111).scores, 77)
        self.assertEqual(self.game.get_user_by_external_id("111").scores, 77)


@unittest.skipUnless(HAS_AIOGRAM, "aiogram is not installed")
class GameApiTest(unittest.TestCase):
    throws_config = None

    def setUp(self):
        from data.game_config import GameConfig
        import web.game_api as game_api
        from aiogram.exceptions import TelegramBadRequest, TelegramNetworkError

        self.TelegramBadRequest = TelegramBadRequest
        self.TelegramNetworkError = TelegramNetworkError
        self.game_api = game_api
        self.saved_config = GameConfig.app_config
        self.saved_verify = game_api.verify_game_launch
        game_api.verify_game_launch = lambda token, _bot_token: (
            {"user_id": int(token), "chat_id": int(token), "message_id": 5} if token and token.isdigit() else None)

        self.tmp = tempfile.TemporaryDirectory()
        self.game = make_game(self.tmp.name, self.throws_config)
        self.clock = Clock()
        self.game.throws.clock = self.clock
        self.anna = self.game.register_user(111, "anna", "Anna", 111)
        self.boris = self.game.register_user(222, "boris", "Boris", 222)
        self.bot = FakeBot()
        self.api = game_api.GameApi(self.game, self.bot)

    def tearDown(self):
        from data.game_config import GameConfig
        GameConfig.app_config = self.saved_config
        self.game_api.verify_game_launch = self.saved_verify
        self.tmp.cleanup()

    def call(self, method, params=None, token="111"):
        message = {"v": 1, "id": 3, "m": method, "a": token, "p": {} if params is None else params}
        return asyncio.run(self.api.handle_message(message))


class FakeMe:
    username = "rubber_bot"


class FakeBot:
    token = "TEST"
    id = 42

    def __init__(self):
        self.scores = []
        self.invoices = []
        self.score_error = None
        self.send_invoice_error = None
        self.high_scores_error = None
        self.high_scores = []

    async def set_game_score(self, **kwargs):
        self.scores.append(kwargs)
        if self.score_error:
            raise self.score_error

    async def get_game_high_scores(self, **kwargs):
        if self.high_scores_error:
            raise self.high_scores_error
        return self.high_scores

    async def create_invoice_link(self, **kwargs):
        self.invoices.append(kwargs)
        return "https://t.me/$EXAMPLE"

    async def send_invoice(self, **kwargs):
        self.invoices.append(kwargs)
        if self.send_invoice_error:
            raise self.send_invoice_error

    async def get_me(self):
        return FakeMe()


class GameApiMethodsTest(GameApiTest):
    def test_session_get(self):
        response = self.call("session.get")
        self.assertEqual(response, {"v": 1, "id": 3, "ok": True, "r": {
            "user_id": 111, "name": "Anna", "best": 0, "week_best": 0,
            "throws": {"balance": 20, "regen_cap": 10, "regen_interval": 900, "next_in": 0},
            "attempts_required": False, "bot_chat": True, "bot_url": "https://t.me/rubber_bot",
            "admin": False,
        }})
        self.game.register_user(333, "", "Shared", 0)  # played a shared game, never started the bot
        self.assertFalse(self.call("session.get", token="333")["r"]["bot_chat"])
        self.assertFalse(self.call("session.get", token="333")["r"]["admin"])  # no username

    def test_session_get_admin(self):
        from data.game_config import GameConfig
        GameConfig.app_config["application"]["admins"] = ["boris"]
        self.assertTrue(self.call("session.get", token="222")["r"]["admin"])
        self.assertFalse(self.call("session.get")["r"]["admin"])
        self.assertEqual(self.call("session.get", token="bad")["e"], "unauthorized")
        self.assertEqual(self.call("session.get", token="999")["e"], "player_not_found")

    def test_attempt_flow(self):
        attempt = aid(0xabc)
        response = self.call("attempt.start", {"attempt_id": attempt})
        self.assertEqual(response["r"], {"attempt_id": attempt, "throws": {"balance": 19, "regen_cap": 10, "regen_interval": 900, "next_in": 0}})
        self.assertEqual(self.call("attempt.start", {"attempt_id": attempt})["r"]["throws"]["balance"], 19)
        self.assertEqual(self.call("attempt.start", {"attempt_id": attempt}, token="222")["e"], "bad_attempt")
        self.assertEqual(self.call("attempt.start", {"attempt_id": "x"})["e"], "bad_attempt")
        self.assertEqual(self.call("attempt.start", {})["e"], "bad_attempt")

        booster = self.call("attempt.booster", {"attempt_id": attempt, "index": 0})
        self.assertEqual(booster["r"]["credited"], True)
        self.assertEqual(booster["r"]["throws"]["balance"], 20)
        self.assertEqual(self.call("attempt.booster", {"attempt_id": attempt, "index": 0})["r"]["credited"], False)
        self.assertEqual(self.call("attempt.booster", {"attempt_id": attempt, "index": True})["e"], "bad_params")
        self.assertEqual(self.call("attempt.booster", {"attempt_id": attempt, "index": -1})["e"], "bad_params")
        self.assertEqual(self.call("attempt.booster", {"attempt_id": attempt, "index": 3})["e"], "booster_limit")
        self.assertEqual(self.call("attempt.booster", {"attempt_id": aid(1), "index": 0})["e"], "attempt_not_found")

        self.assertEqual(self.call("attempt.finish", {"attempt_id": attempt, "score": True})["e"], "invalid_score")
        self.assertEqual(self.call("attempt.finish", {"attempt_id": attempt, "score": -1})["e"], "invalid_score")
        finish = self.call("attempt.finish", {"attempt_id": attempt, "score": 150})
        self.assertEqual(finish["r"], {"best": 150, "week_best": 150, "telegram_updated": True})
        self.assertEqual(self.bot.scores[-1], {"score": 150, "user_id": 111, "chat_id": 111, "message_id": 5})
        repeat = self.call("attempt.finish", {"attempt_id": attempt, "score": 999})
        self.assertEqual(repeat["r"]["best"], 150)
        self.assertEqual(self.bot.scores[-1]["score"], 150)  # stored score is retried in Telegram
        self.assertEqual(self.call("attempt.booster", {"attempt_id": attempt, "index": 1})["e"], "attempt_finished")
        self.assertEqual(self.call("attempt.finish", {"attempt_id": aid(77), "score": 1})["e"], "attempt_not_found")
        self.assertEqual(self.call("session.get")["r"]["best"], 150)

    def test_finish_telegram_errors(self):
        attempt = aid(5)
        self.call("attempt.start", {"attempt_id": attempt})
        self.bot.score_error = self.TelegramNetworkError(method=None, message="down")
        self.assertEqual(self.call("attempt.finish", {"attempt_id": attempt, "score": 30})["e"], "telegram_unavailable")
        self.bot.score_error = self.TelegramBadRequest(method=None, message="Bad Request: BOT_SCORE_NOT_MODIFIED")
        response = self.call("attempt.finish", {"attempt_id": attempt, "score": 1})
        self.assertEqual(response["r"], {"best": 30, "week_best": 30, "telegram_updated": False})
        self.bot.score_error = None
        calls = len(self.bot.scores)
        attempt0 = aid(6)
        self.call("attempt.start", {"attempt_id": attempt0})
        self.assertEqual(self.call("attempt.finish", {"attempt_id": attempt0, "score": 0})["r"]["telegram_updated"], False)
        self.assertEqual(len(self.bot.scores), calls)  # score 0 is not sent to Telegram

    def test_broken_game_message(self):
        # An old or deleted inline message: Telegram rejects it for good, the result stays in SQLite
        # and the client queue is not blocked by retries.
        attempt = aid(8)
        self.call("attempt.start", {"attempt_id": attempt})
        self.bot.score_error = self.TelegramBadRequest(method=None, message="Bad Request: MESSAGE_ID_INVALID")
        response = self.call("attempt.finish", {"attempt_id": attempt, "score": 40})
        self.assertEqual(response["r"], {"best": 40, "week_best": 40, "telegram_updated": False})
        self.assertEqual(self.call("session.get")["r"]["best"], 40)

        self.bot.high_scores_error = self.TelegramBadRequest(method=None, message="Bad Request: MESSAGE_ID_INVALID")
        self.assertEqual(self.call("leaderboard.get")["e"], "message_unavailable")
        self.bot.high_scores_error = self.TelegramNetworkError(method=None, message="down")
        self.assertEqual(self.call("leaderboard.get")["e"], "telegram_unavailable")

    def test_no_throws(self):
        with sqlite3.connect(self.game.db.db_name) as conn:
            self.call("throws.get")
            conn.execute("UPDATE throw_wallets SET balance = 0, regen_at = ?", (T0 + 900,))
        self.assertEqual(self.call("attempt.start", {"attempt_id": aid(1)})["e"], "no_throws")
        self.assertEqual(self.call("throws.get")["r"], {"throws": {"balance": 0, "regen_cap": 10, "regen_interval": 900, "next_in": 900}})

    def test_friends_get(self):
        self.game.add_user_to_followers(self.boris, self.anna)
        self.game.throws.start_attempt(self.boris.id, aid(2))
        self.game.finish_attempt(self.boris, aid(2), 180)
        response = self.call("friends.get")
        self.assertEqual(response["r"], {
            "week_start": ts(2026, 11, 30),
            "week_ends_in": ts(2026, 12, 7) - T0,
            "scores": [
                {"position": 1, "name": "Boris", "score": 180, "is_self": False},
                {"position": 2, "name": "Anna", "score": 0, "is_self": True},
            ],
        })

    def test_invite_get(self):
        response = self.call("invite.get")["r"]
        code = self.game.throws.referral_code(self.anna.id)
        self.assertEqual(response, {"url": f"https://t.me/rubber_bot?start=ref_{code}", "text": "Сыграем в Rubber?", "bonus": 10})

    def test_purchase_create(self):
        response = self.call("purchase.create", {"product": "throws_10"})
        self.assertEqual(response["r"], {"product": "throws_10", "count": 10, "stars": 5, "url": "https://t.me/$EXAMPLE"})
        invoice = self.bot.invoices[-1]
        self.assertEqual(invoice["currency"], "XTR")
        self.assertEqual(invoice["provider_token"], "")
        self.assertEqual(invoice["prices"][0].amount, 5)
        invoice_id = int(invoice["payload"].removeprefix("throws_"))
        stored = self.game.invoices.get(invoice_id)
        self.assertEqual((stored.user_id, stored.shop_item_id, stored.shop_type), (self.anna.id, "throws_10", "game_api"))
        self.assertEqual(self.call("purchase.create", {"product": "gold"})["e"], "unknown_product")
        self.assertEqual(self.call("purchase.create", {"product": 10})["e"], "bad_params")

    def test_purchase_send(self):
        response = self.call("purchase.send", {"product": "throws_10"})
        self.assertEqual(response["r"], {"product": "throws_10", "count": 10, "stars": 5, "bot_url": "https://t.me/rubber_bot"})
        invoice = self.bot.invoices[-1]
        self.assertEqual(invoice["chat_id"], 111)
        self.assertEqual((invoice["currency"], invoice["provider_token"], invoice["prices"][0].amount), ("XTR", "", 5))
        invoice_id = int(invoice["payload"].removeprefix("throws_"))
        stored = self.game.invoices.get(invoice_id)
        self.assertEqual((stored.user_id, stored.shop_item_id, stored.shop_type), (self.anna.id, "throws_10", "game_api"))
        self.assertEqual(self.call("purchase.send", {"product": "gold"})["e"], "unknown_product")
        self.assertEqual(self.call("purchase.send", {})["e"], "bad_params")

    def test_purchase_send_errors(self):
        from aiogram.exceptions import TelegramBadRequest, TelegramForbiddenError, TelegramNetworkError

        self.bot.send_invoice_error = TelegramForbiddenError(method=None, message="Forbidden: bot was blocked by the user")
        self.assertEqual(self.call("purchase.send", {"product": "throws_10"})["e"], "chat_unavailable")
        self.bot.send_invoice_error = TelegramBadRequest(method=None, message="Bad Request: chat not found")
        self.assertEqual(self.call("purchase.send", {"product": "throws_10"})["e"], "chat_unavailable")
        self.bot.send_invoice_error = TelegramNetworkError(method=None, message="timeout")
        self.assertEqual(self.call("purchase.send", {"product": "throws_10"})["e"], "telegram_unavailable")

    def test_score_submit_allowed(self):
        self.assertEqual(self.call("score.submit", {"score": 10})["r"], {"best": 10, "telegram_updated": True})


class GameApiRequireAttemptsTest(GameApiTest):
    throws_config = {"require_attempts": True, "products": {"throws_10": {"count": 10, "stars": 5, "enabled": False}}}

    def test_score_submit_rejected(self):
        self.assertEqual(self.call("score.submit", {"score": 10})["e"], "attempt_required")
        self.assertEqual(self.bot.scores, [])
        self.assertEqual(self.call("session.get")["r"]["best"], 0)
        self.assertTrue(self.call("session.get")["r"]["attempts_required"])
        self.assertEqual(self.call("purchase.create", {"product": "throws_10"})["e"], "unknown_product")


if __name__ == "__main__":
    unittest.main()
