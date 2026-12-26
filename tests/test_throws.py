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

# Mini App settings for tests come only from GameConfig.app_config; the real share_config.json is checked in MiniAppInitDataTest.
from web import mini_app as _mini_app  # noqa: E402
REAL_MINI_APP = dict(_mini_app.SHARE_SETTINGS)
_mini_app.SHARE_SETTINGS = {}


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
    def test_moderation_and_month_rollover(self):
        service = self.service
        for n in range(4):
            service.start_attempt(1, aid(n))
            result = service.finish_attempt(1, aid(n), 500, "motion")
            self.assertEqual((result["score"], result["best"], result["week_best"]), (0, 0, 0))
            self.assertEqual(service.finish_attempt(1, aid(n), 99)["cheat"], "motion")
            self.assertEqual(service.moderate("1001", True), n == 3)
        self.assertEqual(service.flagged_players(), [("1001", 4, "motion", 1)])
        self.assertFalse(service.has_ban(2))
        service.start_attempt(1, aid(5))
        with self.assertRaisesRegex(ThrowsError, "booster_limit"):
            service.booster(1, aid(5), 0)
        self.assertEqual(service.finish_attempt(1, aid(5), 40)["score"], 0)
        self.assertTrue(service.moderate("1001", False))
        self.assertFalse(service.has_ban(1))
        self.assertTrue(service.moderate("1001", True))
        self.clock.now = ts(2027, 1, 1)
        self.assertFalse(service.has_ban(1))
        self.assertEqual(service.flagged_players(), [])
        self.assertFalse(service.moderate("1001", True))
        service.start_attempt(1, aid(6))
        self.assertEqual(service.finish_attempt(1, aid(6), 40)["best"], 40)

    def test_rate_boundary_uses_server_time(self):
        for n in range(2):
            self.service.start_attempt(1, aid(n))
        self.clock.now += 2
        self.assertEqual(self.service.finish_attempt(1, aid(0), 5000)["best"], 5000)
        rejected = self.service.finish_attempt(1, aid(1), 5001)
        self.assertEqual((rejected["cheat"], rejected["score"], rejected["best"]), ("rate", 0, 5000))

    def test_booster_order_and_burst(self):
        for n in range(6):
            self.service.start_attempt(1, aid(n))
        with self.assertRaisesRegex(ThrowsError, "bad_params"):
            self.service.booster(1, aid(0), 1)
        for n in range(5):
            for index in range(2):
                self.service.booster(1, aid(n), index)
        self.assertFalse(self.service.booster(1, aid(0), 1)[0])
        with self.assertRaisesRegex(ThrowsError, "booster_limit"):
            self.service.booster(1, aid(5), 0)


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


class RemoveFriendTest(ServiceCase):
    def test_remove_hides_every_source_for_both(self):
        follow(self.db, 1, 2)
        follow(self.db, 2, 1)
        self.service.apply_referral(1, 3, "1003", True)
        self.service.record_share("msg", 1)
        self.service.join_share("msg", 4, True)
        self.assertEqual(self.service.friend_ids(1), [2, 3, 4])
        for friend in (2, 3, 4):
            self.assertTrue(self.service.remove_friend(1, friend))
        self.assertEqual(self.service.friend_ids(1), [])
        for friend in (2, 3, 4):
            self.assertEqual(self.service.friend_ids(friend), [])
            self.assertTrue(self.service.friendship_blocked(friend, 1))
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM user_followers").fetchone()[0], 0)
        # The removed friend cannot remove again, nor can a stranger or the player himself.
        self.assertFalse(self.service.remove_friend(2, 1))
        self.assertFalse(self.service.remove_friend(1, 5))
        self.assertFalse(self.service.remove_friend(1, 1))
        _, _, rows = self.service.friends_week(1)
        self.assertEqual([row["user_id"] for row in rows], [1])

    def test_share_and_followers_do_not_restore(self):
        self.service.record_share("msg1", 1)
        self.service.join_share("msg1", 2, True)
        self.assertTrue(self.service.remove_friend(2, 1))
        self.service.record_share("msg2", 1)
        self.assertEqual(self.service.join_share("msg2", 2, False), (None, False))
        self.assertIsNone(self.service.take_pending_referral(2))
        follow(self.db, 1, 2)  # a follower row added later stays hidden
        self.assertEqual(self.service.friend_ids(1), [])

    def test_only_remover_lifts_by_invite(self):
        follow(self.db, 1, 2)
        self.assertTrue(self.service.remove_friend(1, 2))
        self.assertFalse(self.service.restore_removed_friend(2, 1))  # the removed friend cannot lift it
        self.assertTrue(self.service.friendship_blocked(1, 2))
        self.assertTrue(self.service.restore_removed_friend(1, 2))
        self.assertFalse(self.service.friendship_blocked(2, 1))
        follow(self.db, 1, 2)
        self.assertEqual(self.service.friend_ids(2), [1])

    def test_friend_request_accept_and_decline(self):
        follow(self.db, 1, 2)
        follow(self.db, 1, 3)
        self.assertTrue(self.service.remove_friend(1, 2))
        self.assertTrue(self.service.remove_friend(1, 3))
        self.assertTrue(self.service.friendship_blocked_by(1, 2))
        self.assertFalse(self.service.friendship_blocked_by(2, 1))
        self.assertIsNone(self.service.request_friendship(1, 2))  # the remover does not send requests
        self.assertEqual(self.service.request_friendship(2, 1), "requested")
        self.assertEqual(self.service.request_friendship(2, 1), "pending")
        self.assertEqual(dict(self.service.removed_friends(1)), {2: "request", 3: "removed"})
        self.assertFalse(self.service.accept_friend_request(1, 3))  # no request from 3
        self.assertTrue(self.service.accept_friend_request(1, 2))
        self.assertFalse(self.service.friendship_blocked(1, 2))
        self.assertFalse(self.service.accept_friend_request(1, 2))  # answered already

        self.assertEqual(self.service.request_friendship(3, 1), "requested")
        self.assertTrue(self.service.decline_friend_request(1, 3))
        self.assertFalse(self.service.decline_friend_request(1, 3))
        self.assertEqual(self.service.request_friendship(3, 1), "declined")
        self.assertFalse(self.service.accept_friend_request(1, 3))  # a stale Accept after Decline
        self.assertEqual(self.service.removed_friends(1), [(3, "declined")])
        # Only the remover lifts a declined request, and only in "Not friends", not by the invite link.
        self.assertFalse(self.service.restore_removed_friend(3, 1, include_declined=True))
        self.assertFalse(self.service.restore_removed_friend(1, 3))
        self.assertTrue(self.service.restore_removed_friend(1, 3, include_declined=True))
        self.assertEqual(self.service.removed_friends(1), [])

    def test_cancelled_request_can_be_sent_again(self):
        follow(self.db, 1, 2)
        self.assertTrue(self.service.remove_friend(1, 2))
        self.assertEqual(self.service.request_friendship(2, 1), "requested")
        self.service.cancel_friend_request(1, 2)
        self.assertEqual(self.service.request_friendship(2, 1), "requested")

    def test_old_removals_table_gets_request_columns(self):
        with sqlite3.connect(self.db) as conn:
            conn.execute("DROP TABLE friend_removals")
            conn.execute("""CREATE TABLE friend_removals (remover_id INTEGER NOT NULL, removed_id INTEGER NOT NULL,
                            created_at INTEGER NOT NULL, PRIMARY KEY (remover_id, removed_id))""")
            conn.execute("INSERT INTO friend_removals VALUES (1, 2, 5)")
        self.service.init_tables()
        self.assertEqual(self.service.removed_friends(1), [(2, "removed")])
        self.assertEqual(self.service.request_friendship(2, 1), "requested")

    def test_pending_inviter_dropped(self):
        self.service.record_share("msg", 1)
        self.service.join_share("msg", 2, False)
        self.assertTrue(self.service.remove_friend(2, 1))
        self.assertIsNone(self.service.take_pending_referral(2))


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
        self.assertTrue(config.require_attempts)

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
    throws_config = {"require_attempts": False}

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

    def test_top_returns_own_record_only_outside_limit(self):
        self.game.set_user_score(111, 90)
        first = {"position": 1, "name": "Anna", "score": 90, "is_self": False}
        self.assertEqual(self.call("top.get", {"limit": 1}, token="222")["r"], {"scores": [first]})
        self.game.set_user_score(222, 90)
        second = {"position": 2, "name": "Boris", "score": 90, "is_self": True}
        self.assertEqual(self.call("top.get", {"limit": 1}, token="222")["r"],
                         {"scores": [first], "self_score": second})
        self.assertEqual(self.call("top.get", {"limit": 2}, token="222")["r"], {"scores": [first, second]})
        self.assertEqual(self.call("top.get", {"limit": 1})["r"], {"scores": [dict(first, is_self=True)]})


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
        self.messages = []
        self.prepared = []
        self.prepare_error = None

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

    async def send_message(self, chat_id, text, **kwargs):
        self.messages.append((chat_id, text))

    async def save_prepared_inline_message(self, **kwargs):
        from aiogram.types import PreparedInlineMessage
        self.prepared.append(kwargs)
        if self.prepare_error:
            raise self.prepare_error
        return PreparedInlineMessage(id="prep1", expiration_date=T0 + 3600)


class GameApiMethodsTest(GameApiTest):
    def test_session_get(self):
        response = self.call("session.get")
        self.assertEqual(response, {"v": 1, "id": 3, "ok": True, "r": {
            "user_id": 111, "name": "Anna", "best": 0, "week_best": 0,
            "throws": {"balance": 20, "regen_cap": 10, "regen_interval": 900, "next_in": 0},
            "attempts_required": False, "bot_chat": True, "bot_url": "https://t.me/rubber_bot",
            "admin": False, "launch": "game", "chat_scores": True, "invited_by": "",
        }})
        self.game.register_user(333, "", "Shared", 0)  # played a shared game, never started the bot
        self.assertFalse(self.call("session.get", token="333")["r"]["bot_chat"])
        self.assertFalse(self.call("session.get", token="333")["r"]["admin"])  # no username

    def test_bot_get_without_token(self):
        response = self.call("bot.get", token=None)
        self.assertEqual(response["r"], {"bot_url": "https://t.me/rubber_bot", "username": "rubber_bot"})
        self.assertEqual(self.call("bot.get", token="expired")["r"]["username"], "rubber_bot")
        self.assertEqual(self.call("throws.get", token=None)["e"], "unauthorized")

    def test_session_get_admin(self):
        from data.game_config import GameConfig
        GameConfig.app_config["application"]["admins"] = ["boris"]
        self.assertTrue(self.call("session.get", token="222")["r"]["admin"])
        self.assertFalse(self.call("session.get")["r"]["admin"])
        self.assertEqual(self.call("session.get", token="bad")["e"], "unauthorized")
        self.assertEqual(self.call("session.get", token="999")["e"], "player_not_found")

    def test_flagged_finish_never_publishes(self):
        for n, reason in enumerate(("motion", "memory", "rate")):
            self.call("attempt.start", {"attempt_id": aid(n)})
            params = {"attempt_id": aid(n), "score": 999999, "cheat": "invalid"}
            self.assertEqual(self.call("attempt.finish", params)["e"], "bad_params")
            params["cheat"] = reason if reason != "rate" else ""
            result = self.call("attempt.finish", params)["r"]
            self.assertEqual(result, {"cheat": reason, "best": 0, "week_best": 0, "telegram_updated": False})
            self.assertEqual(self.call("attempt.finish", {"attempt_id": aid(n), "score": 10})["r"], result)
        self.assertFalse(self.bot.scores)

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

    def test_daily_get_and_claim(self):
        self.game.add_user_to_followers(self.boris, self.anna)
        self.game.throws.record_activity(self.boris.id, T0 - 86400)
        expected = {
            "amount": 4, "claimed": False, "base": 3, "per_friend": 1, "max_friends": 5,
            "active_friends": 1, "next_in": ts(2026, 12, 3) - T0,
            "throws": {"balance": 20, "regen_cap": 10, "regen_interval": 900, "next_in": 0},
        }
        self.assertEqual(self.call("daily.get")["r"], expected)

        claim = self.call("daily.claim")["r"]
        self.assertEqual(claim, {**expected, "claimed": True, "credited": True,
                                 "throws": {**expected["throws"], "balance": 24}})
        again = self.call("daily.claim")["r"]
        self.assertFalse(again["credited"])
        self.assertEqual(again["throws"]["balance"], 24)
        self.assertTrue(self.call("daily.get")["r"]["claimed"])
        self.assertEqual(self.call("daily.get", token="")["e"], "unauthorized")

    def test_welcome_offer_launches_and_expiry(self):
        params = {"product": "welcome_10"}
        self.assertNotIn("offer", self.call("session.get")["r"])
        self.assertEqual(self.call("session.get", {"sid": "bad"})["e"], "bad_params")
        for _ in range(2):
            self.assertIsNone(self.call("session.get", {"sid": aid(1)})["r"]["offer"])
        self.assertEqual(self.call("purchase.create", params)["e"], "offer_unavailable")
        self.clock.now += 90000
        offer = self.call("session.get", {"sid": aid(2)})["r"]["offer"]
        self.assertEqual(offer, {**params, "remaining": 86400, "regular_stars": 10, "count": 20, "stars": 1})
        self.assertEqual(self.call("purchase.send", params, token="222")["e"], "offer_unavailable")
        self.clock.now += 86399
        self.assertEqual(self.call("session.get", {"sid": aid(3)})["r"]["offer"]["remaining"], 1)
        self.assertEqual(self.call("purchase.send", params)["r"]["stars"], 1)
        payload = self.bot.invoices[-1]["payload"]
        self.clock.now += 1
        self.assertEqual(self.game.check_throws_payment(payload, 111, "XTR", 1)[2], "offer_unavailable")
        self.assertEqual(self.call("purchase.send", params)["e"], "offer_unavailable")
        self.assertIsNone(self.call("session.get", {"sid": aid(4)})["r"]["offer"])
        self.assertNotIn("offer", self.call("throws.get")["r"])

    def test_welcome_offer_late_confirmation(self):
        for n in (1, 2):
            self.call("session.get", {"sid": aid(n)})
        self.clock.now += 86399
        self.call("purchase.create", {"product": "welcome_10"})
        payload = self.bot.invoices[-1]["payload"]
        self.assertIsNone(self.game.check_throws_payment(payload, 111, "XTR", 1)[2])
        self.clock.now += 2
        invoice, product, error = self.game.check_throws_payment(payload, 111, "XTR", 1, allow_paid=True)
        self.assertIsNone(error)
        self.assertTrue(self.game.complete_throws_payment(invoice, product, "late-charge")[0])
        self.assertNotIn("offer", self.call("throws.get")["r"])

    def test_welcome_offer_payment(self):
        for n in (1, 2):
            self.call("session.get", {"sid": aid(n)})
        params = {"product": "welcome_10"}
        for method in ("purchase.create", "purchase.send"):
            self.assertEqual(self.call(method, params)["r"]["count"], 20)
            self.assertEqual(self.bot.invoices[-1]["prices"][0].amount, 1)
        first, second = [item["payload"] for item in self.bot.invoices]
        check = self.game.check_throws_payment
        self.assertEqual(check(first, 222, "XTR", 1)[2], "wrong_user")
        self.assertEqual(check(first, 111, "XTR", 5)[2], "wrong_amount")
        self.assertIsNone(check(first, 111, "XTR", 1)[2])
        self.assertEqual(check(second, 111, "XTR", 1)[2], "offer_unavailable")
        self.clock.now += 301
        self.assertIsNone(check(second, 111, "XTR", 1)[2])
        before = self.call("throws.get")["r"]
        self.assertIn("offer", before)
        for expected in (True, False):
            invoice, product, error = check(second, 111, "XTR", 1, allow_paid=True)
            self.assertIsNone(error)
            applied, view = self.game.complete_throws_payment(invoice, product, "star")
            self.assertEqual(applied, expected)
            self.assertEqual(view["balance"], before["throws"]["balance"] + 20)
        self.clock.now += 301
        self.assertEqual(check(first, 111, "XTR", 1)[2], "offer_unavailable")
        self.assertNotIn("offer", self.call("throws.get")["r"])
        self.assertEqual(self.call("purchase.create", params)["e"], "offer_unavailable")
        self.assertEqual(self.call("purchase.create", {"product": "throws_10"})["r"]["stars"], 5)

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

    def test_ban_blocks_legacy_submit(self):
        for n in range(4):
            self.call("attempt.start", {"attempt_id": aid(n)})
            self.call("attempt.finish", {"attempt_id": aid(n), "score": 0, "cheat": "motion"})
        self.assertTrue(self.game.throws.moderate("111", True))
        self.assertEqual(self.call("score.submit", {"score": 10})["e"], "attempt_required")
        self.assertFalse(self.bot.scores)

    def test_score_submit_allowed(self):
        self.assertEqual(self.call("score.submit", {"score": 10})["r"], {"best": 10, "telegram_updated": True})


class FakeChat:
    def __init__(self, chat_id, chat_type="private"):
        self.id = chat_id
        self.type = chat_type


class FakeFrom:
    def __init__(self, user_id, username=""):
        self.id = user_id
        self.username = username
        self.first_name = username
        self.is_bot = False


class FakeMessage:
    """aiogram Message stand-in for the command handlers: records message.answer()."""

    def __init__(self, user_id, text, username=""):
        self.from_user = FakeFrom(user_id, username)
        self.chat = FakeChat(user_id)
        self.message_id = 50
        self.text = text
        self.answers = []

    async def answer(self, text, reply_markup=None, **_kwargs):
        self.answers.append((text, reply_markup))


class FakeCallback:
    def __init__(self, user_id, data):
        self.from_user = FakeFrom(user_id)
        self.data = data
        self.message = FakeMessage(user_id, "")
        self.inline_message_id = None
        self.game_short_name = None
        self.id = "cb"

    async def answer(self, *args, **kwargs):
        pass


def bot_call(method, args, kwargs):
    """Binds a call to the real aiogram Bot signature, so a positional argument in the wrong place
    (aiogram 3.8+ put business_connection_id second in edit_message_text) fails the test."""
    import inspect
    from aiogram import Bot
    bound = inspect.signature(getattr(Bot, method)).bind(None, *args, **kwargs)
    bound.apply_defaults()
    return bound.arguments


class FakeTelegram:
    """Bot stand-in for bot_main: records sent and edited messages."""
    id = 7

    def __init__(self):
        self.sent = []
        self.edited = []
        self.photos = []

    async def send_message(self, *args, **kwargs):
        call = bot_call("send_message", args, kwargs)
        self.sent.append((call["chat_id"], call["text"], call["reply_markup"]))
        return FakeMessage(call["chat_id"], call["text"])

    async def edit_message_text(self, *args, **kwargs):
        call = bot_call("edit_message_text", args, kwargs)
        assert call["business_connection_id"] is None, call
        assert isinstance(call["chat_id"], int) and isinstance(call["message_id"], int), call
        self.edited.append((call["chat_id"], call["message_id"], call["text"], call["reply_markup"]))

    async def edit_message_reply_markup(self, *args, **kwargs):
        call = bot_call("edit_message_reply_markup", args, kwargs)
        self.edited.append((call["chat_id"], call["message_id"], None, call["reply_markup"]))

    async def delete_message(self, *args, **kwargs):
        bot_call("delete_message", args, kwargs)

    async def send_photo(self, *args, **kwargs):
        call = bot_call("send_photo", args, kwargs)
        self.photos.append((call["chat_id"], call["photo"], call["caption"]))

    async def get_me(self):
        return FakeMe()


def callback_data(markup):
    return [button.callback_data for row in markup.inline_keyboard for button in row] if markup else []


@unittest.skipUnless(HAS_AIOGRAM, "aiogram is not installed")
class RemoveFriendBotTest(unittest.TestCase):
    """/remove_friend, the unfriend buttons and the invite link that lifts a removal (routers + bot_main)."""

    @classmethod
    def setUpClass(cls):
        from data.game_config import GameConfig
        cls.saved_config = GameConfig.app_config
        cls.class_tmp = tempfile.TemporaryDirectory()
        os.environ.setdefault("MPLCONFIGDIR", cls.class_tmp.name)
        config = copy.deepcopy(GameConfig.app_config)
        config["application"]["token"] = "123456:TEST-token"
        for key in ("db_uri", "db_resources_uri", "db_analytic_uri"):
            config["application"][key] = os.path.join(cls.class_tmp.name, key + ".db")
        GameConfig.app_config = config
        import bot_main
        cls.bot_main = bot_main

    @classmethod
    def tearDownClass(cls):
        from data.game_config import GameConfig
        GameConfig.app_config = cls.saved_config
        cls.class_tmp.cleanup()

    def setUp(self):
        from data.game_config import GameConfig
        from keyboards import Keyboards
        import utils

        self.config = GameConfig.app_config
        self.tmp = tempfile.TemporaryDirectory()
        self.game = make_game(self.tmp.name)
        utils._bot_usernames.clear()
        self.telegram = FakeTelegram()
        bm = self.bot_main
        self.saved = (bm.game, bm.bot, bm.buttons)
        bm.game, bm.bot = self.game, self.telegram
        bm.buttons = Keyboards(self.game, bm.templator)
        self.anna = self.game.register_user(111, "anna", "Anna", 111)
        self.boris = self.game.register_user(222, "boris", "Boris", 222)
        self.clara = self.game.register_user(333, "clara", "Clara", 333)
        self.game.add_user_to_followers(self.anna, self.boris)
        self.game.add_user_to_followers(self.boris, self.anna)
        self.game.add_user_to_followers(self.anna, self.clara)

    def tearDown(self):
        from data.game_config import GameConfig
        bm = self.bot_main
        bm.game, bm.bot, bm.buttons = self.saved
        GameConfig.app_config = self.config
        self.tmp.cleanup()

    def text(self, key, *args):
        return self.bot_main.templator.get(key, *args)

    def command(self, text, user_id=111):
        from routers import commands
        message = FakeMessage(user_id, text)
        asyncio.run(commands.remove_friend_command(message))
        return message.answers

    def press(self, data, user_id=111):
        from routers import callbacks
        asyncio.run(callbacks.callback_message(FakeCallback(user_id, data)))
        return self.telegram.edited[-1]

    def test_shop_toggles_in_place_and_preserves_claim(self):
        from routers import callbacks

        def toggle(markup, action):
            callback = FakeCallback(111, action)
            callback.message.reply_markup = markup
            asyncio.run(callbacks.callback_message(callback))
            chat, message, text, result = self.telegram.edited[-1]
            self.assertEqual((chat, message, text), (111, callback.message.message_id, None))
            return result

        buttons = self.bot_main.buttons
        for markup, claim in [(self.bot_main.throws_status_message(self.anna)[1], ["daily_claim|new"]),
                              (buttons.daily_claim(3), ["daily_claim"]), (buttons.throws_status(), [])]:
            self.assertEqual(callback_data(markup), claim + ["throws_shop"])
            self.assertIn("🛞", markup.inline_keyboard[-1][0].text)
            opened = toggle(markup, "throws_shop")
            self.assertEqual(callback_data(opened), claim + [
                "buy_throws|throws_5", "buy_throws|throws_20", "buy_throws|throws_50", "throws_shop_back"])
            self.assertEqual(toggle(opened, "throws_shop_back"), markup)
        self.assertFalse(self.game.throws.daily_preview(self.anna.id)["claimed"])
        self.assertEqual(self.telegram.sent, [])

    def test_daily_reminder_registration_minute_and_claim(self):
        service = self.game.throws
        clock = Clock(T0 - 1)
        service.clock = clock
        self.game.register_user(444, "dana", "Dana", 0)
        self.game.flush_info(force=True)
        with sqlite3.connect(self.game.db.db_name) as conn:
            conn.execute("UPDATE info SET create_time = ? WHERE table_name = 'users'", (T0 - 86400 + 59.5,))
            conn.execute("UPDATE info SET create_time = ? WHERE target_id = ?", (T0, self.clara.id))
        service.record_activity(self.boris.id, T0 - 86400)
        service.daily_claim(self.boris.id)
        asyncio.run(self.bot_main.send_reminders())
        self.assertEqual(self.telegram.sent, [])
        clock.now = T0
        asyncio.run(self.bot_main.send_reminders())
        self.game.throws = ThrowsService(service.db_name, service.config, clock)
        clock.now += 60
        asyncio.run(self.bot_main.send_reminders())
        self.assertEqual(len(self.telegram.sent), 1)
        chat, text, markup = self.telegram.sent[0]
        self.assertEqual(chat, 111)
        self.assertIn(self.text("daily_reminder", 4), text)
        self.assertIn(self.text("daily_friend_extra", 1), text)
        self.assertIn("daily_claim", callback_data(markup))
        self.assertFalse(service.daily_preview(self.anna.id)["claimed"])
        self.press("daily_claim")
        self.assertTrue(service.daily_preview(self.anna.id)["claimed"])
        clock.now = T0 + 86400
        asyncio.run(self.bot_main.send_reminders())
        self.assertEqual([sent[0] for sent in self.telegram.sent].count(111), 2)

    def test_record_notice_once_per_best_across_both_submission_paths(self):
        service = self.game.throws
        self.game.set_user_score(111, 100)
        self.game.set_user_score(222, 100)
        asyncio.run(self.bot_main.send_reminders())
        self.assertFalse(self.telegram.sent)
        service.start_attempt(self.boris.id, aid(1))
        service.finish_attempt(self.boris.id, aid(1), 110)
        service.finish_attempt(self.boris.id, aid(1), 120)
        self.game.set_user_score(333, 130)
        asyncio.run(self.bot_main.send_reminders())
        self.game.throws = ThrowsService(service.db_name, service.config)
        self.game.set_user_score(222, 140)
        asyncio.run(self.bot_main.send_reminders())
        self.assertEqual(self.telegram.sent, [(111, self.text("friend_beat_record", "Boris", 100, 110), None)])
        self.game.set_user_score(111, 150)
        self.game.set_user_score(222, 160)
        asyncio.run(self.bot_main.send_reminders())
        self.assertIn((111, self.text("friend_beat_record", "Boris", 150, 160), None), self.telegram.sent)
        self.assertNotIn(222, [sent[0] for sent in self.telegram.sent])

    def test_removed_friend_does_not_trigger_pending_notice(self):
        self.game.set_user_score(111, 100)
        self.game.set_user_score(222, 101)
        self.game.throws.remove_friend(self.anna.id, self.boris.id)
        asyncio.run(self.bot_main.send_reminders())
        self.assertFalse(self.telegram.sent)

    def test_write_access_allowed(self):
        """Mini App requestWriteAccess: the bot may write to the player, the pending inviter gets the bonus."""
        dana = self.game.register_user(444, "dana", "Dana", 0)
        with sqlite3.connect(self.game.db.db_name) as conn:
            conn.execute("INSERT INTO pending_referrals (invitee_id, inviter_id, created_at) VALUES (?, ?, 0)",
                         (dana.id, self.anna.id))
        before = self.game.throws.get_throws(self.anna.id)["balance"]
        message = FakeMessage(444, "", "dana")
        asyncio.run(self.bot_main.write_access_allowed(message))
        dana = self.game.get_user(444)
        self.assertTrue(dana.has_bot_chat())
        self.assertEqual(self.game.throws.get_throws(self.anna.id)["balance"], before + 10)
        # A repeat changes nothing; an unknown player is registered with the private chat.
        asyncio.run(self.bot_main.write_access_allowed(message))
        self.assertEqual(self.game.throws.get_throws(self.anna.id)["balance"], before + 10)
        asyncio.run(self.bot_main.write_access_allowed(FakeMessage(555, "", "eva")))
        self.assertTrue(self.game.get_user(555).has_bot_chat())

    def test_command_lists_friends(self):
        [(text, markup)] = self.command("/remove_friend")
        self.assertEqual(text, self.text("remove_friend_choose"))
        self.assertEqual(callback_data(markup),
                         [f"unfriend|{self.boris.id}|0", f"unfriend|{self.clara.id}|0", "friends|0"])

    def test_moderation_private_admin_only(self):
        from routers.admins import admin_cheats
        from data.game_config import GameConfig
        GameConfig.app_config["application"]["admins"] = ["anna"]
        service = self.game.throws
        for n in range(4):
            service.start_attempt(self.boris.id, aid(n))
            service.finish_attempt(self.boris.id, aid(n), 0, "memory")
        msg = FakeMessage(222, "/cheat_ban 222", "boris")
        asyncio.run(admin_cheats(msg))
        self.assertFalse(service.has_ban(self.boris.id))
        msg = FakeMessage(111, "/cheat_ban 222", "anna")
        msg.chat.type = "group"
        asyncio.run(admin_cheats(msg))
        self.assertFalse(service.has_ban(self.boris.id))
        msg.chat.type = "private"
        asyncio.run(admin_cheats(msg))
        self.assertTrue(service.has_ban(self.boris.id))
        msg.text = "/cheaters"
        asyncio.run(admin_cheats(msg))
        self.assertIn("222 · 4 · memory · бан", msg.answers[-1][0])
        msg.text = "/cheat_unban 222"
        asyncio.run(admin_cheats(msg))
        self.assertFalse(service.has_ban(self.boris.id))

    def test_command_by_name_asks_to_confirm(self):
        for query in ("@boris", "BORIS", "Boris"):
            [(text, markup)] = self.command(f"/remove_friend {query}")
            self.assertEqual(text, self.text("remove_friend_confirm", "Boris"))
            self.assertEqual(callback_data(markup), [f"unfriend_yes|{self.boris.id}", "unfriend_list|0"])
        [(text, _)] = self.command("/remove_friend @nobody")
        self.assertEqual(text, self.text("friend_not_found", "@nobody"))

    def test_buttons_remove_for_both(self):
        _, _, text, markup = self.press("friends|0")
        self.assertIn("unfriend_list|0", callback_data(markup))
        _, _, text, markup = self.press("unfriend_list|0")
        self.assertEqual(text, self.text("remove_friend_choose"))
        _, _, text, markup = self.press(f"unfriend|{self.boris.id}|0")
        self.assertEqual(callback_data(markup), [f"unfriend_yes|{self.boris.id}", "unfriend_list|0"])
        _, _, text, _ = self.press(f"unfriend_yes|{self.boris.id}")
        self.assertTrue(text.startswith(self.text("friend_removed", "Boris")))
        self.assertEqual(self.game.throws.friend_ids(self.anna.id), [self.clara.id])
        self.assertEqual(self.game.throws.friend_ids(self.boris.id), [])
        # A stale confirmation of a removed friend shows the list again and removes nothing.
        _, _, text, _ = self.press(f"unfriend|{self.boris.id}|0")
        self.assertEqual(text, self.text("remove_friend_choose"))
        _, _, text, _ = self.press(f"unfriend_yes|{self.boris.id}")
        self.assertFalse(text.startswith(self.text("friend_removed", "Boris")))

    def test_only_remover_restores_by_invite_link(self):
        from routers import commands
        self.press(f"unfriend_yes|{self.boris.id}")
        boris_code = self.game.throws.referral_code(self.boris.id)

        # Shares and /add_follower of the remover do not restore the friendship.
        self.game.throws.record_share("msg", self.anna.id)
        sent = len(self.telegram.sent)
        asyncio.run(self.bot_main.join_shared_game(self.boris, "msg"))
        self.assertEqual(len(self.telegram.sent), sent)  # no "now your friend" notice
        asyncio.run(commands.add_follower(111, self.anna, self.boris.id))
        self.assertEqual(self.telegram.sent[-1][1], self.text("friend_add_removed_by_you", "Boris"))
        self.assertEqual(self.game.throws.friend_ids(self.anna.id), [self.clara.id])

        # The remover opens the removed friend's link: friends again.
        asyncio.run(commands.apply_invite(111, self.anna, boris_code, False))
        self.assertIn((111, self.text("friend_restored", "Boris"), None), self.telegram.sent)
        self.assertEqual(self.game.throws.friend_ids(self.anna.id), [self.boris.id, self.clara.id])
        self.assertEqual(self.game.throws.friend_ids(self.boris.id), [self.anna.id])

    def request_from_boris(self):
        """Anna removed Boris, Boris opens Anna's invite link (QR or link)."""
        from routers import commands
        anna_code = self.game.throws.referral_code(self.anna.id)
        asyncio.run(commands.apply_invite(222, self.boris, anna_code, False))

    def test_invite_of_remover_sends_request_accept(self):
        self.press(f"unfriend_yes|{self.boris.id}")
        self.request_from_boris()
        self.assertEqual(self.telegram.sent[-2][:2], (111, self.text("friend_request", "Boris")))
        self.assertEqual(callback_data(self.telegram.sent[-2][2]),
                         [f"friend_req_yes|{self.boris.id}", f"friend_req_no|{self.boris.id}"])
        self.assertEqual(self.telegram.sent[-1], (222, self.text("friend_request_sent", "Anna"), None))
        # A repeated link does not send the request again.
        sent = len(self.telegram.sent)
        self.request_from_boris()
        self.assertEqual(self.telegram.sent[sent:], [(222, self.text("friend_request_sent", "Anna"), None)])
        # The request is visible in "Not friends".
        _, _, text, markup = self.press("nofriends_list|0")
        self.assertEqual(markup.inline_keyboard[0][0].text, self.text("not_friend_item_request", "Boris"))

        _, _, text, markup = self.press(f"friend_req_yes|{self.boris.id}")
        self.assertEqual((text, markup), (self.text("friend_request_accepted", "Boris"), None))
        self.assertIn((222, self.text("friend_request_accepted_notice", "Anna"), None), self.telegram.sent)
        self.assertEqual(self.game.throws.friend_ids(self.boris.id), [self.anna.id])
        _, _, text, _ = self.press(f"friend_req_no|{self.boris.id}")  # a stale button
        self.assertEqual(text, self.text("friend_request_stale", "Boris"))
        self.assertEqual(self.game.throws.friend_ids(self.boris.id), [self.anna.id])

    def test_declined_request_is_remembered_until_not_friends(self):
        self.press(f"unfriend_yes|{self.boris.id}")
        self.request_from_boris()
        _, _, text, _ = self.press(f"friend_req_no|{self.boris.id}")
        self.assertEqual(text, self.text("friend_request_declined", "Boris"))
        sent = len(self.telegram.sent)
        self.request_from_boris()
        self.assertEqual(self.telegram.sent[sent:], [(222, self.text("friend_add_blocked", "Anna"), None)])

        # The remover opening the declined player's link does not lift the decline: it points to "Not friends".
        from routers import commands
        sent = len(self.telegram.sent)
        asyncio.run(commands.apply_invite(111, self.anna, self.game.throws.referral_code(self.boris.id), False))
        self.assertEqual(self.telegram.sent[sent:], [(111, self.text("friend_add_removed_by_you", "Boris"), None)])
        self.assertEqual(self.game.throws.removed_friends(self.anna.id), [(self.boris.id, "declined")])

        _, _, text, markup = self.press("nofriends_list|0")
        self.assertEqual(text, self.text("not_friends_choose"))
        self.assertEqual(markup.inline_keyboard[0][0].text, self.text("not_friend_item_declined", "Boris"))
        self.assertEqual(callback_data(markup), [f"nofriend|{self.boris.id}|0", "friends|0"])
        _, _, text, markup = self.press(f"nofriend|{self.boris.id}|0")
        self.assertEqual(text, self.text("return_friend_confirm_declined", "Boris"))
        self.assertEqual(callback_data(markup), [f"nofriend_yes|{self.boris.id}", "nofriends_list|0"])
        _, _, text, markup = self.press(f"nofriend_yes|{self.boris.id}")
        self.assertTrue(text.startswith(self.text("friend_returned", "Boris")))
        self.assertIn((222, self.text("friend_returned_notice", "Anna"), None), self.telegram.sent)
        self.assertEqual(self.game.throws.friend_ids(self.boris.id), [self.anna.id])
        # Nobody is removed any more: no "Not friends" button.
        self.assertNotIn("nofriends_list|0", callback_data(markup))

    def test_request_needs_remover_chat(self):
        self.press(f"unfriend_yes|{self.boris.id}")
        self.anna.chat_id = 0
        self.game.users.set(self.anna)
        self.request_from_boris()
        self.assertEqual(self.telegram.sent[-1], (222, self.text("friend_add_blocked", "Anna"), None))
        self.assertEqual(self.game.throws.removed_friends(self.anna.id), [(self.boris.id, "removed")])

    def test_friends_actions_row(self):
        _, _, _, markup = self.press("friends|0")
        row = [button.callback_data for button in markup.inline_keyboard[0]]
        self.assertEqual(row, ["friend_add", "unfriend_list|0"])
        self.assertEqual([button.text for button in markup.inline_keyboard[0]],
                         [self.text("button_add_friend"), self.text("button_remove_friend")])
        self.press(f"unfriend_yes|{self.boris.id}")
        _, _, _, markup = self.press("friends|0")
        self.assertEqual([button.callback_data for button in markup.inline_keyboard[0]],
                         ["friend_add", "nofriends_list|0", "unfriend_list|0"])
        self.press(f"unfriend_yes|{self.clara.id}")
        # Without friends: Add and Not friends only.
        _, _, text, markup = self.press("friends|0")
        self.assertTrue(text.startswith(self.text("no_followers")))
        self.assertEqual([button.callback_data for button in markup.inline_keyboard[0]], ["friend_add", "nofriends_list|0"])
        # Add a friend sends the invite link.
        from routers import callbacks
        asyncio.run(callbacks.callback_message(FakeCallback(111, "friend_add")))
        self.assertEqual(self.telegram.sent[-1][0], 111)
        self.assertIn("ref_", self.telegram.sent[-1][1])
        # The share window gets the inviter's name, spaces as %20 (Telegram shows "+" literally).
        from urllib.parse import parse_qs, urlsplit
        share, qr = self.telegram.sent[-1][2].inline_keyboard[0]
        self.assertNotIn("+", urlsplit(share.url).query)
        self.assertEqual(parse_qs(urlsplit(share.url).query)["text"], [self.text("invite_share_text", "Anna")])
        self.assertEqual(qr.callback_data, "invite_qr")
        # QR button sends the invite link as a PNG photo.
        asyncio.run(callbacks.callback_message(FakeCallback(111, "invite_qr")))
        chat_id, photo, caption = self.telegram.photos[-1]
        self.assertEqual(chat_id, 111)
        self.assertTrue(photo.data.startswith(b"\x89PNG"))
        self.assertIn("ref_", caption)

    def test_lists_page_by_20(self):
        for i in range(25):
            other = self.game.register_user(1000 + i, f"u{i}", f"U{i}", 1000 + i)
            self.game.add_user_to_followers(self.anna, other)
        _, _, _, markup = self.press("unfriend_list|0")
        data = callback_data(markup)
        self.assertEqual(len([d for d in data if d.startswith("unfriend|")]), 20)
        self.assertEqual(data[-4:], ["unfriend_list|0", "noop", "unfriend_list|1", "friends|0"])
        _, _, _, markup = self.press("unfriend_list|1")
        self.assertEqual(len([d for d in callback_data(markup) if d.startswith("unfriend|")]), 7)
        for friend_id in self.game.throws.friend_ids(self.anna.id):
            self.game.throws.remove_friend(self.anna.id, friend_id)
        _, _, _, markup = self.press("nofriends_list|1")
        data = callback_data(markup)
        self.assertEqual(len([d for d in data if d.startswith("nofriend|")]), 7)
        self.assertEqual(data[-4:], ["nofriends_list|0", "noop", "nofriends_list|1", "friends|0"])


@unittest.skipUnless(HAS_AIOGRAM, "aiogram is not installed")
class StaticFilesTest(unittest.TestCase):
    """Unity WebGL files compressed at build time: rubber.framework.js.gz and the like."""

    def test_precompressed_build_files(self):
        import gzip
        from aiohttp.test_utils import TestClient, TestServer
        from web.web_server import WebServer

        with tempfile.TemporaryDirectory() as root:
            build = Path(root, "rubber", "Build")
            build.mkdir(parents=True)
            files = {"rubber.framework.js": b"var unityFramework = 1;", "rubber.wasm": b"\0asm\1\0\0\0",
                     "rubber.data": b"DATA" * 100}
            for name, body in files.items():
                (build / (name + ".gz")).write_bytes(gzip.compress(body))
            (build / "rubber.loader.js").write_bytes(b"createUnityInstance")
            (build / "plain.br").write_bytes(b"brotli bytes")
            server = WebServer(game=None, config={"enabled": True, "webroot": root})

            async def run():
                client = TestClient(TestServer(server.create_app()))
                await client.start_server()
                try:
                    result = {}
                    for name in [*files, "rubber.loader.js"]:
                        path = f"/rubber/Build/{name}" + (".gz" if name in files else "")
                        response = await client.get(path, headers={"Accept-Encoding": "gzip"})
                        result[name] = (response.status, response.headers.get("Content-Encoding"),
                                        response.headers.get("Content-Type"), await response.read())
                    response = await client.get("/rubber/Build/plain.br", auto_decompress=False)
                    result["plain.br"] = (response.headers.get("Content-Encoding"), response.headers.get("Content-Type"))
                    return result
                finally:
                    await client.close()

            result = asyncio.run(run())
        self.assertEqual(result["rubber.framework.js"],
                         (200, "gzip", "text/javascript", files["rubber.framework.js"]))
        self.assertEqual(result["rubber.wasm"], (200, "gzip", "application/wasm", files["rubber.wasm"]))
        self.assertEqual(result["rubber.data"], (200, "gzip", "application/octet-stream", files["rubber.data"]))
        self.assertEqual(result["rubber.loader.js"], (200, None, "text/javascript", b"createUnityInstance"))
        self.assertEqual(result["plain.br"], ("br", "application/octet-stream"))


class GameApiRequireAttemptsTest(GameApiTest):
    throws_config = {"require_attempts": True, "products": {"throws_10": {"count": 10, "stars": 5, "enabled": False}}}

    def test_score_submit_rejected(self):
        self.assertEqual(self.call("score.submit", {"score": 10})["e"], "attempt_required")
        self.assertEqual(self.bot.scores, [])
        self.assertEqual(self.call("session.get")["r"]["best"], 0)
        self.assertTrue(self.call("session.get")["r"]["attempts_required"])
        self.assertEqual(self.call("purchase.create", {"product": "throws_10"})["e"], "unknown_product")


class MiniAppInitDataTest(unittest.TestCase):
    """Telegram.WebApp.initData check (web/mini_app.py)."""

    def setUp(self):
        from web import mini_app
        self.mini_app = mini_app
        self.now = 1_800_000_000

    def init_data(self, **overrides):
        import json
        fields = {"auth_date": str(self.now - 60), "query_id": "AAH",
                  "user": json.dumps({"id": 555, "first_name": "Eva", "username": "eva"}),
                  "chat_instance": "-42", "chat_type": "group", "start_param": "ref_abcd1234",
                  "signature": "sig"}
        fields.update(overrides)
        fields = {key: value for key, value in fields.items() if value is not None}
        return self.mini_app.sign_init_data(fields, "TOKEN")

    def test_valid(self):
        context = self.mini_app.verify_init_data(self.init_data(), "TOKEN", now=self.now)
        self.assertEqual(context, {
            "user_id": 555, "mini_app": True, "start_param": "ref_abcd1234", "chat_type": "group",
            "chat_instance": "-42", "user": {"username": "eva", "first_name": "Eva"},
        })

    def test_rejected(self):
        verify = self.mini_app.verify_init_data
        data = self.init_data()
        self.assertIsNone(verify(data, "OTHER", now=self.now))
        self.assertIsNone(verify(data.replace("Eva", "Eve"), "TOKEN", now=self.now))
        self.assertIsNone(verify(data + "&hash=00", "TOKEN", now=self.now))  # repeated key
        self.assertIsNone(verify(data, "TOKEN", now=self.now + 25 * 3600))  # older than 24 h
        self.assertIsNone(verify(self.init_data(user=None), "TOKEN", now=self.now))
        self.assertIsNone(verify(self.init_data(auth_date=None), "TOKEN", now=self.now))
        self.assertIsNone(verify("a.b", "TOKEN", now=self.now))
        self.assertIsNone(verify(None, "TOKEN", now=self.now))
        self.assertIsNone(verify(data, "", now=self.now))

    def test_bad_start_param_is_dropped(self):
        context = self.mini_app.verify_init_data(self.init_data(start_param="x y"), "TOKEN", now=self.now)
        self.assertEqual(context["start_param"], "")

    def test_share_config_settings(self):
        self.assertTrue(REAL_MINI_APP.get("name"))
        self.assertIn(REAL_MINI_APP.get("share_media_type", "mpeg4"), self.mini_app.MEDIA_TYPES)
        from data.game_config import GameConfig
        saved_shared, saved = self.mini_app.SHARE_SETTINGS, GameConfig.app_config
        try:
            self.mini_app.SHARE_SETTINGS = {"enabled": True, "name": "game_rubber"}
            GameConfig.app_config = copy.deepcopy(saved)
            GameConfig.app_config["application"].pop("mini_app", None)
            self.assertTrue(self.mini_app.enabled())
            GameConfig.app_config["application"]["mini_app"] = {"enabled": False}
            self.assertFalse(self.mini_app.enabled())
            self.assertEqual(self.mini_app.app_name(), "game_rubber")
        finally:
            self.mini_app.SHARE_SETTINGS, GameConfig.app_config = saved_shared, saved

    def test_links(self):
        from data.game_config import GameConfig
        saved = GameConfig.app_config
        try:
            GameConfig.app_config = copy.deepcopy(saved)
            GameConfig.app_config["application"]["mini_app"] = {"enabled": True, "name": "rubber"}
            self.assertEqual(self.mini_app.mini_app_link("bot", "ref_abc"), "https://t.me/bot/rubber?startapp=ref_abc")
            self.assertEqual(self.mini_app.mini_app_link("bot"), "https://t.me/bot/rubber")
            GameConfig.app_config["application"]["mini_app"] = {"enabled": True}
            self.assertEqual(self.mini_app.mini_app_link("bot", "ref_abc"), "https://t.me/bot?startapp=ref_abc")
            self.assertEqual(self.mini_app.mini_app_link("bot"), "https://t.me/bot?startapp")
            self.assertEqual(self.mini_app.referral_code("ref_abc"), "abc")
            self.assertIsNone(self.mini_app.referral_code("g_rubber"))
        finally:
            GameConfig.app_config = saved


@unittest.skipUnless(HAS_AIOGRAM, "aiogram is not installed")
class GameApiMiniAppTest(GameApiTest):
    """RPC with initData instead of the game launch token (docs/API.md, Mini App)."""

    def setUp(self):
        super().setUp()
        from data.game_config import GameConfig
        from web import mini_app
        self.mini_app = mini_app
        GameConfig.app_config["application"]["mini_app"] = {
            "enabled": True, "name": "rubber",
            "share_media_url": "https://game.example/rubber/share.mp4", "share_media_type": "mpeg4"}

    def init_data(self, user_id=555, start_param=None, first_name="Eva", chat_instance=None):
        import json
        import time
        fields = {"auth_date": str(int(time.time())),
                  "user": json.dumps({"id": user_id, "first_name": first_name, "username": first_name.lower()})}
        if start_param:
            fields["start_param"] = start_param
        if chat_instance:
            fields["chat_instance"] = chat_instance
            fields["chat_type"] = "group"
        return self.mini_app.sign_init_data(fields, self.bot.token)

    def test_chat_scores(self):
        anna = self.init_data(111, first_name="Anna", chat_instance="-777")
        boris = self.init_data(222, first_name="Boris", chat_instance="-777")
        other_chat = self.init_data(222, first_name="Boris", chat_instance="-888")
        self.assertTrue(self.call("session.get", token=anna)["r"]["chat_scores"])
        self.assertFalse(self.call("session.get", token=self.init_data(111, first_name="Anna"))["r"]["chat_scores"])
        self.assertEqual(self.call("leaderboard.get", token=anna)["r"], {"scores": []})

        for token, attempt, score in [(anna, 1, 50), (boris, 2, 80), (anna, 3, 30), (other_chat, 4, 500)]:
            self.call("attempt.start", {"attempt_id": aid(attempt)}, token=token)
            self.assertFalse(self.call("attempt.finish", {"attempt_id": aid(attempt), "score": score},
                                       token=token)["r"]["telegram_updated"])
        self.assertEqual(self.call("leaderboard.get", token=anna)["r"]["scores"], [
            {"position": 1, "name": "Boris", "score": 80, "is_self": False},
            {"position": 2, "name": "Anna", "score": 50, "is_self": True},
        ])
        self.assertEqual(self.call("leaderboard.get", token=other_chat)["r"]["scores"],
                         [{"position": 1, "name": "Boris", "score": 500, "is_self": True}])
        self.assertEqual(self.bot.scores, [])

    def test_first_launch_registers_player(self):
        session = self.call("session.get", token=self.init_data())["r"]
        self.assertEqual((session["user_id"], session["name"], session["launch"]), (555, "Eva", "mini_app"))
        self.assertFalse(session["bot_chat"])
        self.assertEqual(self.game.get_user(555).chat_id, 0)
        self.assertEqual(self.call("session.get", token=self.init_data()[:-2] + "00")["e"], "unauthorized")

    def test_scores_without_game_message(self):
        token = self.init_data(user_id=111, first_name="Anna")
        self.call("attempt.start", {"attempt_id": aid(3)}, token=token)
        finish = self.call("attempt.finish", {"attempt_id": aid(3), "score": 70}, token=token)
        self.assertEqual(finish["r"], {"best": 70, "week_best": 70, "telegram_updated": False})
        self.assertEqual(self.call("score.submit", {"score": 90}, token=token)["r"], {"best": 90, "telegram_updated": False})
        self.assertEqual(self.bot.scores, [])
        self.assertEqual(self.call("leaderboard.get", token=token)["e"], "message_unavailable")
        self.assertEqual(self.call("top.get", token=token)["r"]["scores"][0]["score"], 90)

    def test_referral_from_start_param(self):
        code = self.game.throws.referral_code(self.anna.id)
        token = self.init_data(start_param=f"ref_{code}")
        session = self.call("session.get", token=token)["r"]
        self.assertEqual(session["invited_by"], "Anna")
        self.assertEqual(self.game.throws.get_throws(self.anna.id)["balance"], 30)
        eva = self.game.get_user(555)
        self.assertIn(self.anna.id, self.game.throws.friend_ids(eva.id))
        self.assertIn(eva.id, self.game.throws.friend_ids(self.anna.id))
        self.assertEqual(self.bot.messages[-1][0], 111)
        self.assertIn("Eva", self.bot.messages[-1][1])

        # Repeated launches with the same link credit nothing and notify nobody.
        sent = len(self.bot.messages)
        self.assertEqual(self.call("session.get", token=token)["r"]["invited_by"], "")
        self.assertEqual(self.game.throws.get_throws(self.anna.id)["balance"], 30)
        self.assertEqual(len(self.bot.messages), sent)

    def test_referral_rules(self):
        code = self.game.throws.referral_code(self.anna.id)
        # Own link: nothing happens.
        self.assertEqual(self.call("session.get", token=self.init_data(111, f"ref_{code}", "Anna"))["r"]["invited_by"], "")
        # A player with the private chat: friends, but no bonus (as /start ref_).
        self.assertEqual(self.call("session.get", token=self.init_data(222, f"ref_{code}", "Boris"))["r"]["invited_by"], "Anna")
        self.assertEqual(self.game.throws.get_throws(self.anna.id)["balance"], 20)
        # Unknown code and other start parameters.
        self.assertEqual(self.call("session.get", token=self.init_data(start_param="ref_zzzzzzzz"))["r"]["invited_by"], "")
        self.assertEqual(self.call("session.get", token=self.init_data(start_param="g_rubber"))["r"]["invited_by"], "")

    def test_invite_url(self):
        code = self.game.throws.referral_code(self.anna.id)
        self.assertEqual(self.call("invite.get")["r"]["url"], f"https://t.me/rubber_bot/rubber?startapp=ref_{code}")

    def test_share_prepare(self):
        code = self.game.throws.referral_code(self.anna.id)
        response = self.call("share.prepare", {"kind": "score", "score": 1234})["r"]
        self.assertEqual(response["id"], "prep1")
        self.assertEqual(response["expires"], T0 + 3600)
        self.assertEqual(response["url"], f"https://t.me/rubber_bot/rubber?startapp=ref_{code}")
        self.assertIn("1234", response["text"])
        prepared = self.bot.prepared[-1]
        self.assertEqual(prepared["user_id"], 111)
        self.assertTrue(prepared["allow_group_chats"])
        result = prepared["result"]
        self.assertEqual(result.mpeg4_url, "https://game.example/rubber/share.mp4")
        self.assertEqual(result.reply_markup.inline_keyboard[0][0].url, response["url"])

        invite = self.call("share.prepare", {})["r"]
        self.assertEqual(invite["url"], response["url"])
        self.assertEqual(self.call("share.prepare", {"kind": "score"})["e"], "bad_params")
        self.assertEqual(self.call("share.prepare", {"kind": "gif"})["e"], "bad_params")
        self.assertEqual(self.call("share.prepare", {"kind": "score", "score": True})["e"], "bad_params")

        from aiogram.exceptions import TelegramBadRequest
        self.bot.prepare_error = TelegramBadRequest(method=None, message="Bad Request: USER_ID_INVALID")
        self.assertEqual(self.call("share.prepare", {})["e"], "telegram_unavailable")

    def test_share_prepare_text_card(self):
        from data.game_config import GameConfig
        GameConfig.app_config["application"]["mini_app"] = {"enabled": True}
        self.call("share.prepare", {})
        result = self.bot.prepared[-1]["result"]
        self.assertEqual(result.type, "article")
        self.assertTrue(result.reply_markup.inline_keyboard[0][0].url.startswith("https://t.me/rubber_bot?startapp=ref_"))


if __name__ == "__main__":
    unittest.main()
