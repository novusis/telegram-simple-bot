# -*- coding: utf-8 -*-
import signal
import traceback
import sys
from html import escape
import asyncio
from secrets import token_hex

from aiogram import F
from aiogram import Bot, Dispatcher, types, BaseMiddleware
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode, InlineQueryResultType
from aiogram.types import Message, LabeledPrice, PreCheckoutQuery, InlineQueryResultGame

import utils
from data.game_config import GameConfig
from data.simple_templator import SimpleTemplator
from keyboards import Keyboards
from models.db_invoices import Invoice
from routers import commands, callbacks, messages, admins
from simple_analytics import SimpleAnalytics
from simple_resources import SimpleResources

from simple_game import GameController
from utils import convert_seconds_to_hm
from web import mini_app
from web.web_server import run_web_server
import time

"""
[0.0.8] - Deserialization from a database based on types defined in Fields model
[0.1.1] - Upload big files for Google Cloud
"""

VERSION = '0.1.1'
API_TOKEN = GameConfig.app('token')

# Initialize bot and dispatcher
bot = Bot(token=API_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
dp = Dispatcher()

templator = SimpleTemplator(GameConfig.app('templates_data'), 'en')
simple_analytics = SimpleAnalytics(GameConfig.app('db_analytic_uri'))
resources = SimpleResources(GameConfig.app('db_resources_uri'))

game = GameController(templator, lambda user: simple_analytics.set_login(user.external_id))

buttons = Keyboards(game, templator)

top_count = 15
RECORDS_PAGE_SIZE = 15
FRIENDS_PAGE_SIZE = 30
# Players per page of the button lists (removing a friend, "Not friends"): one button per player.
USER_LIST_PAGE_SIZE = 20

START_GAME = templator.get('button_start_game')
BONUSES = templator.get('button_bonuses')
FRIENDS = templator.get('button_friends')
RECORDS = templator.get('button_records')
# Keyboards sent before the records pagination still have the old button.
TOP_LEGACY = templator.get('button_top', top_count)

print(f". VERSION <{VERSION}>")


def main_menu():
    return buttons.main_menu(START_GAME, BONUSES, FRIENDS, RECORDS)


def pages_count(total, size):
    return max(1, (total + size - 1) // size)


def records_line(place, name, score):
    line = f"{place}. {name}"
    score = str(score)
    return escape(line.ljust(max(len(line), 26 - len(score)), '.') + score)


def records_view(user, page):
    """Records page; the player's own place and score are always the last line."""
    pages = pages_count(game.count_top_players(), RECORDS_PAGE_SIZE)
    page = min(max(0, page), pages - 1)
    players = game.get_top_page(page * RECORDS_PAGE_SIZE, RECORDS_PAGE_SIZE)
    lines = [records_line(page * RECORDS_PAGE_SIZE + i, player.name, player.scores) for i, player in enumerate(players, start=1)]
    if not lines:
        lines.append(escape(templator.get("records_empty")))
    place, score = game.get_player_place(user)
    lines.append("—" * 13)
    if place is None:
        lines.append(escape(templator.get("records_self_none")))
    else:
        # Telegram does not allow other entities inside <code>, so the line is not bold.
        lines.append(records_line(place, user.name or user.username or "", score))
    text = templator.get("message_records_text", page + 1, pages, "\n".join(lines))
    status, claim = throws_status(user)
    return text + "\n\n" + status, buttons.pager("records", page, pages, claim)


def friends_view(user, page):
    """Friends page (FRIENDS_PAGE_SIZE per page) with activity in the bot yesterday (UTC)
    and the row "Add a friend / Not friends / Remove"."""
    daily = game.throws.daily_preview(user.id)
    status, claim = throws_status(user, daily)
    ids = daily["friends"]
    actions = (bool(ids), bool(game.throws.removed_friends(user.id)))
    if not ids:
        return templator.get('no_followers') + "\n\n" + status, buttons.pager("friends", 0, 1, claim, actions)
    pages = pages_count(len(ids), FRIENDS_PAGE_SIZE)
    page = min(max(0, page), pages - 1)
    offset = page * FRIENDS_PAGE_SIZE
    active = set(daily["active_friends"])
    lines = [templator.get('your_followers', len(ids))]
    for i, f_user in enumerate(game.get_users_by_ids(ids[offset:offset + FRIENDS_PAGE_SIZE]), start=offset + 1):
        mark = "✅" if f_user.id in active else "▫️"
        lines.append(f"{i}. {mark} <b>{escape(f_user.name or f_user.username or str(f_user.external_id))}</b>")
    return "\n".join(lines) + "\n\n" + status, buttons.pager("friends", page, pages, claim, actions)


def friend_name(f_user):
    return f_user.name or f_user.username or str(f_user.external_id)


def user_list_view(user, page, entries, title, item_action, list_action):
    """One flow for the button lists of the friends screens: USER_LIST_PAGE_SIZE players per page,
    page buttons and Back to the friends list. An empty list shows the friends list.
    entries: [(user_id, item template key)] in the shown order."""
    if not entries:
        return friends_view(user, 0)
    pages = pages_count(len(entries), USER_LIST_PAGE_SIZE)
    page = min(max(0, page), pages - 1)
    chunk = entries[page * USER_LIST_PAGE_SIZE:(page + 1) * USER_LIST_PAGE_SIZE]
    users = {f_user.id: f_user for f_user in game.get_users_by_ids([user_id for user_id, _ in chunk])}
    items = [(user_id, templator.get(key, friend_name(users[user_id]))) for user_id, key in chunk if user_id in users]
    return title, buttons.user_list(items, item_action, list_action, page, pages)


def remove_friend_view(user, page):
    """Friends with a remove button each."""
    entries = [(friend_id, 'remove_friend_item') for friend_id in game.throws.friend_ids(user.id)]
    return user_list_view(user, page, entries, templator.get('remove_friend_choose'), 'unfriend', 'unfriend_list')


NOT_FRIEND_ITEMS = {"removed": 'not_friend_item', "request": 'not_friend_item_request', "declined": 'not_friend_item_declined'}


def not_friends_view(user, page):
    """"Not friends": players removed by the user, newest first; a button offers to return the friendship."""
    entries = [(removed_id, NOT_FRIEND_ITEMS[state]) for removed_id, state in game.throws.removed_friends(user.id)]
    return user_list_view(user, page, entries, templator.get('not_friends_choose'), 'nofriend', 'nofriends_list')


def remove_friend_confirm_view(user, friend_id, page=0):
    """Confirmation for removing a friend, or the list again when the player is no longer a friend."""
    friend = game.users.get(friend_id) if friend_id in game.throws.friend_ids(user.id) else None
    if friend is None:
        return remove_friend_view(user, page)
    return templator.get('remove_friend_confirm', escape(friend_name(friend))), buttons.remove_friend_confirm(friend_id, page)


def return_friend_confirm_view(user, removed_id, page=0):
    """Confirmation for returning a removed player to friends, or the list again when nothing to return."""
    removed = dict(game.throws.removed_friends(user.id))
    other = game.users.get(removed_id) if removed_id in removed else None
    if other is None:
        return not_friends_view(user, page)
    key = 'return_friend_confirm_declined' if removed[removed_id] == "declined" else 'return_friend_confirm'
    return templator.get(key, escape(friend_name(other))), buttons.return_friend_confirm(removed_id, page)


def find_friend(user, query):
    """A friend by @username (case-insensitive) or by the shown name, or None."""
    query = query.strip()
    username = query.lstrip('@').lower()
    friends = game.get_users_by_ids(game.throws.friend_ids(user.id))
    for f_user in friends:
        if f_user.username and f_user.username.lower() == username:
            return f_user
    lowered = query.lower()
    for f_user in friends:
        if friend_name(f_user).lower() == lowered:
            return f_user
    return None


async def edit_callback_message(callback, text, markup, where):
    try:
        await bot.edit_message_text(text=text, chat_id=callback.message.chat.id, message_id=callback.message.message_id,
                                    reply_markup=markup, disable_web_page_preview=True)
    except Exception as e:
        print(f".{where} edit <{e}>")


async def notify(user, text):
    """Message to a player's private chat with the bot; False when there is none or it failed."""
    if not user or not user.has_bot_chat():
        return False
    try:
        await bot.send_message(user.chat_id, text)
        return True
    except Exception as e:
        print(f".notify <{user.id}> error <{e}>")
        return False


async def remove_friend(callback, friend_id):
    """Confirmed removal: the friendship disappears for both players (throws.remove_friend)."""
    await callback.answer()
    user = game.get_user(callback.from_user.id, False)
    if not user:
        return
    friend = game.users.get(friend_id)
    removed = friend is not None and game.throws.remove_friend(user.id, friend_id)
    text, markup = friends_view(user, 0)
    if removed:
        text = templator.get('friend_removed', escape(friend_name(friend))) + "\n\n" + text
    await edit_callback_message(callback, text, markup, "remove_friend")


def make_friends_again(user, other):
    """Friendship in both directions after the removal is lifted."""
    game.add_user_to_followers(user, other)
    game.add_user_to_followers(other, user)


async def return_friend(callback, removed_id):
    """Confirmed in "Not friends": the remover lifts the removal (also a declined request) and the two are
    friends again. The returned player gets a message."""
    await callback.answer()
    user = game.get_user(callback.from_user.id, False)
    if not user:
        return
    other = game.users.get(removed_id)
    returned = other is not None and game.throws.restore_removed_friend(user.id, removed_id, include_declined=True)
    if returned:
        make_friends_again(user, other)
        await notify(other, templator.get('friend_returned_notice', escape(friend_name(user))))
    text, markup = friends_view(user, 0)
    if returned:
        text = templator.get('friend_returned', escape(friend_name(other))) + "\n\n" + text
    await edit_callback_message(callback, text, markup, "return_friend")


async def send_friend_request(chat_id, user, remover):
    """The removed player opened the remover's invite (or /add_follower, f=): asks the remover
    "<name> wants to be friends again" with Accept / Decline. A declined player gets "can't be added"."""
    status = game.throws.request_friendship(user.id, remover.id)
    if status == "requested":
        if not remover.has_bot_chat():
            game.throws.cancel_friend_request(remover.id, user.id)
            status = "declined"
        else:
            try:
                await bot.send_message(remover.chat_id, templator.get('friend_request', escape(friend_name(user))),
                                       reply_markup=buttons.friend_request(user.id))
            except Exception as e:
                print(f".send_friend_request <{remover.id}> error <{e}>")
                game.throws.cancel_friend_request(remover.id, user.id)
                status = "declined"
    if status in ("requested", "pending"):
        await bot.send_message(chat_id, templator.get('friend_request_sent', escape(friend_name(remover))))
    else:
        await bot.send_message(chat_id, templator.get('friend_add_blocked', escape(friend_name(remover))))


async def answer_friend_request(callback, requester_id, accept):
    """Accept / Decline in the request message. Decline is remembered: only "Not friends" returns the player."""
    await callback.answer()
    user = game.get_user(callback.from_user.id, False)
    requester = game.users.get(requester_id)
    if not user or not requester:
        return
    name = escape(friend_name(requester))
    if accept and game.throws.accept_friend_request(user.id, requester_id):
        make_friends_again(user, requester)
        await notify(requester, templator.get('friend_request_accepted_notice', escape(friend_name(user))))
        text = templator.get('friend_request_accepted', name)
    elif not accept and game.throws.decline_friend_request(user.id, requester_id):
        text = templator.get('friend_request_declined', name)
    else:
        text = templator.get('friend_request_stale', name)
    await edit_callback_message(callback, text, None, "answer_friend_request")


# chat_id -> message_id of the last message with the player's balance and the shop buttons.
# Kept in memory: after a restart the message sent before it stays in the chat.
info_messages = {}


async def send_info_message(chat_id, text, reply_markup=None):
    """Sends a message with the player's info and the shop, then deletes the previous such message."""
    sent = await bot.send_message(chat_id, text, reply_markup=reply_markup, disable_web_page_preview=True)
    previous = info_messages.get(chat_id)
    info_messages[chat_id] = sent.message_id
    if previous is not None and previous != sent.message_id:
        try:
            await bot.delete_message(chat_id, previous)
        except Exception as e:
            # Already deleted by the player or older than 48 hours.
            print(f".send_info_message delete <{previous}> error <{e}>")
    return sent


async def send_view(chat_id, external_id, make_view, page=0):
    user = game.get_self_user(external_id, chat_id)
    if not user:
        await bot.send_message(chat_id, templator.get("error_no_user", external_id))
        return
    text, markup = make_view(user, page)
    await send_info_message(chat_id, text, markup)


async def edit_view(callback, make_view, page):
    """Shows another page in the same message.
    Bot methods take keyword arguments: aiogram 3.8+ put business_connection_id second in edit_message_text."""
    await callback.answer()
    user = game.get_user(callback.from_user.id, False)
    if not user:
        return
    text, markup = make_view(user, page)
    try:
        await bot.edit_message_text(text=text, chat_id=callback.message.chat.id, message_id=callback.message.message_id,
                                    reply_markup=markup, disable_web_page_preview=True)
    except Exception as e:
        # "message is not modified" when the page did not change.
        print(f".edit_view <{e}>")


async def draw_top(chat_id, external_id):
    await send_view(chat_id, external_id, records_view)


async def set_edit_view_message(chat_id, level, text):
    if level.message_id != "":
        try:
            await bot.edit_message_text(text=text, chat_id=chat_id, message_id=int(level.message_id), disable_web_page_preview=True)
            level.message_id = ""
        except Exception as e:
            print(f"\033[91m.set_edit_view_message error > message_id <{level.message_id}> is error: {e}\033[0m")
            await bot.send_message(chat_id, text, disable_web_page_preview=True)
            level.message_id = ""


def throws_status(user, daily=None):
    """Throws balance text and the daily bonus amount that can be claimed now (0 when claimed)."""
    daily = daily or game.throws.daily_preview(user.id)
    text = templator.get("throws_balance_view", daily["throws"]["balance"])
    claim = 0 if daily["claimed"] else daily["amount"]
    if claim > 0:
        text += "\n" + templator.get("daily_available", claim)
    return text, claim


def throws_status_message(user):
    """(text, markup): balance, claim button when the bonus is ready and the throws shop."""
    text, claim = throws_status(user)
    return text, buttons.throws_status(claim)


async def invite_url_for(user):
    username = await utils.bot_username(bot)
    code = game.throws.referral_code(user.id)
    if mini_app.enabled():
        return mini_app.mini_app_link(username, mini_app.referral_param(code))
    return utils.invite_url(username, code)


def users_names(ids):
    return [escape(f_user.name or f_user.username or str(f_user.external_id)) for f_user in game.get_users_by_ids(ids)]


async def show_followers(chat_id, external_id):
    try:
        await send_view(chat_id, external_id, friends_view)
    except Exception as e:
        traceback.print_exc()
        utils.log_error(f".show_followers error: <{e}>")


def daily_text(daily):
    names = users_names(daily["counted_friends"])
    friends_text = "\n".join(f"✅ {name}" for name in names) if names else templator.get("daily_no_active_friends")
    return templator.get(
        "daily_reward_text",
        daily["base"],
        len(daily["counted_friends"]),
        daily["per_friend"] * len(daily["counted_friends"]),
        daily["max_friends"],
        friends_text,
        daily["amount"],
        daily["throws"]["balance"],
    )


async def show_daily(chat_id, external_id):
    """Daily reward preview with the claim button (docs/API.md, section 3.2)."""
    user = game.get_self_user(external_id, chat_id)
    if not user:
        await bot.send_message(chat_id, templator.get("error_no_user", external_id))
        return
    daily = game.throws.daily_preview(user.id)
    text = daily_text(daily)
    if daily["claimed"]:
        text += "\n\n" + templator.get("daily_already_claimed", convert_seconds_to_hm(daily["next_in"]))
        await send_info_message(chat_id, text, buttons.throws_status(0))
    else:
        await send_info_message(chat_id, text, buttons.daily_claim(daily["amount"]))


async def claim_daily(callback):
    user = game.get_user(callback.from_user.id, False)
    if not user:
        await callback.answer()
        return
    daily = game.throws.daily_claim(user.id)
    next_in = convert_seconds_to_hm(daily["next_in"])
    if daily["credited"]:
        result = templator.get("daily_claimed", daily["amount"], daily["throws"]["balance"], next_in)
    else:
        result = templator.get("daily_already_claimed", next_in)
    await callback.answer()
    if callback.data.endswith("|new"):
        await send_info_message(callback.message.chat.id, result, buttons.throws_status(0))
        return
    try:
        await bot.edit_message_text(text=daily_text(daily) + "\n\n" + result, chat_id=callback.message.chat.id,
                                    message_id=callback.message.message_id, reply_markup=buttons.throws_status(0))
    except Exception as e:
        print(f".claim_daily edit error <{e}>")
        await bot.send_message(callback.message.chat.id, result)


async def show_invite(chat_id, user):
    config = game.throws.config
    url = await invite_url_for(user)
    # Plain text of the Telegram share window (not HTML), with the inviter's name.
    share_text = templator.get('invite_share_text', friend_name(user))
    await bot.send_message(chat_id, templator.get('bonus_for_followers_invite', config.invite_bonus, config.daily_per_friend, config.daily_max_friends, url),
                           reply_markup=buttons.bonus_invite(url, share_text))


async def show_invite_qr(chat_id, user):
    """The invite link as a QR code photo: a friend scans it and opens the bot with the ref_ link."""
    url = await invite_url_for(user)
    await bot.send_photo(chat_id, types.BufferedInputFile(utils.qr_png(url), filename="invite_qr.png"),
                         caption=templator.get('invite_qr_caption', url))


async def make_channel_post(chat_id, channel_message_id):
    channel_chat_id = GameConfig.app('content_channel_chat_id')
    if channel_chat_id == 0 or channel_message_id == 0:
        return
    await bot.forward_message(chat_id=chat_id, from_chat_id=channel_chat_id, message_id=channel_message_id)


#
# Bot Actions
#

# @dp.message(Command('sendcontent'))
# async def send_photo(message: Message):
#     print(f".send_photo > message <{message}>")
#     await resources.post_resource(bot, message.chat.id, resources.AUDIO, 'https://storage.googleapis.com/treasure-trip/media/music_first_them.mp3')
# await resources.post_resource(bot, message.chat.id, resources.PHOTO, 'https://storage.googleapis.com/treasure-trip/media/test_image.jpg')
# await resources.post_resource(bot, message.chat.id, resources.ANIMATION, 'https://storage.googleapis.com/treasure-trip/media/start_game_tutorial.mp4')
# await resources.post_resource(bot, message.chat.id, resources.ANIMATION, 'https://storage.googleapis.com/treasure-trip/media/start_promo_1.mp4')
# photo_url = 'https://storage.googleapis.com/treasure-trip/test_image.jpg'
# answer = await bot.send_photo(chat_id=message.chat.id, photo=photo_url)
# file_id = 'AgACAgQAAxkDAAIWsmZ9KzInrtJL-D1almGcYFS7hB9yAAI8tDEbt3_sU0-DPjDVT0sQAQADAgADcwADNQQ'
# answer = await bot.send_photo(chat_id=message.chat.id, photo=file_id)
# print(f".send_photo > answer <{answer.photo[0].file_id}>")


async def buttons_keyboard_action(message: types.Message):
    try:
        result = True
        if message.text in [START_GAME]:
            await commands.start_game(message)
            await send_play(message.chat.id)
        elif message.text == BONUSES:
            await show_daily(message.chat.id, message.from_user.id)
            user = game.get_user(message.from_user.id, False)
            if user:
                await show_invite(message.chat.id, user)
        elif message.text == FRIENDS:
            await show_followers(message.chat.id, message.from_user.id)
        elif message.text in [RECORDS, TOP_LEGACY]:
            await draw_top(message.chat.id, message.from_user.id)
        else:
            result = False
        return result
    except Exception as e:
        print(f".buttons_keyboard_action > Error <{e}>")


async def send_throws_invoice(callback, user, product_id):
    """Bot shop purchase; paid through the same throws_ flow as purchase.create (docs/API.md)."""
    product = game.throws.config.product(product_id)
    if product is None:
        await callback.answer(templator.get("throws_payment_invalid"), show_alert=True)
        return
    await callback.answer()
    invoice_id = game.create_throws_invoice(user, product_id)
    title = templator.get("throws_invoice_title", product["count"])
    await bot.send_invoice(callback.message.chat.id, title=title,
                           description=templator.get("throws_invoice_description", product["count"]),
                           payload=f"{GameController.THROWS_PAYLOAD_PREFIX}{invoice_id}",
                           currency="XTR",
                           prices=[LabeledPrice(label=title, amount=product["stars"])],
                           provider_token="",
                           request_timeout=30)


async def send_invoice(callback, invoice_id, user):
    shop_item = game.get_stars_shop_item_by_invoice(invoice_id)
    if shop_item:
        title = templator.get("want_buy_for_stars", shop_item.get_goods_view(templator.get))
        prices = [LabeledPrice(label=title, amount=shop_item.price)]
        await bot.send_invoice(callback.message.chat.id, title=title,
                               description=templator.get(f"shop_item_description", user.name),
                               payload=f"buy_{invoice_id}",
                               currency="XTR",
                               prices=prices,
                               provider_token="",
                               start_parameter="treasure_trip_game",
                               request_timeout=30)
        game.set_invoice_status(invoice_id, Invoice.SENT)
        print(f".send_invoice > sent complete <{invoice_id}> item_id {shop_item.item_id}")
    else:
        utils.log_error(f".send_invoice error: no shop item by invoice_id <{invoice_id}>")


async def process_pre_checkout(pre_checkout_query: PreCheckoutQuery):
    if pre_checkout_query.invoice_payload.startswith(GameController.THROWS_PAYLOAD_PREFIX):
        _invoice, _product, error = game.check_throws_payment(
            pre_checkout_query.invoice_payload,
            pre_checkout_query.from_user.id,
            pre_checkout_query.currency,
            pre_checkout_query.total_amount,
        )
        if error:
            utils.log_error(f".process_pre_checkout throws payment rejected <{pre_checkout_query.invoice_payload}> <{error}>")
            await bot.answer_pre_checkout_query(pre_checkout_query.id, ok=False, error_message=templator.get("throws_payment_invalid"))
        else:
            await bot.answer_pre_checkout_query(pre_checkout_query.id, ok=True)
        return

    await bot.answer_pre_checkout_query(pre_checkout_query.id, ok=True)
    invoice_id = int(pre_checkout_query.invoice_payload.replace('buy_', '', 1))
    game.set_invoice_status(invoice_id, Invoice.PRE_CHECKOUT)
    print(f".process_pre_checkout > pre_checkout_query <{invoice_id}> PRE_CHECKOUT")


async def answer_all(message: Message):
    print(f".answer_all > message <{message}>")


async def success_throws_payment(message: Message):
    payment = message.successful_payment
    invoice, product, error = game.check_throws_payment(
        payment.invoice_payload, message.from_user.id, payment.currency, payment.total_amount, allow_paid=True)
    if error:
        # Telegram has already taken the payment: keep the charge id for a manual check or refund.
        utils.log_error(f".success_throws_payment error <{error}> payload <{payment.invoice_payload}> "
                        f"charge <{payment.telegram_payment_charge_id}> user <{message.from_user.id}>")
        return
    credited, throws = game.complete_throws_payment(invoice, product, payment.telegram_payment_charge_id)
    if not credited:
        print(f".success_throws_payment > repeated charge <{payment.telegram_payment_charge_id}>")
        return
    simple_analytics.set_payments(message.from_user.id, payment.total_amount)
    await bot.send_message(message.chat.id, templator.get("throws_purchase_done", product["count"], throws["balance"]))


async def success_payment(message: Message):
    print(f".success_payment > pre_checkout_query <{message.text}>")
    if message.successful_payment and message.successful_payment.invoice_payload.startswith(GameController.THROWS_PAYLOAD_PREFIX):
        await success_throws_payment(message)
        return
    if message.successful_payment:
        print(f".success_payment > message <{message.successful_payment.total_amount}>")
        invoice_id = int(message.successful_payment.invoice_payload.replace('buy_', '', 1))
        print(f".success_payment > invoice_id <{invoice_id}>")
        shop_item = game.complete_invoice(invoice_id, message.successful_payment.telegram_payment_charge_id)
        simple_analytics.set_payments(message.from_user.id, message.successful_payment.total_amount)
        if game.apply_invoice_goods(invoice_id, shop_item):
            user = game.get_user(message.from_user.id)
            print(f".success_payment user <{user.coins}>")
            await bot.send_message(message.chat.id, templator.get("show_user_coins", user.name, user.coins))
        # await make_game_level(message.chat.id, user)
        # level = game.get_level(user)
        # invoice_shop_type = game.invoices.get(invoice_id).shop_type
        # if invoice_shop_type == 'game_shop':
        #     await open_shop(message.chat.id, level, level.message_id, user)
        # elif invoice_shop_type == 'items_shop':
        #     await open_shop(message.chat.id, level, level.message_id, user, True)
        # elif invoice_shop_type == 'slot_machine':
        #     await open_slot_machine(message.chat.id, level, level.message_id, user)


def mini_app_url():
    """The game page for web_app buttons, with the cache-busting version like the game launch URL."""
    return GameConfig.app_url(game.get_app_url_version())


async def send_play(chat_id):
    """The Play message: a web_app button of the Mini App when it is enabled (private chats only,
    groups get the t.me link), otherwise the Telegram game message (sendGame)."""
    if not mini_app.enabled():
        await bot.send_game(chat_id, GameConfig.app('short_game_name'))
        return
    if chat_id > 0:
        button = types.InlineKeyboardButton(text=templator.get("mini_app_play_button"),
                                            web_app=types.WebAppInfo(url=mini_app_url()))
    else:
        button = types.InlineKeyboardButton(text=templator.get("mini_app_play_button"),
                                            url=mini_app.mini_app_link(await utils.bot_username(bot)))
    await bot.send_message(chat_id, templator.get("mini_app_play_text"),
                           reply_markup=types.InlineKeyboardMarkup(inline_keyboard=[[button]]))


async def setup_mini_app_menu():
    """The chat menu button opens the Mini App (the default for every private chat with the bot)."""
    if not mini_app.enabled():
        return
    try:
        await bot.set_chat_menu_button(menu_button=types.MenuButtonWebApp(
            text=templator.get("mini_app_play_button"), web_app=types.WebAppInfo(url=mini_app_url())))
    except Exception as e:
        utils.log_error(f".setup_mini_app_menu error <{e}>")


async def write_access_allowed(message: types.Message):
    """The player allowed the bot to write (Telegram.WebApp.requestWriteAccess in the Mini App): the
    private chat id equals the Telegram id, so the bot can now send the daily reward, notifications and
    invoices (purchase.send) as after /start. A pending inviter from a shared game gets the bonus, as on
    the first /start (docs/API.md, section 3.2)."""
    player = message.from_user
    if player is None or player.is_bot:
        return
    try:
        user = game.get_user(player.id, False) or game.register_user(player.id, player.username or "", player.first_name, 0)
        if user.has_bot_chat():
            return
        user = game.get_self_user(player.id, player.id)
        pending_inviter = game.throws.take_pending_referral(user.id)
        if pending_inviter is not None:
            await commands.reward_inviter(user, pending_inviter, True)
    except Exception as e:
        traceback.print_exc()
        utils.log_error(f".write_access_allowed error <{e}>")


@dp.inline_query(lambda callback: True)
async def inline_query(query: types.InlineQuery):
    if mini_app.enabled():
        await bot.answer_inline_query(inline_query_id=query.id, cache_time=0, is_personal=True,
                                      results=[await inline_share_card(query.from_user)])
        return
    game_short_name = GameConfig.app('short_game_name')
    # cache_time=0 and is_personal: Telegram sends chosen_inline_result for each share of this player.
    await bot.answer_inline_query(inline_query_id=query.id, cache_time=0, is_personal=True,
                                  results=[InlineQueryResultGame(type=InlineQueryResultType.GAME, id=token_hex(2), game_short_name=game_short_name)])


async def inline_share_card(player):
    """The Mini App card for inline mode: media, caption and Play with the sender's referral link,
    so the sender is known from the link (no chosen_inline_result needed)."""
    user = game.get_user(player.id, False) or game.register_user(player.id, player.username or "", player.first_name, 0)
    code = game.throws.referral_code(user.id)
    url = mini_app.mini_app_link(await utils.bot_username(bot), mini_app.referral_param(code))
    caption = templator.get("share_invite_caption", game.throws.config.invite_text)
    return mini_app.share_result(f"invite_{code}"[:64], caption, templator.get("share_play_button"), url)


@dp.chosen_inline_result()
async def chosen_inline_result(result: types.ChosenInlineResult):
    """Remembers who sent a game message through inline mode, so a player who presses Play on it becomes
    the sender's friend. Telegram sends this update only with inline feedback enabled in @BotFather
    (/setinlinefeedback, 100%), see docs/API.md section 3.2."""
    if not result.inline_message_id:
        return
    try:
        player = result.from_user
        user = game.get_user(player.id, False) or game.register_user(player.id, player.username or "", player.first_name, 0)
        game.throws.record_share(result.inline_message_id, user.id)
        # Temporary diagnostics for the shareScore() check, see routers/callbacks.py log_game_callback.
        print(f"{utils.convert_unix_timestamp_to_readable(utils.now_unix_time())}| [share-debug] chosen_inline_result "
              f"from={player.id}/@{player.username or ''} inline_message_id={result.inline_message_id}", flush=True)
    except Exception as e:
        traceback.print_exc()
        utils.log_error(f".chosen_inline_result error <{e}>")


async def join_shared_game(user, inline_message_id):
    """Play pressed on an inline game message: makes the player and the sender friends (once per message)."""
    try:
        sharer_id, new_friend = game.throws.join_share(inline_message_id, user.id, user.has_bot_chat())
        if sharer_id is None or not new_friend:
            return
        sharer = game.users.get(sharer_id)
        if sharer and sharer.has_bot_chat():
            await bot.send_message(sharer.chat_id, templator.get("share_friend_added", escape(user.name or user.username or "")))
    except Exception as e:
        traceback.print_exc()
        utils.log_error(f".join_shared_game error <{e}>")


class ActivityMiddleware(BaseMiddleware):
    """Marks a registered user active in the bot for the current UTC day (daily reward friends)."""

    async def __call__(self, handler, event, data):
        from_user = getattr(event, "from_user", None)
        if from_user and not from_user.is_bot:
            try:
                game.throws.record_activity_external(from_user.id)
            except Exception as e:
                utils.log_error(f".ActivityMiddleware error <{e}>")
        return await handler(event, data)


#
#   START BOT
#

RESTORE_CHECK_SECONDS = 60


async def online_check():
    # print(f".online_check > start online_check")
    while True:
        await asyncio.sleep(GameConfig.app('online_check_timeout_seconds'))
        # print(f".online_check > 1 online <{game.get_online()}>")
        closed_sessions = game.check_online()
        for telegram_id in closed_sessions.keys():
            session_time = closed_sessions[telegram_id]
            simple_analytics.set_session(telegram_id, session_time)
        game.flush_info()
        #     print(f".online_check > session.key <{telegram_id} = {closed_sessions[telegram_id]}>")
        # print(f".online_check > 2 online <{game.get_online()}>")


async def send_reminders():
    day, ids = game.throws.due_daily_reminders()
    for user_id in ids:
        user = game.users.get(user_id)
        if not user or not user.has_bot_chat():
            continue
        daily = game.throws.take_daily_reminder(user_id, day)
        if not daily:
            continue
        text = templator.get("daily_reminder", daily["amount"])
        extra = daily["amount"] - daily["base"]
        if extra:
            text += "\n" + templator.get("daily_friend_extra", extra)
        try:
            await bot.send_message(user.chat_id, text, reply_markup=buttons.daily_claim(daily["amount"]))
        except Exception as e:
            print(f".daily_reminder send error <{user_id}> <{e}>")
        await asyncio.sleep(0.05)

    for _ in range(100):
        notice = game.throws.take_record_notice()
        if not notice:
            break
        user_id, friend_id, best, score = notice
        friend = game.users.get(friend_id)
        if friend:
            await notify(game.users.get(user_id), templator.get(
                "friend_beat_record", escape(friend_name(friend)), best, score))
            await asyncio.sleep(0.05)


async def reminder_notifier():
    while True:
        try:
            await send_reminders()
        except Exception as e:
            traceback.print_exc()
            utils.log_error(f".reminder_notifier error <{e}>")
        await asyncio.sleep(30)


async def throws_restore_notifier():
    """Messages players whose throws regenerated up to regen_cap after a throw (docs/API.md, 3.2)."""
    while True:
        await asyncio.sleep(RESTORE_CHECK_SECONDS)
        try:
            restored = game.throws.take_restored()
        except Exception as e:
            traceback.print_exc()
            utils.log_error(f".throws_restore_notifier error <{e}>")
            continue
        for user_id, balance in restored:
            user = game.users.get(user_id)
            # Players who only opened shared games have no private chat: the bot cannot write to them.
            if not user or not user.has_bot_chat():
                continue
            try:
                await bot.send_message(user.chat_id, templator.get("throws_restored", balance))
            except Exception as e:
                print(f".throws_restore_notifier send error <{user_id}> <{e}>")
            await asyncio.sleep(0.05)


STATS_MAINTENANCE_SECONDS = 60 * 60


async def stats_maintenance():
    """Archives closed months of game statistics and deletes old raw events (stats.StatsService.maintain)."""
    while True:
        try:
            report = await asyncio.to_thread(game.stats.maintain)
            if report["archived"] or report["deleted"]:
                print(f".stats_maintenance > archived <{report['archived']}> deleted <{report['deleted']}>")
        except Exception as e:
            traceback.print_exc()
            utils.log_error(f".stats_maintenance error <{e}>")
        await asyncio.sleep(STATS_MAINTENANCE_SECONDS)


async def bot_1():
    await bot.delete_webhook(drop_pending_updates=True)
    dp.message.outer_middleware(ActivityMiddleware())
    dp.callback_query.outer_middleware(ActivityMiddleware())
    dp.include_routers(commands.router, admins.router, callbacks.router, messages.router)
    dp.pre_checkout_query.register(process_pre_checkout)
    dp.message.register(success_payment, F.successful_payment)
    dp.message.register(write_access_allowed, F.write_access_allowed)
    await setup_mini_app_menu()
    await dp.start_polling(bot, default=DefaultBotProperties(parse_mode=ParseMode.HTML))


async def main():
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()

    def request_shutdown(signal_name):
        print(f"{signal_name} received, shutting down...")
        stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, request_shutdown, sig.name)
        except NotImplementedError:
            signal.signal(
                sig,
                lambda signal_number, _frame: loop.call_soon_threadsafe(
                    request_shutdown,
                    signal.Signals(signal_number).name
                )
            )

    bot_task = asyncio.create_task(bot_1(), name="bot_1")
    online_task = asyncio.create_task(online_check(), name="online_check")
    reminder_task = asyncio.create_task(reminder_notifier(), name="reminder_notifier")
    restore_task = asyncio.create_task(throws_restore_notifier(), name="throws_restore_notifier")
    stats_task = asyncio.create_task(stats_maintenance(), name="stats_maintenance")
    web_task = asyncio.create_task(run_web_server(game, bot, stop_event), name="web_server")
    stop_task = asyncio.create_task(stop_event.wait(), name="shutdown_signal")
    tasks = [bot_task, online_task, restore_task, reminder_task, stats_task, web_task]

    try:
        done, _pending = await asyncio.wait([*tasks, stop_task], return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            if task is stop_task or task.cancelled():
                continue
            exception = task.exception()
            if exception:
                raise exception
    finally:
        stop_task.cancel()
        for task in tasks:
            task.cancel()
        await asyncio.gather(stop_task, *tasks, return_exceptions=True)
        game.flush_info(force=True)
        await bot.session.close()


if __name__ == '__main__':
    # Routers import bot_main to access the running bot and shared user cache.
    sys.modules["bot_main"] = sys.modules[__name__]
    asyncio.run(main())
