import sys

from aiogram.exceptions import TelegramBadRequest
from aiogram import Router
from aiogram import types

import utils
from data.game_config import GameConfig
from web.game_launch import game_launch_url

router = Router()


def _user_info(user):
    if not user:
        return None
    return f"{user.id}/@{user.username or ''}/{user.first_name}"


def log_game_callback(callback: types.CallbackQuery):
    """Temporary diagnostics: which fields Telegram sends when Play is pressed in a game message shared
    via TelegramGameProxy.shareScore() (forwarded copy) versus an inline-mode message. Remove after the check."""
    info = {
        "from": _user_info(callback.from_user),
        "inline_message_id": callback.inline_message_id,
        "chat_instance": callback.chat_instance,
    }
    message = callback.message
    if message is not None:
        chat = message.chat
        info["chat"] = f"{chat.id}/{chat.type}" if chat else None
        info["message_id"] = message.message_id
        # InaccessibleMessage (date == 0) has no sender or forward fields.
        info["message_from"] = _user_info(getattr(message, "from_user", None))
        info["via_bot"] = _user_info(getattr(message, "via_bot", None))
        origin = getattr(message, "forward_origin", None)
        if origin is not None:
            info["forward_origin"] = origin.model_dump(exclude_none=True, mode="json")
    print(f"{utils.convert_unix_timestamp_to_readable(utils.now_unix_time())}| [share-debug] game callback {info}", flush=True)


@router.callback_query(lambda callback: True)
async def callback_message(callback: types.CallbackQuery):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    if callback.game_short_name:
        if callback.game_short_name != GameConfig.app("short_game_name"):
            await callback.answer()
            return

        try:
            log_game_callback(callback)
        except Exception as e:
            utils.log_error(f".log_game_callback error <{e}>")

        if callback.inline_message_id:
            message = {"inline_message_id": callback.inline_message_id}
        elif callback.message:
            message = {"chat_id": callback.message.chat.id, "message_id": callback.message.message_id}
        else:
            await callback.answer()
            return

        player = callback.from_user
        user = game.get_user(player.id, False)
        if not user:
            # Only save a chat ID when the game was sent in the player's chat with the bot.
            chat_id = message.get("chat_id", 0)
            private_chat_id = chat_id if chat_id == player.id else 0
            user = game.register_user(player.id, player.username or "", player.first_name, private_chat_id)
        if callback.inline_message_id:
            await bot_main.join_shared_game(user, callback.inline_message_id)

        bot_main.simple_analytics.set_player(player.id)
        url = game_launch_url(GameConfig.app_url(game.get_app_url_version()), bot.token, player.id, message)
        await callback.answer(url=url, cache_time=0)
        return
    if not callback.data:
        return
    action = callback.data.split('|')[0]
    user_name = "@" + callback.from_user.username if callback.from_user.username != "" else callback.from_user.first_name
    chat_id = callback.message.chat.id
    message_id = callback.message.message_id
    external_id = callback.from_user.id

    if action == "delete_user_yes":
        game.delete_user(external_id)
        await bot.delete_message(chat_id, int(message_id))
        await bot.send_message(chat_id, templator.get("delete_user_complete", user_name))
        return
    elif action == "delete_user_no":
        await bot.delete_message(chat_id, int(message_id))
        await bot.send_message(chat_id, templator.get("delete_user_stop", user_name))
        return

    if action == "noop":
        await callback.answer()
        return

    sys.stdout.flush()

    user = game.get_user(external_id)
    if not user:
        utils.log_error(f".callback_message error: user not found <{user_name}>")
        await bot_main.start_new_game(chat_id, external_id)
        return

    if action == "daily_claim":
        await bot_main.claim_daily(callback)
        return

    if action in ("throws_shop", "throws_shop_back"):
        await callback.answer()
        markup = bot_main.buttons.shop_menu(callback.message.reply_markup, expanded=action == "throws_shop")
        try:
            await bot.edit_message_reply_markup(chat_id=chat_id, message_id=message_id, reply_markup=markup)
        except TelegramBadRequest as error:
            if "message is not modified" not in error.message:
                raise
        return

    if action == "buy_throws":
        await bot_main.send_throws_invoice(callback, user, callback.data.split('|', 1)[1] if '|' in callback.data else "")
        return

    if action == "shop_item_star":
        # Coin packs were replaced by throws; old shop buttons open the current shop.
        await callback.answer()
        text, markup = bot_main.throws_status_message(user)
        await bot_main.send_info_message(chat_id, text, bot_main.buttons.shop_menu(markup, expanded=True))
        return

    if action in ("friends", "records"):
        page_text = callback.data.split('|', 1)[1] if '|' in callback.data else "0"
        page = int(page_text) if page_text.isdigit() else 0
        make_view = bot_main.friends_view if action == "friends" else bot_main.records_view
        await bot_main.edit_view(callback, make_view, page)
        return

    if action == "friend_add":
        # "Add a friend" under the friends list: the invite link and the share button in a new message.
        await callback.answer()
        await bot_main.show_invite(chat_id, user)
        return

    if action == "invite_qr":
        # QR button next to the share button: the invite link as a QR code photo.
        await callback.answer()
        await bot_main.show_invite_qr(chat_id, user)
        return

    # The button lists of the friends screens share one flow: <list>|<page> shows a page,
    # <item>|<user_id>|<page> asks to confirm, <item>_yes|<user_id> runs the action.
    lists = {
        "unfriend": (bot_main.remove_friend_view, bot_main.remove_friend_confirm_view, bot_main.remove_friend),
        "nofriend": (bot_main.not_friends_view, bot_main.return_friend_confirm_view, bot_main.return_friend),
    }
    list_actions = {"unfriend_list": "unfriend", "nofriends_list": "nofriend"}
    item = list_actions.get(action, action[:-len("_yes")] if action.endswith("_yes") else action)
    if item in lists:
        make_list, make_confirm, run = lists[item]
        parts = callback.data.split('|')
        numbers = [int(part) if part.isdigit() else 0 for part in parts[1:]]
        if action in list_actions:
            await bot_main.edit_view(callback, make_list, numbers[0] if numbers else 0)
        elif action == item:
            target_id = numbers[0] if numbers else 0
            page = numbers[1] if len(numbers) > 1 else 0
            await bot_main.edit_view(callback, lambda u, p: make_confirm(u, target_id, p), page)
        else:
            await run(callback, numbers[0] if numbers else 0)
        return

    if action in ("friend_req_yes", "friend_req_no"):
        parts = callback.data.split('|')
        requester_id = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        await bot_main.answer_friend_request(callback, requester_id, action == "friend_req_yes")
        return

    if action == "collect_bonus":
        # Coin bonuses were replaced by the daily throws reward; old buttons open it.
        await callback.answer()
        await bot_main.show_daily(chat_id, external_id)
        return

    print("NO ACTION")
    await bot.answer_callback_query(callback.id, templator.get("no_action"))
