"""Throw balance, attempts, ledger, weekly scores, friends, referrals, game shares and daily rewards.

The contract is described in docs/API.md (sections 3.1, 3.2 and 8). The module uses
only the standard library so it can be tested without aiogram.

All user ids here are internal ``users.id`` values, not Telegram ids.
Every write runs in one ``BEGIN IMMEDIATE`` transaction, so concurrent sessions of
one account change the balance atomically.
"""

import json
import os
import re
import secrets
import sqlite3
import string
import time
from contextlib import contextmanager
from datetime import datetime, timezone

DAY_SECONDS = 24 * 60 * 60
# Stable product ID used by Unity and existing invoices. The amount comes from PROMO.
PROMO_ID = "welcome_10"
PROMO = {"count": 20, "stars": 1}
WEEK_SECONDS = 7 * DAY_SECONDS
# 1970-01-01 was a Thursday; the first Monday 00:00 UTC is 1970-01-05.
FIRST_MONDAY = 4 * DAY_SECONDS
ATTEMPT_TTL_SECONDS = 7 * DAY_SECONDS

ATTEMPT_ID_RE = re.compile(r"^[0-9a-f]{32}$")
REFERRAL_CODE_RE = re.compile(r"^[0-9a-z]{4,32}$")
REFERRAL_CODE_LENGTH = 8
REFERRAL_ALPHABET = string.ascii_lowercase + string.digits

REASON_START = "start"
REASON_ATTEMPT = "attempt"
REASON_BOOSTER = "booster"
REASON_INVITE = "invite"
REASON_DAILY = "daily"
REASON_PURCHASE = "purchase"

STATUS_OPEN = "open"
STATUS_FINISHED = "finished"

# Game economy (start balance, regeneration, all bonuses) lives in data/share_config.json,
# committed to the repository and identical on every server. Server configs cannot override it.
SHARE_CONFIG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "share_config.json")
SHARED_KEYS = (
    "start_balance",
    "regen_cap",
    "regen_interval_seconds",
    "booster_bonus",
    "booster_limit_per_attempt",
    "invite_bonus",
    # How many players can become friends of the sharer through one shared game message.
    "share_friends_limit",
    "daily_base",
    "daily_per_friend",
    "daily_max_friends",
)


def load_share_config(path=SHARE_CONFIG_PATH):
    """The "throws" section of share_config.json; fails when the file or a key is missing."""
    with open(path, "r", encoding="utf-8") as f:
        section = json.load(f)["throws"]
    missing = [key for key in SHARED_KEYS if key not in section]
    if missing:
        raise KeyError(f"{path}: missing throws keys {missing}")
    return {key: int(section[key]) for key in SHARED_KEYS}


SHARE_CONFIG = load_share_config()

DEFAULTS = {
    **SHARE_CONFIG,
    # The bot messages the player when regeneration restores the balance to regen_cap.
    "regen_notify": True,
    "require_attempts": True,
    "invite_text": "Сыграем в Rubber?",
    "products": {
        "throws_5": {"count": 5, "stars": 5, "enabled": True},
        # Bought by released Unity clients (ThrowsService.Product); not shown in the bot shop.
        "throws_10": {"count": 10, "stars": 5, "enabled": True},
        "throws_20": {"count": 20, "stars": 10, "enabled": True},
        "throws_50": {"count": 50, "stars": 25, "enabled": True},
    },
    # Products shown as buttons in the bot shop, in this order.
    "bot_shop": ["throws_5", "throws_20", "throws_50"],
}


class ThrowsError(Exception):
    """Business error; ``code`` is the API error code from docs/API.md section 4."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def week_start(now):
    now = int(now)
    return now - (now - FIRST_MONDAY) % WEEK_SECONDS


def day_start(now):
    now = int(now)
    return now - now % DAY_SECONDS


def day_key(now):
    return datetime.fromtimestamp(day_start(now), tz=timezone.utc).strftime("%Y-%m-%d")


class ThrowsConfig:
    def __init__(self, data=None):
        data = data if isinstance(data, dict) else {}

        def number(key, minimum):
            try:
                value = int(data.get(key, DEFAULTS[key]))
            except (TypeError, ValueError):
                value = DEFAULTS[key]
            return max(minimum, value)

        self.start_balance = number("start_balance", 0)
        self.regen_cap = number("regen_cap", 0)
        self.regen_interval = number("regen_interval_seconds", 1)
        self.booster_bonus = number("booster_bonus", 0)
        self.booster_limit = number("booster_limit_per_attempt", 0)
        self.invite_bonus = number("invite_bonus", 0)
        self.share_friends_limit = number("share_friends_limit", 0)
        self.daily_base = number("daily_base", 0)
        self.daily_per_friend = number("daily_per_friend", 0)
        self.daily_max_friends = number("daily_max_friends", 0)
        self.regen_notify = bool(data.get("regen_notify", DEFAULTS["regen_notify"]))
        self.require_attempts = bool(data.get("require_attempts", DEFAULTS["require_attempts"]))
        self.invite_text = str(data.get("invite_text", DEFAULTS["invite_text"]))

        products = data.get("products", DEFAULTS["products"])
        self.products = {}
        if isinstance(products, dict):
            for product_id, product in products.items():
                if not isinstance(product, dict):
                    continue
                try:
                    count = int(product.get("count", 0))
                    stars = int(product.get("stars", 0))
                except (TypeError, ValueError):
                    continue
                if count > 0 and stars > 0:
                    self.products[str(product_id)] = {
                        "count": count,
                        "stars": stars,
                        "enabled": bool(product.get("enabled", True)),
                    }

        bot_shop = data.get("bot_shop", DEFAULTS["bot_shop"])
        self.bot_shop = [str(item) for item in bot_shop] if isinstance(bot_shop, list) else list(DEFAULTS["bot_shop"])

    def shop_products(self):
        """Enabled bot shop products in display order: list of (product_id, product)."""
        return [(product_id, self.product(product_id)) for product_id in self.bot_shop if self.product(product_id)]

    def product(self, product_id):
        """Returns an enabled product or None."""
        product = self.products.get(product_id)
        if product and product["enabled"]:
            return product
        return None


SCHEMA = (
    """CREATE TABLE IF NOT EXISTS daily_reminders (
        user_id INTEGER PRIMARY KEY, day TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS record_notices (
        user_id INTEGER PRIMARY KEY, best INTEGER NOT NULL,
        friend_id INTEGER NOT NULL, pending INTEGER NOT NULL DEFAULT 1
    )""",
    "CREATE INDEX IF NOT EXISTS pending_records ON record_notices(user_id) WHERE pending = 1",
    """CREATE TABLE IF NOT EXISTS welcome_offers (
        user_id INTEGER PRIMARY KEY,
        first_sid TEXT NOT NULL,
        expires_at INTEGER NOT NULL DEFAULT 0,
        reserved_until INTEGER NOT NULL DEFAULT 0,
        paid INTEGER NOT NULL DEFAULT 0
    )""",
    """CREATE TABLE IF NOT EXISTS throw_wallets (
        user_id INTEGER PRIMARY KEY,
        balance INTEGER NOT NULL,
        regen_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        restore_notify INTEGER NOT NULL DEFAULT 0
    )""",
    """CREATE TABLE IF NOT EXISTS throw_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        delta INTEGER NOT NULL,
        reason TEXT NOT NULL,
        ref TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        UNIQUE (user_id, reason, ref)
    )""",
    # A Telegram charge is credited once, whichever account it reaches.
    """CREATE UNIQUE INDEX IF NOT EXISTS throw_ledger_purchase_ref
        ON throw_ledger (ref) WHERE reason = 'purchase'""",
    """CREATE TABLE IF NOT EXISTS attempts (
        attempt_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        boosters INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        finished_at INTEGER NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS attempts_user ON attempts (user_id, created_at)",
    """CREATE TABLE IF NOT EXISTS run_flags (
        attempt_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, month TEXT NOT NULL,
        reason TEXT NOT NULL, submitted INTEGER NOT NULL, created_at INTEGER NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS flags_month ON run_flags(month, user_id)",
    """CREATE TABLE IF NOT EXISTS run_bans (
        user_id INTEGER PRIMARY KEY, month TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS weekly_scores (
        user_id INTEGER NOT NULL,
        week_start INTEGER NOT NULL,
        best INTEGER NOT NULL,
        PRIMARY KEY (user_id, week_start)
    )""",
    """CREATE TABLE IF NOT EXISTS referral_codes (
        user_id INTEGER PRIMARY KEY,
        code TEXT NOT NULL UNIQUE
    )""",
    """CREATE TABLE IF NOT EXISTS referrals (
        invitee_id INTEGER PRIMARY KEY,
        inviter_id INTEGER NOT NULL,
        invitee_external_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS referrals_inviter ON referrals (inviter_id)",
    "CREATE INDEX IF NOT EXISTS referrals_external ON referrals (invitee_external_id)",
    # Game messages a player sent through inline mode (chosen_inline_result), see docs/API.md 3.2.
    """CREATE TABLE IF NOT EXISTS game_shares (
        inline_message_id TEXT PRIMARY KEY,
        sharer_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    )""",
    # Players who pressed Play on a shared game message; each row is a friendship with the sharer.
    """CREATE TABLE IF NOT EXISTS game_share_joins (
        inline_message_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        sharer_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (inline_message_id, user_id)
    )""",
    "CREATE INDEX IF NOT EXISTS game_share_joins_user ON game_share_joins (user_id)",
    "CREATE INDEX IF NOT EXISTS game_share_joins_sharer ON game_share_joins (sharer_id)",
    # Best score of a player in a chat for Mini App launches (chat_instance of initData): replaces the
    # Telegram score table of a game message (setGameScore), see docs/API.md leaderboard.get.
    """CREATE TABLE IF NOT EXISTS chat_scores (
        chat_instance TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        best INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_instance, user_id)
    )""",
    # The first sharer of a player without a private chat with the bot; credited on the first bot start.
    """CREATE TABLE IF NOT EXISTS pending_referrals (
        invitee_id INTEGER PRIMARY KEY,
        inviter_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    )""",
    # Friendships removed by a player: the pair stays hidden in every friendship source until the remover
    # brings it back ("Not friends" list, the removed friend's invite link or an accepted request), see docs/API.md 3.2.
    # requested_at: the removed player asked to be friends again and the remover has not answered (0 = no request).
    # declined: the remover declined a request; new requests are not sent until the remover lifts the removal.
    """CREATE TABLE IF NOT EXISTS friend_removals (
        remover_id INTEGER NOT NULL,
        removed_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        requested_at INTEGER NOT NULL DEFAULT 0,
        declined INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (remover_id, removed_id)
    )""",
    "CREATE INDEX IF NOT EXISTS friend_removals_removed ON friend_removals (removed_id)",
    """CREATE TABLE IF NOT EXISTS bot_activity (
        user_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        PRIMARY KEY (user_id, day)
    )""",
    "CREATE INDEX IF NOT EXISTS bot_activity_day ON bot_activity (day)",
)


class ThrowsService:
    def __init__(self, db_name, config=None, clock=None):
        self.db_name = db_name
        self.config = config if isinstance(config, ThrowsConfig) else ThrowsConfig(config)
        self.clock = clock or time.time
        self.init_tables()

    # ------------------------------------------------------------------ storage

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
            if self._table_exists(conn, "info"):
                conn.execute("""CREATE INDEX IF NOT EXISTS registration_minute
                                ON info ((CAST(create_time AS INTEGER) % 86400) / 60)
                                WHERE table_name = 'users'""")
            # Databases created before the restore notification have no restore_notify column.
            columns = {row[1] for row in conn.execute("PRAGMA table_info(throw_wallets)").fetchall()}
            if "restore_notify" not in columns:
                conn.execute("ALTER TABLE throw_wallets ADD COLUMN restore_notify INTEGER NOT NULL DEFAULT 0")
            # Databases created before friend requests have no requested_at and declined columns.
            columns = {row[1] for row in conn.execute("PRAGMA table_info(friend_removals)").fetchall()}
            for column in ("requested_at", "declined"):
                if column not in columns:
                    conn.execute(f"ALTER TABLE friend_removals ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0")

    # ------------------------------------------------------------------ wallet

    def _regen(self, balance, regen_at, now):
        cap = self.config.regen_cap
        interval = self.config.regen_interval
        if balance >= cap:
            return balance, 0
        if regen_at <= 0:
            return balance, now + interval
        if regen_at <= now:
            steps = min(cap - balance, (now - regen_at) // interval + 1)
            balance += steps
            regen_at += steps * interval
            if balance >= cap:
                regen_at = 0
        return balance, regen_at

    def _wallet(self, conn, user_id, now):
        """Loads the wallet inside a transaction, creating it and applying regen."""
        row = conn.execute("SELECT balance, regen_at FROM throw_wallets WHERE user_id = ?", (user_id,)).fetchone()
        if row is None:
            balance, regen_at = self._regen(self.config.start_balance, 0, now)
            conn.execute(
                "INSERT INTO throw_wallets (user_id, balance, regen_at, created_at) VALUES (?, ?, ?, ?)",
                (user_id, balance, regen_at, now),
            )
            conn.execute(
                "INSERT OR IGNORE INTO throw_ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, ?, '', ?)",
                (user_id, self.config.start_balance, REASON_START, now),
            )
            return balance, regen_at

        balance, regen_at = self._regen(row[0], row[1], now)
        if (balance, regen_at) != (row[0], row[1]):
            conn.execute("UPDATE throw_wallets SET balance = ?, regen_at = ? WHERE user_id = ?", (balance, regen_at, user_id))
        return balance, regen_at

    def _change(self, conn, user_id, delta, reason, ref, now):
        """Applies one idempotent ledger entry. Returns (applied, balance, regen_at).

        Raises ThrowsError("no_throws") for a debit the balance cannot cover.
        """
        balance, regen_at = self._wallet(conn, user_id, now)
        exists = conn.execute(
            "SELECT 1 FROM throw_ledger WHERE user_id = ? AND reason = ? AND ref = ?",
            (user_id, reason, ref),
        ).fetchone()
        if exists:
            return False, balance, regen_at
        if reason == REASON_PURCHASE and conn.execute(
                "SELECT 1 FROM throw_ledger WHERE reason = ? AND ref = ?", (reason, ref)).fetchone():
            return False, balance, regen_at
        if balance + delta < 0:
            raise ThrowsError("no_throws")

        conn.execute(
            "INSERT INTO throw_ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, ?, ?, ?)",
            (user_id, delta, reason, ref, now),
        )
        balance += delta
        if balance >= self.config.regen_cap:
            regen_at = 0
        elif regen_at <= 0:
            # Dropped below the cap now (for example 10 -> 9): start a full interval.
            regen_at = now + self.config.regen_interval
        # restore_notify: 1 after a debit below the cap, so the bot reports the restored balance once
        # regeneration reaches the cap; a credit that reaches the cap itself (purchase, bonus) clears it.
        if balance >= self.config.regen_cap:
            notify = "0"
        elif delta < 0:
            notify = "1"
        else:
            notify = "restore_notify"
        conn.execute(
            f"UPDATE throw_wallets SET balance = ?, regen_at = ?, restore_notify = {notify} WHERE user_id = ?",
            (balance, regen_at, user_id))
        return True, balance, regen_at

    def _view(self, balance, regen_at, now):
        next_in = max(0, regen_at - now) if balance < self.config.regen_cap and regen_at > 0 else 0
        return {
            "balance": balance,
            "regen_cap": self.config.regen_cap,
            "regen_interval": self.config.regen_interval,
            "next_in": next_in,
        }

    def get_throws(self, user_id):
        now = self.now()
        with self._transaction() as conn:
            balance, regen_at = self._wallet(conn, user_id, now)
        return self._view(balance, regen_at, now)

    def take_restored(self, limit=100):
        """Wallets that regeneration restored to regen_cap after a throw, for the bot's notification.

        Applies the regeneration, clears the flag and returns [(user_id, balance)]; each restore is
        returned once. Returns [] when regen_notify is off (flags are still cleared).
        """
        now = self.now()
        cap = self.config.regen_cap
        interval = self.config.regen_interval
        restored = []
        with self._transaction() as conn:
            # Full when the balance already reached the cap (regen applied on a read) or when the
            # remaining cap - balance throws are due: the first at regen_at, then one per interval.
            rows = conn.execute(
                """SELECT user_id FROM throw_wallets
                   WHERE restore_notify = 1
                     AND (balance >= ? OR (regen_at > 0 AND regen_at + (? - balance - 1) * ? <= ?))
                   ORDER BY user_id LIMIT ?""",
                (cap, cap, interval, now, limit),
            ).fetchall()
            for (user_id,) in rows:
                balance, _regen_at = self._wallet(conn, user_id, now)
                conn.execute("UPDATE throw_wallets SET restore_notify = 0 WHERE user_id = ?", (user_id,))
                if balance >= cap:
                    restored.append((user_id, balance))
        return restored if self.config.regen_notify else []

    def credit(self, user_id, amount, reason, ref):
        """Generic idempotent credit. Returns (applied, throws view)."""
        now = self.now()
        with self._transaction() as conn:
            applied, balance, regen_at = self._change(conn, user_id, amount, reason, str(ref), now)
        return applied, self._view(balance, regen_at, now)

    def welcome_offer(self, user_id, sid=None):
        """Only session.get with a new launch id can start the one-day window."""
        regular = self.config.product("throws_20")
        if not regular or regular["count"] != PROMO["count"] or regular["stars"] <= PROMO["stars"]:
            return None
        with (self._transaction() if sid else self._read()) as conn:
            now = self.now()
            if sid:
                conn.execute("""INSERT INTO welcome_offers(user_id, first_sid) VALUES (?, ?)
                                ON CONFLICT(user_id) DO UPDATE SET expires_at = ?
                                WHERE first_sid != excluded.first_sid AND expires_at = 0""",
                             (user_id, sid, now + DAY_SECONDS))
            row = conn.execute("SELECT expires_at FROM welcome_offers WHERE user_id = ? AND paid = 0",
                               (user_id,)).fetchone()
            if row and row[0] > now:
                return {"product": PROMO_ID, **PROMO, "regular_stars": regular["stars"], "remaining": row[0] - now}
        return None

    def reserve_welcome_offer(self, user_id):
        # Serialize competing Telegram checkouts. An abandoned checkout must eventually release the offer.
        with self._transaction() as conn:
            now = self.now()
            return conn.execute("""UPDATE welcome_offers SET reserved_until = ?
                                   WHERE user_id = ? AND paid = 0 AND expires_at > ? AND reserved_until <= ?""",
                                (now + 300, user_id, now, now)).rowcount == 1

    def credit_purchase(self, user_id, charge_id, count, welcome=False):
        """Credits a paid product once per Telegram charge id."""
        if not charge_id:
            raise ValueError("charge_id is required")
        now = self.now()
        with self._transaction() as conn:
            applied, balance, regen_at = self._change(conn, user_id, count, REASON_PURCHASE, charge_id, now)
            if welcome and applied:
                conn.execute("UPDATE welcome_offers SET paid = 1 WHERE user_id = ?", (user_id,))
        return applied, self._view(balance, regen_at, now)

    # ------------------------------------------------------------------ attempts

    @staticmethod
    def valid_attempt_id(attempt_id):
        return type(attempt_id) is str and ATTEMPT_ID_RE.fullmatch(attempt_id) is not None

    def _attempt(self, conn, user_id, attempt_id, now):
        row = conn.execute(
            "SELECT user_id, status, score, boosters, created_at FROM attempts WHERE attempt_id = ?",
            (attempt_id,),
        ).fetchone()
        if row is None or row[0] != user_id or row[4] < now - ATTEMPT_TTL_SECONDS:
            raise ThrowsError("attempt_not_found")
        return {"status": row[1], "score": row[2], "boosters": row[3], "created": row[4]}

    @staticmethod
    def _banned(conn, user_id, now):
        return bool(conn.execute("SELECT 1 FROM run_bans WHERE user_id=? AND month=?",
                                 (user_id, day_key(now)[:7])).fetchone())

    def has_ban(self, user_id):
        with self._transaction() as conn:
            return self._banned(conn, user_id, self.now())

    def flagged_players(self, offset=0):
        with self._transaction() as conn:
            return conn.execute("""
                SELECT u.external_id, COUNT(*), GROUP_CONCAT(DISTINCT f.reason), b.user_id IS NOT NULL
                FROM run_flags f JOIN users u ON u.id=f.user_id
                LEFT JOIN run_bans b ON b.user_id=f.user_id AND b.month=f.month
                WHERE f.month=? GROUP BY f.user_id ORDER BY COUNT(*) DESC, f.user_id LIMIT 20 OFFSET ?
            """, (day_key(self.now())[:7], offset)).fetchall()

    def moderate(self, external_id, ban):
        with self._transaction() as conn:
            month = day_key(self.now())[:7]
            if not ban:
                return bool(conn.execute("""DELETE FROM run_bans WHERE month=? AND user_id IN
                    (SELECT id FROM users WHERE external_id=?)""", (month, external_id)).rowcount)
            return bool(conn.execute("""INSERT OR REPLACE INTO run_bans(user_id, month)
                SELECT f.user_id, f.month FROM run_flags f JOIN users u ON u.id=f.user_id
                WHERE u.external_id=? AND f.month=? GROUP BY f.user_id HAVING COUNT(*) > 3""",
                (external_id, month)).rowcount)

    def start_attempt(self, user_id, attempt_id):
        if not self.valid_attempt_id(attempt_id):
            raise ThrowsError("bad_attempt")
        now = self.now()
        with self._transaction() as conn:
            row = conn.execute("SELECT user_id FROM attempts WHERE attempt_id = ?", (attempt_id,)).fetchone()
            if row is not None:
                if row[0] != user_id:
                    raise ThrowsError("bad_attempt")
                balance, regen_at = self._wallet(conn, user_id, now)
            else:
                _applied, balance, regen_at = self._change(conn, user_id, -1, REASON_ATTEMPT, attempt_id, now)
                conn.execute(
                    "INSERT INTO attempts (attempt_id, user_id, status, created_at) VALUES (?, ?, ?, ?)",
                    (attempt_id, user_id, STATUS_OPEN, now),
                )
        return self._view(balance, regen_at, now)

    def booster(self, user_id, attempt_id, index):
        """Returns (credited, throws view)."""
        if not self.valid_attempt_id(attempt_id):
            raise ThrowsError("bad_attempt")
        now = self.now()
        with self._transaction() as conn:
            attempt = self._attempt(conn, user_id, attempt_id, now)
            if attempt["status"] == STATUS_FINISHED:
                raise ThrowsError("attempt_finished")
            if index >= self.config.booster_limit:
                raise ThrowsError("booster_limit")
            if index > attempt["boosters"]:
                raise ThrowsError("bad_params")
            if index == attempt["boosters"]:
                # Group by launch time so flushing an offline queue does not create a burst.
                started = attempt["created"]
                recent = conn.execute("""SELECT COALESCE(SUM(boosters),0) FROM attempts
                    WHERE user_id=? AND created_at BETWEEN ? AND ?""",
                    (user_id, started - 59, started + 59)).fetchone()[0]
                if recent >= 10 or self._banned(conn, user_id, now):
                    raise ThrowsError("booster_limit")
            applied, balance, regen_at = self._change(
                conn, user_id, self.config.booster_bonus, REASON_BOOSTER, f"{attempt_id}:{index}", now)
            if applied:
                conn.execute("UPDATE attempts SET boosters = boosters + 1 WHERE attempt_id = ?", (attempt_id,))
        return applied, self._view(balance, regen_at, now)

    def submit_score(self, user_id, score):
        """Legacy score.submit shares the same transaction and notifications as attempts."""
        with self._transaction() as conn:
            updated = self._update_best(conn, user_id, score)
            row = conn.execute("SELECT scores FROM users WHERE id = ?", (user_id,)).fetchone()
            return (row[0] if row else None), updated

    def _update_best(self, conn, user_id, score):
        row = conn.execute("SELECT COALESCE(scores, 0) FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row or score <= row[0]:
            return False
        previous = row[0]
        conn.execute("UPDATE users SET scores = ? WHERE id = ?", (score, user_id))
        conn.execute("DELETE FROM record_notices WHERE user_id = ?", (user_id,))
        # Only a crossing counts. Further improvements while already ahead are silent.
        for friend_id in self._friend_ids(conn, user_id):
            conn.execute(
                """INSERT OR IGNORE INTO record_notices (user_id, best, friend_id)
                   SELECT id, scores, ? FROM users
                   WHERE id = ? AND bot = 0 AND chat_id > 0 AND chat_id = external_id
                     AND scores > 0 AND scores >= ? AND scores < ?""",
                (user_id, friend_id, previous, score),
            )
        return True

    def take_record_notice(self):
        """Reserve one notice before sending, skipping obsolete friendships and scores."""
        with self._transaction() as conn:
            while True:
                row = conn.execute(
                    """SELECT n.user_id, n.friend_id, n.best, f.scores
                       FROM record_notices n LEFT JOIN users f ON f.id = n.friend_id
                       WHERE n.pending = 1 LIMIT 1"""
                ).fetchone()
                if not row:
                    return None
                user_id, friend_id, best, score = row
                if score and score > best and friend_id in self._friend_ids(conn, user_id):
                    conn.execute("UPDATE record_notices SET pending = 0 WHERE user_id = ?", (user_id,))
                    return row
                conn.execute("DELETE FROM record_notices WHERE user_id = ?", (user_id,))

    def finish_attempt(self, user_id, attempt_id, score, cheat=""):
        """Stores the attempt result once.

        Returns dict(score=stored score, best=all-time best, week_best=current week best,
        best_updated=bool, finished_now=bool, cheat=first violation reason or empty string).
        """
        if not self.valid_attempt_id(attempt_id):
            raise ThrowsError("bad_attempt")
        now = self.now()
        current_week = week_start(now)
        best_updated = False
        with self._transaction() as conn:
            attempt = self._attempt(conn, user_id, attempt_id, now)
            finished_now = attempt["status"] != STATUS_FINISHED
            if finished_now:
                # Server seconds are rounded and start can precede launch. Allow a generous burst.
                elapsed = max(0, now - attempt["created"])
                reason = cheat or ("rate" if score > 3000 + 1000 * elapsed else "")
                if reason:
                    conn.execute("INSERT INTO run_flags VALUES (?,?,?,?,?,?)",
                                 (attempt_id, user_id, day_key(now)[:7], reason, score, now))
                if reason or self._banned(conn, user_id, now):
                    score = 0
                conn.execute(
                    "UPDATE attempts SET status = ?, score = ?, finished_at = ? WHERE attempt_id = ?",
                    (STATUS_FINISHED, score, now, attempt_id),
                )
                if score > 0:
                    best_updated = self._update_best(conn, user_id, score)
                    conn.execute(
                        """INSERT INTO weekly_scores (user_id, week_start, best) VALUES (?, ?, ?)
                           ON CONFLICT (user_id, week_start) DO UPDATE SET best = MAX(best, excluded.best)""",
                        (user_id, current_week, score),
                    )
            else:
                score = attempt["score"]
                flag = conn.execute("SELECT reason FROM run_flags WHERE attempt_id=?", (attempt_id,)).fetchone()
                reason = flag[0] if flag else ""
            row = conn.execute("SELECT COALESCE(scores, 0) FROM users WHERE id = ?", (user_id,)).fetchone()
            best = row[0] if row else 0
            week_best = self._week_best(conn, user_id, current_week)
        return {
            "score": score,
            "best": best,
            "week_best": week_best,
            "best_updated": best_updated,
            "finished_now": finished_now,
            "cheat": reason,
        }

    @staticmethod
    def _week_best(conn, user_id, week):
        row = conn.execute(
            "SELECT best FROM weekly_scores WHERE user_id = ? AND week_start = ?", (user_id, week)).fetchone()
        return row[0] if row else 0

    def week_best(self, user_id):
        with self._read() as conn:
            return self._week_best(conn, user_id, week_start(self.now()))

    # ------------------------------------------------------------------ friends

    @staticmethod
    def _friend_ids(conn, user_id):
        rows = conn.execute(
            """SELECT user_to_follow_id FROM user_followers WHERE user_id = ?
               UNION SELECT user_id FROM user_followers WHERE user_to_follow_id = ?
               UNION SELECT inviter_id FROM referrals WHERE invitee_id = ?
               UNION SELECT invitee_id FROM referrals WHERE inviter_id = ?
               UNION SELECT sharer_id FROM game_share_joins WHERE user_id = ?
               UNION SELECT user_id FROM game_share_joins WHERE sharer_id = ?""",
            (user_id, user_id, user_id, user_id, user_id, user_id),
        ).fetchall()
        removed = ThrowsService._removed_ids(conn, user_id)
        return sorted({row[0] for row in rows if row[0] is not None and row[0] != user_id and row[0] not in removed})

    @staticmethod
    def _removed_ids(conn, user_id):
        """Players in a removed friendship with user_id, whoever removed it."""
        rows = conn.execute(
            """SELECT removed_id FROM friend_removals WHERE remover_id = ?
               UNION SELECT remover_id FROM friend_removals WHERE removed_id = ?""",
            (user_id, user_id),
        ).fetchall()
        return {row[0] for row in rows}

    @staticmethod
    def _blocked(conn, user_id, other_id):
        return conn.execute(
            """SELECT 1 FROM friend_removals
               WHERE (remover_id = ? AND removed_id = ?) OR (remover_id = ? AND removed_id = ?)""",
            (user_id, other_id, other_id, user_id),
        ).fetchone() is not None

    def friendship_blocked(self, user_id, other_id):
        """True when one of the players removed the other from friends and the removal is not lifted."""
        with self._read() as conn:
            return self._blocked(conn, user_id, other_id)

    def friendship_blocked_by(self, remover_id, removed_id):
        """True when remover_id removed removed_id from friends and the removal is not lifted."""
        with self._read() as conn:
            return conn.execute("SELECT 1 FROM friend_removals WHERE remover_id = ? AND removed_id = ?",
                                (remover_id, removed_id)).fetchone() is not None

    def remove_friend(self, user_id, friend_id):
        """Removes the friendship for both players. Returns False when they are not friends.

        The follower rows are deleted. Referral and shared-game rows stay (they keep the invite bonus
        and the share limit counted once) and are hidden by friend_removals. A pending inviter between
        the two is dropped, so the first bot start credits nothing for a removed friend.
        """
        if friend_id == user_id:
            return False
        with self._transaction() as conn:
            if not self._table_exists(conn, "user_followers") or friend_id not in self._friend_ids(conn, user_id):
                return False
            conn.execute(
                """DELETE FROM user_followers
                   WHERE (user_id = ? AND user_to_follow_id = ?) OR (user_id = ? AND user_to_follow_id = ?)""",
                (user_id, friend_id, friend_id, user_id),
            )
            conn.execute(
                """DELETE FROM pending_referrals
                   WHERE (invitee_id = ? AND inviter_id = ?) OR (invitee_id = ? AND inviter_id = ?)""",
                (user_id, friend_id, friend_id, user_id),
            )
            conn.execute(
                """DELETE FROM record_notices WHERE pending = 1 AND
                   ((user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?))""",
                (user_id, friend_id, friend_id, user_id),
            )
            conn.execute(
                "INSERT OR REPLACE INTO friend_removals (remover_id, removed_id, created_at) VALUES (?, ?, ?)",
                (user_id, friend_id, self.now()),
            )
        return True

    def restore_removed_friend(self, remover_id, removed_id, include_declined=False):
        """Lifts the removal by the remover. Returns True if lifted.

        The removed friend's invite link lifts it only when no request was declined; a declined request
        is lifted only in the "Not friends" list (include_declined=True)."""
        with self._transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM friend_removals WHERE remover_id = ? AND removed_id = ? AND (declined = 0 OR ?)",
                (remover_id, removed_id, 1 if include_declined else 0))
            return cursor.rowcount > 0

    def removed_friends(self, remover_id):
        """[(removed_id, state)] removed by the player, newest first. state: "request" (waiting for an
        answer), "declined" or "removed"."""
        with self._read() as conn:
            rows = conn.execute(
                """SELECT removed_id, requested_at, declined FROM friend_removals
                   WHERE remover_id = ? ORDER BY created_at DESC, removed_id""",
                (remover_id,),
            ).fetchall()
        return [(row[0], "declined" if row[2] else "request" if row[1] else "removed") for row in rows]

    def request_friendship(self, requester_id, remover_id):
        """The removed player asks the remover to be friends again.

        Returns "requested" (new request: notify the remover), "pending" (already asked, no answer yet),
        "declined" (the remover declined, nothing is sent) or None (the remover did not remove the requester).
        """
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT requested_at, declined FROM friend_removals WHERE remover_id = ? AND removed_id = ?",
                (remover_id, requester_id),
            ).fetchone()
            if row is None:
                return None
            if row[1]:
                return "declined"
            if row[0]:
                return "pending"
            conn.execute("UPDATE friend_removals SET requested_at = ? WHERE remover_id = ? AND removed_id = ?",
                         (self.now(), remover_id, requester_id))
            return "requested"

    def cancel_friend_request(self, remover_id, requester_id):
        """Forgets an unanswered request, e.g. when the message to the remover was not delivered."""
        with self._transaction() as conn:
            conn.execute("""UPDATE friend_removals SET requested_at = 0
                            WHERE remover_id = ? AND removed_id = ? AND declined = 0""", (remover_id, requester_id))

    def accept_friend_request(self, remover_id, requester_id):
        """Accept in the request message: lifts the removal. Returns False when there is no open request."""
        with self._transaction() as conn:
            cursor = conn.execute(
                """DELETE FROM friend_removals
                   WHERE remover_id = ? AND removed_id = ? AND requested_at > 0 AND declined = 0""",
                (remover_id, requester_id),
            )
            return cursor.rowcount > 0

    def decline_friend_request(self, remover_id, requester_id):
        """Decline in the request message: the removal stays and later requests are not sent.
        Only the remover lifts it, in the "Not friends" list. Returns False when there is no open request."""
        with self._transaction() as conn:
            cursor = conn.execute(
                """UPDATE friend_removals SET declined = 1, requested_at = 0
                   WHERE remover_id = ? AND removed_id = ? AND requested_at > 0 AND declined = 0""",
                (remover_id, requester_id),
            )
            return cursor.rowcount > 0

    def friend_ids(self, user_id):
        with self._read() as conn:
            if not self._table_exists(conn, "user_followers"):
                return []
            return self._friend_ids(conn, user_id)

    @staticmethod
    def _table_exists(conn, name):
        return conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None

    def friends_week(self, user_id):
        """Weekly rating for the player and friends.

        Returns (week_start, week_ends_in, rows); each row is
        dict(user_id, name, username, external_id, score), sorted by score desc, then user id.
        The player is always present; friends without a positive weekly score are skipped.
        """
        now = self.now()
        week = week_start(now)
        with self._read() as conn:
            ids = self._friend_ids(conn, user_id) if self._table_exists(conn, "user_followers") else []
            ids = [user_id, *ids]
            placeholders = ",".join("?" * len(ids))
            rows = conn.execute(
                f"""SELECT u.id, u.name, u.username, u.external_id, COALESCE(w.best, 0)
                    FROM users u LEFT JOIN weekly_scores w ON w.user_id = u.id AND w.week_start = ?
                    WHERE u.id IN ({placeholders})""",
                (week, *ids),
            ).fetchall()
        result = [
            {"user_id": row[0], "name": row[1], "username": row[2], "external_id": row[3], "score": row[4]}
            for row in rows
            if row[0] == user_id or row[4] > 0
        ]
        result.sort(key=lambda item: (-item["score"], item["user_id"]))
        return week, week + WEEK_SECONDS - now, result

    # ------------------------------------------------------------------ chat scores

    def record_chat_score(self, chat_instance, user_id, score):
        """Keeps the best score of the player in the chat. Returns True when the best grew."""
        if not chat_instance or score <= 0:
            return False
        chat = str(chat_instance)[:64]
        with self._transaction() as conn:
            row = conn.execute("SELECT best FROM chat_scores WHERE chat_instance = ? AND user_id = ?",
                               (chat, user_id)).fetchone()
            if row and row[0] >= score:
                return False
            conn.execute(
                """INSERT INTO chat_scores (chat_instance, user_id, best, updated_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT (chat_instance, user_id) DO UPDATE SET best = excluded.best,
                   updated_at = excluded.updated_at""",
                (chat, user_id, score, self.now()),
            )
        return True

    def chat_top(self, chat_instance, limit=100):
        """Rows dict(user_id, name, username, external_id, score) of the chat, best first (ties by
        the earlier record, then user id)."""
        if not chat_instance:
            return []
        with self._read() as conn:
            rows = conn.execute(
                """SELECT u.id, u.name, u.username, u.external_id, c.best
                   FROM chat_scores c JOIN users u ON u.id = c.user_id
                   WHERE c.chat_instance = ?
                   ORDER BY c.best DESC, c.updated_at, u.id LIMIT ?""",
                (str(chat_instance)[:64], int(limit)),
            ).fetchall()
        return [{"user_id": r[0], "name": r[1], "username": r[2], "external_id": r[3], "score": r[4]} for r in rows]

    # ------------------------------------------------------------------ referrals

    def referral_code(self, user_id):
        with self._transaction() as conn:
            row = conn.execute("SELECT code FROM referral_codes WHERE user_id = ?", (user_id,)).fetchone()
            if row:
                return row[0]
            while True:
                code = "".join(secrets.choice(REFERRAL_ALPHABET) for _ in range(REFERRAL_CODE_LENGTH))
                try:
                    conn.execute("INSERT INTO referral_codes (user_id, code) VALUES (?, ?)", (user_id, code))
                    return code
                except sqlite3.IntegrityError:
                    continue

    def resolve_referral_code(self, code):
        if type(code) is not str or not REFERRAL_CODE_RE.fullmatch(code):
            return None
        with self._read() as conn:
            row = conn.execute("SELECT user_id FROM referral_codes WHERE code = ?", (code,)).fetchone()
        return row[0] if row else None

    def apply_referral(self, inviter_id, invitee_id, invitee_external_id, first_bot_start):
        """Stores the invite direction and credits the inviter once, on the invitee's first start
        of the private chat with the bot (a player may play shared games before that).

        Returns (bonus, inviter throws view or None). bonus is 0 when nothing was credited.
        """
        if not first_bot_start or inviter_id is None or inviter_id == invitee_id:
            return 0, None
        now = self.now()
        external = str(invitee_external_id or "")
        with self._transaction() as conn:
            if conn.execute("SELECT 1 FROM referrals WHERE invitee_id = ?", (invitee_id,)).fetchone():
                return 0, None
            # A deleted and re-registered Telegram account gets a new users.id; it is not new again.
            if external and conn.execute(
                    "SELECT 1 FROM referrals WHERE invitee_external_id = ?", (external,)).fetchone():
                return 0, None
            conn.execute(
                "INSERT INTO referrals (invitee_id, inviter_id, invitee_external_id, created_at) VALUES (?, ?, ?, ?)",
                (invitee_id, inviter_id, external, now),
            )
            applied, balance, regen_at = self._change(
                conn, inviter_id, self.config.invite_bonus, REASON_INVITE, str(invitee_id), now)
        if not applied:
            return 0, None
        return self.config.invite_bonus, self._view(balance, regen_at, now)

    def take_pending_referral(self, invitee_id):
        """Returns and forgets the inviter saved from a shared game message, or None."""
        with self._transaction() as conn:
            row = conn.execute("SELECT inviter_id FROM pending_referrals WHERE invitee_id = ?", (invitee_id,)).fetchone()
            if row:
                conn.execute("DELETE FROM pending_referrals WHERE invitee_id = ?", (invitee_id,))
        return row[0] if row else None

    # ------------------------------------------------------------------ game shares

    def record_share(self, inline_message_id, sharer_id):
        """Remembers who sent a game message through inline mode. The first record wins."""
        if not inline_message_id or not sharer_id:
            return
        with self._transaction() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO game_shares (inline_message_id, sharer_id, created_at) VALUES (?, ?, ?)",
                (str(inline_message_id), sharer_id, self.now()),
            )

    def join_share(self, inline_message_id, user_id, has_bot_chat):
        """Links a player who pressed Play on a shared game message with its sharer.

        Returns (sharer_id, new_friend): sharer_id is None when nothing was linked (unknown message,
        own message, repeated press, limit reached, removed friendship). new_friend is False when they were friends before.
        A player without a private chat with the bot also gets the sharer as a pending inviter.
        """
        if not inline_message_id or self.config.share_friends_limit <= 0:
            return None, False
        message_id = str(inline_message_id)
        now = self.now()
        with self._transaction() as conn:
            row = conn.execute("SELECT sharer_id FROM game_shares WHERE inline_message_id = ?", (message_id,)).fetchone()
            if not row or row[0] == user_id:
                return None, False
            sharer_id = row[0]
            # A removed friendship comes back only through the invite link, not through a shared game.
            if self._blocked(conn, user_id, sharer_id):
                return None, False
            if conn.execute("SELECT 1 FROM game_share_joins WHERE inline_message_id = ? AND user_id = ?",
                            (message_id, user_id)).fetchone():
                return None, False
            joined = conn.execute("SELECT COUNT(*) FROM game_share_joins WHERE inline_message_id = ?",
                                  (message_id,)).fetchone()[0]
            if joined >= self.config.share_friends_limit:
                return None, False
            friends = self._friend_ids(conn, user_id) if self._table_exists(conn, "user_followers") else []
            conn.execute(
                "INSERT INTO game_share_joins (inline_message_id, user_id, sharer_id, created_at) VALUES (?, ?, ?, ?)",
                (message_id, user_id, sharer_id, now),
            )
            if not has_bot_chat and not conn.execute(
                    "SELECT 1 FROM referrals WHERE invitee_id = ?", (user_id,)).fetchone():
                conn.execute(
                    "INSERT OR IGNORE INTO pending_referrals (invitee_id, inviter_id, created_at) VALUES (?, ?, ?)",
                    (user_id, sharer_id, now),
                )
        return sharer_id, sharer_id not in friends

    # ------------------------------------------------------------------ daily reward

    def record_activity(self, user_id, now=None):
        now = self.now() if now is None else int(now)
        with self._read() as conn:
            conn.execute("INSERT OR IGNORE INTO bot_activity (user_id, day) VALUES (?, ?)", (user_id, day_key(now)))

    def record_activity_external(self, external_id, now=None):
        """Records activity for a Telegram user id; does nothing for unregistered users."""
        now = self.now() if now is None else int(now)
        with self._read() as conn:
            conn.execute(
                """INSERT OR IGNORE INTO bot_activity (user_id, day)
                   SELECT id, ? FROM users WHERE external_id = ?""",
                (day_key(now), str(external_id)),
            )

    def _daily(self, conn, user_id, now):
        yesterday = day_key(now - DAY_SECONDS)
        ids = self._friend_ids(conn, user_id) if self._table_exists(conn, "user_followers") else []
        active = []
        if ids:
            placeholders = ",".join("?" * len(ids))
            active = [row[0] for row in conn.execute(
                f"SELECT user_id FROM bot_activity WHERE day = ? AND user_id IN ({placeholders}) ORDER BY user_id",
                (yesterday, *ids),
            ).fetchall()]
        counted = active[:self.config.daily_max_friends]
        amount = self.config.daily_base + self.config.daily_per_friend * len(counted)
        claimed = conn.execute(
            "SELECT 1 FROM throw_ledger WHERE user_id = ? AND reason = ? AND ref = ?",
            (user_id, REASON_DAILY, day_key(now)),
        ).fetchone() is not None
        return {
            "day": day_key(now),
            "base": self.config.daily_base,
            "per_friend": self.config.daily_per_friend,
            "max_friends": self.config.daily_max_friends,
            "friends": ids,
            "active_friends": active,
            "counted_friends": counted,
            "amount": amount,
            "claimed": claimed,
            "next_in": day_start(now) + DAY_SECONDS - now,
        }

    def due_daily_reminders(self):
        """Match registration time from the next UTC day. Overlap polls to cover timer drift."""
        now = self.now()
        today = day_start(now)
        with self._read() as conn:
            rows = conn.execute(
                """SELECT DISTINCT u.id FROM info i JOIN users u ON u.id = i.target_id
                   LEFT JOIN daily_reminders r ON r.user_id = u.id
                   WHERE i.table_name = 'users' AND i.create_time > 0 AND i.create_time < ?
                     AND (CAST(i.create_time AS INTEGER) % 86400) / 60 BETWEEN ? AND ?
                     AND u.bot = 0 AND u.chat_id > 0 AND u.chat_id = u.external_id
                     AND (r.day IS NULL OR r.day <> ?)""",
                (today, (now - today) // 60 - 1, (now - today) // 60, day_key(now)),
            ).fetchall()
        return day_key(now), [row[0] for row in rows]

    def take_daily_reminder(self, user_id, day):
        """Recheck the shared claim ledger immediately before each send."""
        now = self.now()
        if day != day_key(now):
            return None
        with self._transaction() as conn:
            info = self._daily(conn, user_id, now)
            if info["claimed"] or not info["amount"]:
                return None
            reserved = conn.execute(
                """INSERT INTO daily_reminders (user_id, day) VALUES (?, ?)
                   ON CONFLICT(user_id) DO UPDATE SET day = excluded.day
                   WHERE daily_reminders.day <> excluded.day""", (user_id, day),
            ).rowcount
            return info if reserved else None

    def daily_preview(self, user_id):
        now = self.now()
        with self._transaction() as conn:
            info = self._daily(conn, user_id, now)
            balance, regen_at = self._wallet(conn, user_id, now)
        info["throws"] = self._view(balance, regen_at, now)
        return info

    def daily_claim(self, user_id):
        """Claims today's reward. Returns the preview dict with ``credited`` (bool)."""
        now = self.now()
        with self._transaction() as conn:
            info = self._daily(conn, user_id, now)
            applied, balance, regen_at = self._change(conn, user_id, info["amount"], REASON_DAILY, info["day"], now)
        info["credited"] = applied
        info["claimed"] = True
        info["throws"] = self._view(balance, regen_at, now)
        return info


__all__ = [
    "ThrowsService", "ThrowsConfig", "ThrowsError", "DEFAULTS",
    "week_start", "day_start", "day_key", "ATTEMPT_ID_RE",
]
