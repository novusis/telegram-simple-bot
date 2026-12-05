import sys

from aiogram import Router
from aiogram import types

import utils
from data.game_config import GameConfig
from web.game_launch import game_launch_url

router = Router()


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

    if action == "buy_throws":
        await bot_main.send_throws_invoice(callback, user, callback.data.split('|', 1)[1] if '|' in callback.data else "")
        return

    if action == "shop_item_star":
        # Coin packs were replaced by throws; old shop buttons open the current shop.
        await callback.answer()
        text, markup = bot_main.throws_status_message(user)
        await bot.send_message(chat_id, text, reply_markup=markup)
        return

    if action in ("friends", "records"):
        page_text = callback.data.split('|', 1)[1] if '|' in callback.data else "0"
        page = int(page_text) if page_text.isdigit() else 0
        make_view = bot_main.friends_view if action == "friends" else bot_main.records_view
        await bot_main.edit_view(callback, make_view, page)
        return

    if action == "collect_bonus":
        # Coin bonuses were replaced by the daily throws reward; old buttons open it.
        await callback.answer()
        await bot_main.show_daily(chat_id, external_id)
        return

    print("NO ACTION")
    await bot.answer_callback_query(callback.id, templator.get("no_action"))
