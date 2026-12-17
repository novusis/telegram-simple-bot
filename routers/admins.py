import asyncio

from aiogram import F, Router
from aiogram.exceptions import TelegramBadRequest
from aiogram.filters import Command
from aiogram import types
from aiogram.types import BufferedInputFile, InlineKeyboardButton, InlineKeyboardMarkup

from data.game_config import GameConfig
from routers import admin_panel

router = Router()
router.include_router(admin_panel.router)


def user_is_admin(username):
    import bot_main
    game = bot_main.game
    user = game.get_user_by_username(username)
    return user and user.username in GameConfig.app('admins')


@router.message(Command('cc'))
async def cc(message: types.Message):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    username = message.from_user.username
    if user_is_admin(username):
        app_version = game.increment_app_url_version()
        await bot.send_message(message.chat.id, f"set web app version: {app_version}")


@router.message(Command('online'))
async def admin_online(message: types.Message):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    username = message.from_user.username
    if user_is_admin(username):
        usernames = game.cache_users.keys()
        online = f"Current online: {len(usernames)}"
        for username in usernames:
            user = game.cache_users[username].get_first()
            online += f"\n{user.name} <{username}> online: {game.cache_users[username].get_online_time()}"

        online += f"\nWaiting user action at {GameConfig.app('user_online_timeout_seconds')} seconds..."
        await bot.send_message(chat_id=message.chat.id, text=online, parse_mode=None)


@router.message(Command('cheats'))
async def admin_cheats(message: types.Message):
    import bot_main
    templator = bot_main.templator
    bot = bot_main.bot
    buttons = bot_main.buttons
    username = message.from_user.username
    if user_is_admin(username):
        await bot.send_message(message.chat.id, templator.get('cheats_text'), reply_markup=buttons.cheats())


@router.message(Command('analytic'))
async def admin_analytic(message: types.Message):
    if user_is_admin(message.from_user.username):
        await send_report(message, "analytic")


async def send_report(message, action, days=None):
    import bot_main
    import stats_report
    if action == "analytic":
        caption, image = bot_main.simple_analytics.get_report()
        await bot_main.bot.send_photo(chat_id=message.chat.id, photo=BufferedInputFile(image, 'graph.jpg'),
                                      caption=caption)
        return
    stats = bot_main.game.stats
    game = _default_game(stats)
    if action == "dashboard":
        await send_dashboard(bot_main.bot, stats, message.chat.id, game, days or 30)
        return
    text = await asyncio.to_thread(stats_report.text, stats, "overview", game, days)
    await message.answer(text, reply_markup=stats_keyboard(stats, "overview", game, days))


# ---------------------------------------------------------------------- game statistics (docs/API.md, stats.send)

STATS_PERIOD_LABELS = {1: "1д", 7: "7д", 30: "30д", None: "всё"}


def _stats_days(text):
    """Callback period: "0" is all time."""
    return int(text) if text.isdigit() and int(text) > 0 else None


def stats_keyboard(stats, view, game, days):
    """Views, periods, the dashboard and, in the archive, the months (CSV)."""
    from stats_report import PERIODS, VIEW_TITLES, VIEWS
    period = days or 0
    rows = []
    views = [InlineKeyboardButton(text=("• " if name == view else "") + VIEW_TITLES[name],
                                  callback_data=f"st|{name}|{game}|{period}") for name in VIEWS]
    rows += [views[:3], views[3:]]
    rows.append([InlineKeyboardButton(text=("• " if value == days else "") + STATS_PERIOD_LABELS[value],
                                      callback_data=f"st|{view}|{game}|{value or 0}") for value in PERIODS])
    if view == "archive":
        months = [month["month"] for month in stats.months(game)[:6]]
        if months:
            rows.append([InlineKeyboardButton(text=f"📄 {month}", callback_data=f"stm|{game}|{month}")
                         for month in months])
    games = stats.games()
    if len(games) > 1:
        rows.append([InlineKeyboardButton(text=("• " if name == game else "") + stats.config.title(name),
                                          callback_data=f"st|{view}|{name}|{period}") for name in games[:4]])
    rows.append([InlineKeyboardButton(text="🖼 Дашборд", callback_data=f"std|{game}|{period or 30}")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def _default_game(stats):
    games = stats.games()
    return games[0] if games else "rubber"


async def send_dashboard(bot, stats, chat_id, game, days):
    import stats_report
    image = await asyncio.to_thread(stats_report.dashboard, stats, game, days)
    name = f"{game}_dashboard_{stats.now()}.png"
    await bot.send_photo(chat_id=chat_id, photo=BufferedInputFile(image, name),
                         caption=f"📊 {stats.config.title(game)}: дашборд, активность за "
                                 f"{stats_report.period_title(days)}")
    # The photo is compressed by Telegram; the file keeps the small text readable.
    await bot.send_document(chat_id=chat_id, document=BufferedInputFile(image, name), disable_notification=True)


@router.message(Command('stats'))
async def admin_stats(message: types.Message):
    """/stats [days]: game statistics with view, period and dashboard buttons."""
    if not user_is_admin(message.from_user.username):
        return
    parts = (message.text or "").split()
    days = _stats_days(parts[1]) if len(parts) > 1 else 7
    await send_report(message, "stats", days)


@router.message(Command('dashboard'))
async def admin_dashboard(message: types.Message):
    """/dashboard [days]: one image with the current state of the game."""
    if not user_is_admin(message.from_user.username):
        return
    parts = (message.text or "").split()
    days = _stats_days(parts[1]) if len(parts) > 1 else 30
    await send_report(message, "dashboard", days)


@router.message(Command('stats_archive'))
async def admin_stats_archive(message: types.Message):
    """/stats_archive: archives closed months now and deletes old raw events (also done every hour)."""
    import bot_main
    if not user_is_admin(message.from_user.username):
        return
    report = await asyncio.to_thread(bot_main.game.stats.maintain)
    months = ", ".join(f"{game} {month}" for game, month in report["archived"]) or "нет новых"
    await message.answer(f"Архив: {months}. Удалено сырых событий: {report['deleted']}, "
                         f"идентификаторов пакетов: {report['batches']}.")


@router.callback_query(F.data.startswith("st|") | F.data.startswith("stm|") | F.data.startswith("std|"))
async def admin_stats_callback(callback: types.CallbackQuery):
    import bot_main
    import stats_report
    if not user_is_admin(callback.from_user.username):
        await callback.answer()
        return
    stats = bot_main.game.stats
    parts = callback.data.split("|")
    chat_id = callback.message.chat.id
    if parts[0] == "std" and len(parts) == 3:
        await callback.answer("Рисую дашборд…")
        await send_dashboard(bot_main.bot, stats, chat_id, parts[1], _stats_days(parts[2]) or 30)
        return
    if parts[0] == "stm" and len(parts) == 3:
        await callback.answer()
        data = await asyncio.to_thread(stats_report.month_csv, stats, parts[1], parts[2])
        await bot_main.bot.send_document(chat_id=chat_id,
                                         document=BufferedInputFile(data, f"{parts[1]}_{parts[2]}.csv"),
                                         caption=f"Сводка {stats.config.title(parts[1])} за {parts[2]}")
        return
    if parts[0] != "st" or len(parts) != 4 or parts[1] not in stats_report.VIEWS:
        await callback.answer()
        return
    view, game, days = parts[1], parts[2], _stats_days(parts[3])
    text = await asyncio.to_thread(stats_report.text, stats, view, game, days)
    await callback.answer()
    try:
        await callback.message.edit_text(text, reply_markup=stats_keyboard(stats, view, game, days))
    except TelegramBadRequest as error:
        # "message is not modified" when the same button is pressed again.
        if "not modified" not in error.message:
            raise


@router.channel_post()
async def channel_message(message: types.MessageOriginChannel):
    import bot_main
    game = bot_main.game
    bot = bot_main.bot
    channel_chat_id = message.chat.id
    channel_message_id = message.message_id

    if message.chat.id == GameConfig.app('news_channel_chat_id'):
        all_users = game.users.all()
        print(f".channel_message > news! <{message.text}>")
        for user in all_users:
            chat_id = user.chat_id
            count = 0
            if not user.bot:
                await bot.forward_message(chat_id=chat_id, from_chat_id=channel_chat_id, message_id=channel_message_id)
                count += 1
                if count % 45 == 0:
                    await asyncio.sleep(10)
            print(f".channel_message > ready to <{count}> messages")
        return

    if message.chat.id != GameConfig.app('content_channel_chat_id'):
        return

    all_users = game.users.all()
    for user in all_users:
        if not user.bot and user.username in GameConfig.app('admins'):
            chat_id = user.chat_id
            await bot.forward_message(chat_id=chat_id, from_chat_id=channel_chat_id, message_id=channel_message_id)
            await bot.send_message(chat_id=chat_id, text=f"<code>        \"channel_message_id\": {channel_message_id},</code>")


@router.message(Command("benchmarks", "bench_report", "bench_delete"))
async def admin_benchmarks(message: types.Message):
    from urllib.parse import urljoin
    from web import benchmarks

    if not message.from_user or not user_is_admin(message.from_user.username):
        return
    command, *args = message.text.split()
    command = command.split("@")[0]
    url = urljoin(GameConfig.app("app_url"), "/benchmarks")
    try:
        if command == "/bench_delete":
            if len(args) != 1:
                await message.answer("Удаление одного прогона • /bench_delete ID")
                return
            await asyncio.to_thread(benchmarks.delete, args[0])
            await message.answer("Удалён прогон " + args[0])
        elif command == "/bench_report":
            html = await asyncio.to_thread(benchmarks.report, args)
            link = url + ("?ids=" + ",".join(args) if args else "")
            await message.answer_document(BufferedInputFile(html.encode(), filename="rubber-benchmarks.html"),
                                          caption=link, parse_mode=None)
        else:
            if len(args) > 1 or args and not (args[0].isdigit() and 1 <= len(args[0]) <= 8 and int(args[0]) > 0):
                await message.answer("Список прогонов • /benchmarks 1")
                return
            page = int(args[0]) if args else 1
            rows, count = await asyncio.to_thread(benchmarks.listing, page)
            lines = [f"Прогоны Rubber · {count} · стр. {page}/{max(1, (count+14)//15)}", url]
            for row in rows:
                lines.append(f"{row['id'][:12]} · {row['created'][:16]} UTC · {row['quality']} · "
                             f"{row['version']} · {row['width']}×{row['height']}")
            lines.extend(["/benchmarks [страница]", "/bench_report [ID ID …]", "/bench_delete ID"])
            await message.answer("\n".join(lines), parse_mode=None)
    except ValueError:
        await message.answer("Проверьте ID в /benchmarks. Для отчёта выберите до 30 прогонов.")


@router.message(Command("cheaters", "cheat_ban", "cheat_unban"))
async def admin_cheats(message: types.Message):
    import bot_main

    if (message.chat.type != "private" or not message.from_user or
            not message.from_user.username or not user_is_admin(message.from_user.username)):
        return
    service = bot_main.game.throws
    raw, *args = message.text.split()
    command = raw.split("@")[0]
    if command == "/cheaters":
        page = int(args[0]) if args and args[0].isascii() and args[0].isdigit() and len(args[0]) <= 7 else 1
        page = max(1, page)
        lines = [f"Нарушения за текущий месяц UTC · стр. {page}"]
        for account, count, reasons, banned in service.flagged_players((page - 1) * 20):
            lines.append(f"{account} · {count} · {reasons}" + (" · бан" if banned else ""))
        lines.extend(["/cheaters [страница]", "/cheat_ban ID с 4 нарушений", "/cheat_unban ID"])
        await message.answer("\n".join(lines), parse_mode=None)
        return
    if len(args) != 1 or not args[0].isascii() or not args[0].isdigit():
        await message.answer("Укажите числовой Telegram ID из /cheaters")
        return
    ban = command == "/cheat_ban"
    if service.moderate(args[0], ban):
        await message.answer("Рекорды и новые бонусные броски отключены до конца месяца UTC." if ban else "Бан снят.")
    else:
        await message.answer("Нет четырёх нарушений за месяц." if ban else "Активного бана нет.")
