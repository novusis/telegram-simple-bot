import sys

from aiogram import Router
from aiogram.filters import CommandStart, CommandObject, Command
from aiogram import types

import utils

router = Router()


@router.message(CommandStart())
async def start(message: types.Message, command: CommandObject):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator

    args = command.args or ""
    sys.stdout.flush()

    try:
        # The version message carries the reply keyboard, so the next message can have inline buttons.
        await bot.send_message(chat_id=message.chat.id, text=f'<code><b>beta v{bot_main.VERSION}</b></code>', reply_markup=bot_main.main_menu())
        existing = game.get_user(message.from_user.id, False)
        # The inviter bonus is credited on the first start of the private chat with the bot, also for
        # players who played shared games before (docs/API.md, section 3.2).
        first_bot_start = message.chat.type == "private" and not (existing and existing.has_bot_chat())
        user = game.get_self_user(message.from_user.id, message.chat.id)
        is_new = user is None
        if is_new:
            user = await registration(message, notify=False)
            game.throws.record_activity(user.id)

        # Referral links are applied after registration, when it is known whether the player is new.
        if args.startswith("ref_"):
            if await apply_invite(message.chat.id, user, args[4:], first_bot_start):
                return
        elif args.startswith("f="):
            if await add_follower(message.chat.id, user, args[2:]):
                return
        if first_bot_start:
            # The sharer of the first game message the player opened before starting the bot.
            # Nothing is credited when a ref_ link above already credited an inviter.
            pending_inviter = game.throws.take_pending_referral(user.id)
            if pending_inviter is not None:
                await reward_inviter(user, pending_inviter, True)

        status, markup = bot_main.throws_status_message(user)
        if is_new:
            await bot_main.send_info_message(message.chat.id, templator.get('start_first', message.from_user.username) + "\n" + status, markup)
        else:
            await bot_main.send_info_message(message.chat.id, templator.get('start_welcome_back', user.name, status), markup)
            bot_main.simple_analytics.set_player(message.from_user.id)
        await bot.send_game(message.chat.id, bot_main.GameConfig.app('short_game_name'))
    except Exception as e:
        bot_main.traceback.print_exc()
        print(f"\033[91m.start > ERROR <{e}>\033[0m")


async def apply_invite(chat_id, user, code, first_bot_start):
    """Handles /start ref_<code>. Returns True when the start flow should stop (self-invite)."""
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    inviter_id = game.throws.resolve_referral_code(code)
    if inviter_id is None:
        utils.log_error(f"apply_invite: unknown referral code <{code}>")
        return False
    if inviter_id == user.id:
        await bot.send_message(chat_id, templator.get("follower_himself_error", await bot_main.invite_url_for(user)))
        return True

    # The remover opening the removed friend's link lifts the removal, unless the remover declined
    # a request: that is lifted only in "Not friends" (add_follower then points there).
    # The removed player opening the remover's link sends a friend request (add_follower).
    if game.throws.restore_removed_friend(user.id, inviter_id):
        inviter = game.users.get(inviter_id)
        if inviter:
            await bot.send_message(chat_id, templator.get("friend_restored", bot_main.escape(bot_main.friend_name(inviter))))
    await add_follower(chat_id, user, inviter_id)
    await reward_inviter(user, inviter_id, first_bot_start)
    return False


async def reward_inviter(user, inviter_id, first_bot_start):
    """Credits invite_bonus to the inviter once (throws.apply_referral) and notifies the inviter."""
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    bonus, inviter_throws = game.throws.apply_referral(inviter_id, user.id, user.external_id, first_bot_start)
    if bonus:
        inviter = game.users.get(inviter_id)
        if inviter and inviter.has_bot_chat():
            try:
                await bot.send_message(inviter.chat_id, templator.get(
                    "invite_bonus_received", bot_main.escape(user.name or user.username or ""), bonus, inviter_throws["balance"]))
            except Exception as e:
                print(f".reward_inviter notify error <{e}>")


@router.message(Command('add_follower'))
async def add_follower_command(message: types.Message):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    print(f".add_follower > message <{message.text}>")
    username = message.from_user.username
    user = game.get_user(message.from_user.id)
    if user:
        split = message.text.strip().split(" ", 1)
        if len(split) == 1 or split[1] == "":
            await bot.send_message(message.chat.id, templator.get("username_is_empty"))
            return
        follower_username = split[1]
        user_to_follower = game.get_user_by_username(follower_username)
        if user_to_follower:
            await add_follower(message.chat.id, user, user_to_follower.id)
        else:
            utils.log_error(f"add_follower_command error: no user for follow <{follower_username}>")
    else:
        await bot.send_message(message.chat.id, templator.get("error_no_user", username))
        return


@router.message(Command('remove_friend'))
async def remove_friend_command(message: types.Message):
    """/remove_friend shows the friends to choose from; /remove_friend <@username or name> asks to confirm."""
    import bot_main
    game = bot_main.game
    templator = bot_main.templator
    user = game.get_user(message.from_user.id)
    if not user:
        await message.answer(templator.get("error_no_user", message.from_user.username))
        return
    split = (message.text or "").strip().split(" ", 1)
    query = split[1].strip() if len(split) > 1 else ""
    if not query:
        text, markup = bot_main.remove_friend_view(user, 0)
    else:
        friend = bot_main.find_friend(user, query)
        if friend is None:
            await message.answer(templator.get("friend_not_found", bot_main.escape(query)))
            return
        text, markup = bot_main.remove_friend_confirm_view(user, friend.id)
    await message.answer(text, reply_markup=markup, disable_web_page_preview=True)


@router.message(Command('delete'))
async def delete(message: types.Message):
    import bot_main
    game = bot_main.game
    templator = bot_main.templator
    user = game.get_user(message.from_user.id)
    if user:
        await message.answer(templator.get("delete_user", user.get_username_or_name()), reply_markup=bot_main.buttons.delete_user())
    else:
        await message.answer(templator.get("error_no_user", message.from_user.username))


@router.message(Command('show_followers'))
async def show_followers_command(message: types.Message):
    import bot_main
    await bot_main.show_followers(message.chat.id, message.from_user.id)


@router.message(Command('author'))
async def author_command(message: types.Message):
    import bot_main
    templator = bot_main.templator
    await message.reply(templator.get("about_info"), reply_markup=bot_main.buttons.sponsor("Sponsor Co-life", 'https://co-lifeprofit.tilda.ws/'))


# @dp.message(Command('help'))
# async def help_command(message: types.Message):
#     # await bot.send_message(message.chat.id, template_engine.get("help_text"))
#     # {0} levels in location 
#     # {1} enemies 
#     # {2} start lives 
#     # {3} start coins
#     # {4} start armor 
#     # {5} items
#     difficulty_step = GameConfig.get_game_level_config()['difficulty_step']
#     enemies = [template_engine.get(f"slot_icon_{i}") for i in GameConfig.get_enemies_config().keys()]
#     start_lives = GameConfig.get_user_config()['start_lives']
#     start_coins = GameConfig.get_user_config()['start_coins']
#     start_armor = GameConfig.get_user_config()['start_armor']
#     items = [f"{make_item_text(i)}" for i in GameConfig.get_items()]
#     enemies_full = [f"{template_engine.get('help_enemy', template_engine.get(f'slot_icon_{enemy}'), GameConfig.get_enemies_config()[enemy].get('name', ''), GameConfig.get_enemies_config()[enemy].get('damage', 1))}\n"
#                     for enemy in GameConfig.get_enemies_config()]
# 
#     await bot.send_message(message.chat.id, template_engine.get("help_text2", difficulty_step, "".join(enemies), start_lives, start_coins, start_armor, "".join(items), "".join(enemies_full)))


@router.message(Command('paysupport'))
async def pay_support_command(message: types.Message):
    import bot_main
    await bot_main.bot.send_message(message.chat.id, bot_main.templator.get('paysupport'))


async def start_game(message: types.Message):
    import bot_main
    game = bot_main.game
    user = game.get_self_user(message.from_user.id, message.chat.id)
    if user:
        await start_new_game(message.chat.id, message.from_user.id)
    else:
        await registration(message)


async def start_new_game(chat_id, external_id):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    user = game.get_user(external_id)
    if user:
        # level = game.get_level(user)
        # if level.map_level != 1:
        #     markup = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="YES", callback_data=f"yes_restart"),
        #                                                     InlineKeyboardButton(text="NO", callback_data=f"no_restart")]])
        #     await bot.send_message(chat_id, template_engine.get("restart_question"), reply_markup=markup)
        #     return
        # await bot.send_message(chat_id, template_engine.get("play_the_game", user.name))
        # await make_game_level(chat_id, user)
        status, markup = bot_main.throws_status_message(user)
        await bot.send_message(chat_id, templator.get("play_the_game", user.username, status), reply_markup=markup)
        bot_main.simple_analytics.set_player(user.external_id)
    else:
        await bot.send_message(chat_id, templator.get("error_no_user", external_id))
        return


async def registration(message, notify=True):
    import bot_main
    game = bot_main.game
    templator = bot_main.templator
    user = game.register_user(message.from_user.id, message.from_user.username, message.from_user.first_name, message.chat.id)
    bot_main.simple_analytics.set_player(user.external_id)
    if notify:
        status, markup = bot_main.throws_status_message(user)
        await message.answer(templator.get("new_registration", user.external_id) + "\n" + status, reply_markup=markup)
    return user
    # analytics.new_registration(message.from_user.id)



async def add_follower(chat_id, user, user_to_follower_id, double=True):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    templator = bot_main.templator
    user_to_follow = game.users.get(user_to_follower_id)
    if user_to_follow:
        if user.id == user_to_follow.id:
            await bot.send_message(chat_id, templator.get("follower_himself_error", await bot_main.invite_url_for(user)))
            return True
        if game.throws.friendship_blocked(user.id, user_to_follow.id):
            # Removed from friends: only the remover brings the friendship back ("Not friends",
            # the removed friend's invite link or Accept in a request).
            name = bot_main.escape(bot_main.friend_name(user_to_follow))
            if game.throws.friendship_blocked_by(user.id, user_to_follow.id):
                await bot.send_message(chat_id, templator.get("friend_add_removed_by_you", name))
            else:
                await bot_main.send_friend_request(chat_id, user, user_to_follow)
            return False
        if game.add_user_to_followers(user, user_to_follow):
            await bot.send_message(chat_id, templator.get("added_follower", user_to_follow.name))
        else:
            await bot.send_message(chat_id, templator.get("user_exists_followers", user_to_follow.name))
        if double:
            if game.add_user_to_followers(user_to_follow, user) and user_to_follow.chat_id:
                try:
                    await bot.send_message(user_to_follow.chat_id, templator.get("added_follower", user.name))
                except Exception as e:
                    print(f".add_follower notify error <{e}>")
    else:
        print(f".add_follower > {templator.get('error_no_user', user_to_follower_id)}")
        # await bot.send_message(chat_id, template_engine.get("error_no_user", follower_username))
        pass
    return False
