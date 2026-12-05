from models.database import DBModel


class User(DBModel):
    MAX_NAME_LENGTH = 20
    Fields = {
        "bot": ["BLOB", False],
        "external_id": ["TEXT", ""],
        "username": ["TEXT", ""],
        "chat_id": ["INTEGER", 0],
        "name": ["TEXT", ""],
        "scores": ["INTEGER", 0],
        "coins": ["INTEGER", 0],
    }

    def __init__(self, id, bot, external_id, username, chat_id, name, scores, coins):
        self.id = id
        self.bot = bot
        self.external_id = external_id
        self.username = username
        self.chat_id = chat_id
        self.name = name
        self.scores = scores
        self.coins = coins

    def get_username_or_name(self):
        return self.username if self.username else self.name

    def has_bot_chat(self):
        """True once the player started the private chat with the bot: its chat id equals the Telegram id.
        Players who only pressed Play on a shared game message have chat_id 0, and the bot cannot write to them."""
        return bool(self.chat_id) and str(self.chat_id) == str(self.external_id)


class UserFollower(DBModel):
    Fields = {
        "user_id": ["INTEGER", 0],
        "user_to_follow_id": ["INTEGER", 0],
        "took_bonus_time": ["INTEGER", ""]
    }

    def __init__(self, id, user_id, user_to_follow_id, took_bonus_time):
        self.id = id
        self.user_id = user_id
        self.user_to_follow_id = user_to_follow_id
        self.took_bonus_time = int(took_bonus_time)
