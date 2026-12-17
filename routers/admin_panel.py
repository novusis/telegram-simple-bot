import os
import secrets
import time
from pathlib import Path
from urllib.parse import urljoin

from aiogram import F, Router, types
from aiogram.filters import Command
from aiogram.types import InlineKeyboardButton as Button, InlineKeyboardMarkup

from data.game_config import GameConfig

router = Router()
REQUESTS = Path("/run/bot-requests")
STATUS = Path("/run/bot-status")
pending = {}

HELP = """<b>Администрирование</b>
Нажмите на команду, чтобы скопировать её.

<b>Сервер</b>
<code>/admin</code> — открыть это меню
<code>/deploy</code> — обновить сервер с подтверждением
<code>/deploy_status</code> — последняя выкладка и копия
<code>/backup</code> — сохранить базы в S3
<code>/cc</code> — обновить версию ссылки на игру
<code>/online</code> — кто в сети
<code>/cheats</code> — инструменты для тестирования

<b>Аналитика</b>
<code>/analytic</code> — график активности
<code>/stats 7</code> — статистика за N дней, 0 — всё время
<code>/dashboard 30</code> — дашборд за N дней
<code>/stats_archive</code> — архивировать месяцы и удалить старые события

<b>Прогоны и модерация</b>
<code>/benchmarks 1</code> — страница прогонов
<code>/bench_report</code> — отчёт, можно добавить ID через пробел
<code>/bench_delete ID</code> — удалить прогон
<code>/cheaters 1</code> — страница нарушений
<code>/cheat_ban ID</code> — заблокировать за нарушения
<code>/cheat_unban ID</code> — снять блокировку

<b>Команды игрока</b>
<code>/start</code> — начало игры
<code>/add_follower username</code> — добавить друга
<code>/remove_friend username</code> — убрать друга
<code>/show_followers</code> — список друзей
<code>/author</code> — автор
<code>/paysupport</code> — помощь с оплатой
<code>/delete</code> — удаление аккаунта"""


def button(text, action):
    return Button(text=text, callback_data="ops:" + action)


def menu():
    health = urljoin(GameConfig.app("app_url"), "/api/health")
    return InlineKeyboardMarkup(inline_keyboard=[
        [button("📈 Аналитика", "analytic"), button("📊 Статистика", "stats")],
        [button("🖼 Дашборд", "dashboard"), Button(text="🩺 /api/health", url=health)],
        [button("🚀 Деплой", "deploy"), button("💾 Бэкап", "backup")],
        [button("Состояние задач", "deploy_status")],
    ])


def enqueue(action, user_id):
    # Publish a complete request atomically. Never replace an unconsumed request.
    tmp = REQUESTS / secrets.token_hex(16)
    try:
        tmp.write_text(str(user_id))
        os.link(tmp, REQUESTS / action)
    except FileExistsError:
        return "Задача уже в очереди."
    except OSError:
        return "Нет связи с очередью на сервере. Проверьте настройку сервиса."
    finally:
        tmp.unlink(missing_ok=True)
    return "Запрос принят. Результат придёт отдельным сообщением."


def status():
    lines = []
    for action, title in (("deploy", "Деплой"), ("backup", "Копия")):
        try:
            result = (STATUS / action).read_text()
        except OSError:
            result = "нет данных"
        if (REQUESTS / action).exists() and not result.endswith("выполняется"):
            result = "в очереди"
        lines.append(f"{title} — {result}")
    return "\n".join(lines)


async def handle(message, actor, action):
    from routers import admins
    if (message.chat.type != "private" or message.chat.id != actor.id or not actor.username
            or not admins.user_is_admin(actor.username)):
        return
    if action == "admin":
        await message.answer(HELP, parse_mode="HTML", reply_markup=menu())
    elif action in ("stats", "dashboard", "analytic"):
        await admins.send_report(message, action, 7 if action == "stats" else None)
    elif action == "deploy_status":
        await message.answer(status(), parse_mode=None)
    elif action == "deploy":
        nonce = secrets.token_hex(8)
        pending[actor.id] = (nonce, time.monotonic() + 120)
        keyboard = InlineKeyboardMarkup(inline_keyboard=[[
            button("Обновить", "yes:" + nonce), button("Отмена", "no:" + nonce)]])
        await message.answer("Выложить последнюю версию из настроенной на сервере ветки? "
                             "Бот ненадолго перезапустится. Подтверждение действует 2 минуты.",
                             reply_markup=keyboard)
    elif action == "backup":
        await message.answer(enqueue(action, actor.id))
    elif action.startswith(("yes:", "no:")):
        answer, nonce = action.split(":", 1)
        expected, expires = pending.get(actor.id, (None, 0))
        if nonce != expected or time.monotonic() >= expires:
            await message.answer("Подтверждение устарело. Повторите /deploy.")
            return
        del pending[actor.id]
        result = enqueue("deploy", actor.id) if answer == "yes" else "Выкладка отменена."
        await message.edit_text(result)


@router.message(Command("admin", "deploy", "backup", "deploy_status"), F.chat.type == "private")
async def command(message: types.Message):
    await handle(message, message.from_user, message.text.split()[0].split("@")[0][1:])


@router.callback_query(F.data.startswith("ops:"))
async def callback(query: types.CallbackQuery):
    await query.answer()
    if isinstance(query.message, types.Message) and query.message.chat.type == "private":
        await handle(query.message, query.from_user, query.data[4:])
