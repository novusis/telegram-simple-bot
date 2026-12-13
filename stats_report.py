"""Bot views of game statistics: texts for /stats, the monthly archive as CSV and the dashboard image.

Data comes from stats.StatsService; what is shown (funnels, tables, totals) is configured in
data/stats_config.json. Texts are Telegram HTML and stay under the 4096 character limit.
"""

import csv
import io
import textwrap
from html import escape

VIEWS = ("overview", "funnels", "tables", "markers", "events", "archive")
VIEW_TITLES = {
    "overview": "Обзор",
    "funnels": "Воронки",
    "tables": "Уровни",
    "markers": "Маркеры",
    "events": "События",
    "archive": "Архив",
}
PERIODS = (1, 7, 30, None)
TELEGRAM_LIMIT = 4000

# Dark chart theme, steps of the reference palette (dataviz skill, references/palette.md).
SURFACE = "#191919"
PANEL = "#222222"
GRID = "#383838"
TEXT = "#efefef"
TEXT_2 = "#9c9c9c"
SERIES = ("#338ced", "#e76624", "#00a888", "#d28e05")
# Ordinal blue ramp for funnel steps on the dark surface: no darker than step 600.
FUNNEL_RAMP = ("#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac")


def period_title(days):
    if days is None:
        return "всё время"
    if days == 1:
        return "сутки"
    return f"{days} дн."


def fmt(value, digits=1):
    if value is None:
        return "—"
    if isinstance(value, float):
        if abs(value) >= 100 or value.is_integer():
            value = int(round(value))
        else:
            return f"{value:.{digits}f}"
    if isinstance(value, int) and abs(value) >= 10000:
        return f"{value:,}".replace(",", " ")
    return str(value)


def duration(seconds):
    seconds = int(seconds or 0)
    hours, rest = divmod(seconds, 3600)
    minutes = rest // 60
    if hours >= 24:
        return f"{hours // 24}д {hours % 24}ч"
    if hours:
        return f"{hours}ч {minutes:02d}м"
    return f"{minutes}м {seconds % 60:02d}с"


def percent(part, whole):
    return f"{100 * part / whole:.0f}%" if whole else "—"


def _clip(text):
    """Cuts a long text at a line break; an open <pre> block is closed."""
    if len(text) <= TELEGRAM_LIMIT:
        return text
    text = text[:TELEGRAM_LIMIT - 20].rsplit("\n", 1)[0] + "\n…"
    if text.count("<pre>") > text.count("</pre>"):
        text += "</pre>"
    return text


def _funnel_lines(steps):
    lines = []
    top = steps[0][1] if steps else 0
    previous = None
    for title, players in steps:
        drop = f" (−{percent(previous - players, previous)})" if previous else ""
        lines.append(f"{escape(title)}: <b>{players}</b> · {percent(players, top)}{drop}")
        previous = players
    return lines


def _table_lines(title, columns, rows):
    header = ["Этап"] + columns
    cells = [[stage] + [fmt(value) for value in values] for stage, values in rows]
    widths = [max(len(str(row[i])) for row in [header] + cells) for i in range(len(header))]
    lines = [f"<b>{escape(title)}</b>", "<pre>"]
    for row in [header] + cells:
        lines.append(escape("  ".join(str(cell).ljust(widths[i]) for i, cell in enumerate(row)).rstrip()))
    lines.append("</pre>")
    return lines


def text(stats, view, game, days):
    """Telegram HTML text of one view."""
    title = escape(stats.config.title(game))
    head = f"📊 <b>{title}</b> · {VIEW_TITLES.get(view, view)} · {period_title(days)}"
    lines = [head, ""]
    if view == "overview":
        overview = stats.overview(game, days)
        lines += [
            f"Игроков: <b>{overview['players']}</b> (новых {overview['new_players']})",
            f"Сессий: <b>{overview['sessions']}</b>",
            f"Время в игре: <b>{duration(overview['seconds'])}</b>, на игрока {duration(overview['seconds_per_player'])}",
            f"Средний FPS: <b>{fmt(overview['fps'])}</b>",
        ]
        if overview["time_by_area"]:
            lines.append("Время по разделам: " + ", ".join(
                f"{escape(area)} {duration(seconds)}" for area, seconds in overview["time_by_area"].items()))
        lines.append("")
        lines += [f"{escape(name)}: <b>{fmt(value)}</b>" for name, value in stats.totals(game, days)]
        if overview["versions"]:
            lines += ["", "Версии: " + ", ".join(f"{escape(version or '?')} ({count})"
                                                 for version, count in overview["versions"])]
    elif view == "funnels":
        for name, (funnel_title, steps) in stats.funnels(game, days).items():
            lines.append(f"<b>{escape(funnel_title)}</b>")
            lines += _funnel_lines(steps) or ["нет шагов"]
            lines.append("")
        lines.append("<i>% — доля от первого шага, (−%) — потеря на шаге.</i>")
    elif view == "tables":
        for name, table in stats.tables(game, days).items():
            if table:
                lines += _table_lines(*table)
    elif view == "markers":
        days = days or stats.config.raw_days
        events = [event for event, _mode, _count, _players in stats.events(game, days)][:6]
        found = False
        for event in events:
            tags = stats.tags(game, event, days)
            if not tags:
                continue
            found = True
            lines.append(f"<b>{escape(event)}</b>")
            for key, values in tags.items():
                total = sum(count for _value, count in values) or 1
                lines.append(f"  {escape(key)}: " + ", ".join(
                    f"{escape(value or '∅')} {percent(count, total)}" for value, count in values))
        if not found:
            lines.append("Маркеров за период нет.")
    elif view == "events":
        days = days or stats.config.raw_days
        rows = stats.events(game, days)
        if not rows:
            lines.append("Событий за период нет.")
        for event, mode, count, players in rows[:40]:
            mode_text = f" [{escape(mode)}]" if mode else ""
            lines.append(f"<code>{escape(event)}</code>{mode_text}: {count} · игроков {players}")
        count, oldest = stats.raw_range()
        lines += ["", f"<i>Сырых событий в базе: {count}, хранятся {stats.config.raw_days} дн.</i>"]
    elif view == "archive":
        months = stats.months(game)
        if not months:
            lines.append("Архив пуст: месяц архивируется после его окончания.")
        for month in months[:24]:
            summary = month["summary"]
            fps = summary.get("frames", 0) / summary["time"] if summary.get("time") else None
            totals = ", ".join(f"{escape(name)} {fmt(value)}" for name, value in summary.get("totals", [])[:4])
            lines.append(f"<b>{month['month']}</b>: игроков {month['players']} (новых {month['new_players']}), "
                         f"событий {month['events']}, время {duration(summary.get('time'))}, FPS {fmt(fps)}")
            if totals:
                lines.append(f"  {totals}")
            for funnel in summary.get("funnels", {}).values():
                steps = funnel["steps"]
                if steps:
                    lines.append(f"  {escape(funnel['title'])}: " + " → ".join(str(players) for _t, players in steps))
        lines += ["", "<i>Подробная сводка месяца — кнопкой с месяцем (CSV).</i>"]
    return _clip("\n".join(lines))


def month_csv(stats, game, month):
    """Archived month as CSV: one row per (event, mode, stage) with numbers and top tags."""
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["month", "game", "event", "mode", "stage", "players", "events", "number",
                     "n", "sum", "min", "max", "avg", "tags"])
    for event, mode, stage, players, count, nums, tags in stats.month_rows(game, month):
        tag_text = "; ".join(f"{key}=" + ",".join(f"{value}:{n}" for value, n in values.items())
                             for key, values in tags.items())
        if not nums:
            writer.writerow([month, game, event, mode, stage, players, count, "", "", "", "", "", "", tag_text])
        for key, stat in sorted(nums.items()):
            writer.writerow([month, game, event, mode, stage, players, count, key, stat["n"], stat["s"],
                             stat["lo"], stat["hi"], round(stat["s"] / stat["n"], 3) if stat["n"] else "", tag_text])
            tag_text = ""
    for summary_month in stats.months(game):
        if summary_month["month"] != month:
            continue
        for funnel in summary_month["summary"].get("funnels", {}).values():
            for index, (title, players) in enumerate(funnel["steps"]):
                writer.writerow([month, game, "funnel:" + funnel["title"], "", f"{index + 1}. {title}", players,
                                 "", "", "", "", "", "", "", ""])
    return output.getvalue().encode("utf-8-sig")


# ---------------------------------------------------------------------- dashboard

def _style_axes(ax, title):
    ax.set_facecolor(PANEL)
    ax.set_title(title, color=TEXT, fontsize=13, loc="left", pad=10, fontweight="bold")
    ax.tick_params(colors=TEXT_2, labelsize=9, length=0)
    for spine in ax.spines.values():
        spine.set_visible(False)
    ax.grid(axis="x", color=GRID, linewidth=0.6)
    ax.set_axisbelow(True)


def _empty(ax, message="нет данных"):
    ax.text(0.5, 0.5, message, color=TEXT_2, ha="center", va="center", transform=ax.transAxes, fontsize=11)
    ax.set_xticks([])
    ax.set_yticks([])


def _funnel(ax, title, steps):
    _style_axes(ax, title)
    if not steps or not steps[0][1]:
        _empty(ax)
        return
    labels = [step_title for step_title, _ in steps][::-1]
    values = [players for _, players in steps][::-1]
    top = steps[0][1]
    colors = [FUNNEL_RAMP[min(i, len(FUNNEL_RAMP) - 1)] for i in range(len(steps))][::-1]
    bars = ax.barh(labels, values, color=colors, height=0.72, edgecolor=PANEL, linewidth=2)
    limit = max(values) or 1
    ax.set_xlim(0, limit * 1.28)
    previous = None
    for bar, (_step, players) in zip(bars[::-1], steps):
        drop = f"  −{percent(previous - players, previous)}" if previous else ""
        ax.text(bar.get_width() + limit * 0.01, bar.get_y() + bar.get_height() / 2,
                f"{players} · {percent(players, top)}{drop}", va="center", color=TEXT, fontsize=9)
        previous = players
    ax.tick_params(axis="y", labelcolor=TEXT, labelsize=9)
    ax.set_xticks([])


def _kpis(ax, items):
    from matplotlib.patches import FancyBboxPatch
    ax.set_facecolor(SURFACE)
    ax.axis("off")
    count = len(items)
    for i, (label, value) in enumerate(items):
        x = (i + 0.5) / count
        ax.add_patch(FancyBboxPatch(
            (i / count + 0.004, 0.05), 1 / count - 0.008, 0.9, boxstyle="round,pad=0,rounding_size=0.04",
            transform=ax.transAxes, facecolor=PANEL, edgecolor="none"))
        ax.text(x, 0.6, value, color=TEXT, ha="center", va="center", fontsize=20, fontweight="bold",
                transform=ax.transAxes)
        ax.text(x, 0.24, label, color=TEXT_2, ha="center", va="center", fontsize=9.5, transform=ax.transAxes)


def _table(ax, table):
    if not table:
        _style_axes(ax, "")
        _empty(ax)
        return
    title, columns, rows = table
    ax.set_facecolor(SURFACE)
    ax.axis("off")
    ax.set_title(title, color=TEXT, fontsize=13, loc="left", pad=10, fontweight="bold")
    if not rows:
        _empty(ax)
        return
    cells = [[stage] + [fmt(value) for value in values] for stage, values in rows]
    headers = ["Этап"] + [textwrap.fill(column, 9) for column in columns]
    drawn = ax.table(cellText=cells, colLabels=headers, loc="upper left", cellLoc="right",
                     colLoc="right", bbox=[0, 0, 1, 1])
    drawn.auto_set_font_size(False)
    drawn.set_fontsize(9)
    for (row, column), cell in drawn.get_celld().items():
        cell.set_edgecolor(SURFACE)
        cell.set_linewidth(2)
        cell.set_facecolor(PANEL if row % 2 else "#2a2a2a")
        cell.get_text().set_color(TEXT_2 if row == 0 else TEXT)
        if row == 0:
            cell.get_text().set_fontsize(8.5)
        if column == 0:
            cell.get_text().set_horizontalalignment("left")
            cell._loc = "left"


def dashboard(stats, game, days=30):
    """One PNG with the current state of a game: KPIs, funnels, activity, distances, boosters, levels,
    archive history. ``days`` is the window of the activity panels; funnels and levels are for all time."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.gridspec import GridSpec

    window = days or stats.config.raw_days
    overview_all = stats.overview(game)
    overview = stats.overview(game, window)
    totals = dict(stats.totals(game, window))
    funnels = stats.funnels(game)
    tables = stats.tables(game)
    daily = stats.daily(game, min(window, stats.config.raw_days))
    histogram = stats.histogram(game, window)
    breakdown = stats.breakdown(game, window)
    months = stats.months(game)[:12][::-1]

    fig = plt.figure(figsize=(16, 22), dpi=100, facecolor=SURFACE)
    grid = GridSpec(6, 2, figure=fig, height_ratios=[0.55, 1.5, 1.1, 1.1, 1.25, 1.0],
                    hspace=0.42, wspace=0.28, left=0.11, right=0.97, top=0.94, bottom=0.03)
    now = stats.now()
    from datetime import datetime, timezone
    stamp = datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    fig.text(0.03, 0.975, f"{stats.config.title(game)} — дашборд", color=TEXT, fontsize=24, fontweight="bold")
    fig.text(0.03, 0.958, f"{stamp} · активность за {period_title(window)}, воронки и уровни за всё время · "
             f"всего игроков {overview_all['players']}", color=TEXT_2, fontsize=11)

    kpis = [
        ("Игроков за период", fmt(overview["players"])),
        ("Новых", fmt(overview["new_players"])),
        ("Сессий", fmt(overview["sessions"])),
        ("Время в игре", duration(overview["seconds"])),
        ("Средний FPS", fmt(overview["fps"])),
        ("Бросков", fmt(totals.get("Бросков"))),
        ("Бустеров", fmt(totals.get("Бустеров собрано"))),
        ("Бомб", fmt(totals.get("Бомб взорвано"))),
    ]
    _kpis(fig.add_subplot(grid[0, :]), kpis)

    funnel_items = list(funnels.values())[:3] or [("—", [])]
    funnel_grid = grid[1, :].subgridspec(1, len(funnel_items), wspace=0.55)
    for column, (title, steps) in enumerate(funnel_items):
        _funnel(fig.add_subplot(funnel_grid[0, column]), f"Воронка: {title}", steps)

    ax = fig.add_subplot(grid[2, 0])
    _style_axes(ax, "Игроки по дням")
    ax.grid(axis="x", visible=False)
    ax.grid(axis="y", color=GRID, linewidth=0.6)
    if any(active for _day, active, _new, _runs in daily):
        x = range(len(daily))
        ax.plot(x, [row[1] for row in daily], color=SERIES[0], linewidth=2, label="активные", zorder=3)
        ax.plot(x, [row[2] for row in daily], color=SERIES[1], linewidth=2, label="новые", zorder=2)
        step = max(1, len(daily) // 8)
        ax.set_xticks(list(x)[::step], [row[0][5:] for row in daily][::step])
        ax.set_ylim(bottom=0)
        legend = ax.legend(frameon=False, loc="upper left", fontsize=9)
        for item in legend.get_texts():
            item.set_color(TEXT)
    else:
        _empty(ax)

    ax = fig.add_subplot(grid[2, 1])
    _style_axes(ax, "Броски по дням")
    ax.grid(axis="x", visible=False)
    ax.grid(axis="y", color=GRID, linewidth=0.6)
    if any(runs for *_rest, runs in daily):
        ax.bar(range(len(daily)), [row[3] for row in daily], color=SERIES[0], width=0.8, edgecolor=PANEL,
               linewidth=1)
        step = max(1, len(daily) // 8)
        ax.set_xticks(list(range(len(daily)))[::step], [row[0][5:] for row in daily][::step])
    else:
        _empty(ax)

    ax = fig.add_subplot(grid[3, 0])
    if histogram:
        title, bins, _best = histogram
        _style_axes(ax, f"{title}, броски за {period_title(window)}")
        ax.grid(axis="x", visible=False)
        ax.grid(axis="y", color=GRID, linewidth=0.6)
        if any(count for _label, count in bins):
            bars = ax.bar([label for label, _ in bins], [count for _, count in bins], color=SERIES[2], width=0.78,
                          edgecolor=PANEL, linewidth=2)
            total = sum(count for _label, count in bins)
            for bar, (_label, count) in zip(bars, bins):
                if count:
                    ax.text(bar.get_x() + bar.get_width() / 2, bar.get_height(), percent(count, total),
                            ha="center", va="bottom", color=TEXT, fontsize=8)
            ax.tick_params(axis="x", rotation=35)
        else:
            _empty(ax)
    else:
        _style_axes(ax, "Распределение")
        _empty(ax)

    ax = fig.add_subplot(grid[3, 1])
    if breakdown:
        title, items = breakdown
        _style_axes(ax, f"{title}, за {period_title(window)}")
        if items:
            items = items[:10][::-1]
            bars = ax.barh([name.upper() for name, _ in items], [value for _, value in items], color=SERIES[0],
                           height=0.7, edgecolor=PANEL, linewidth=2)
            limit = max(value for _, value in items) or 1
            ax.set_xlim(0, limit * 1.15)
            for bar, (_name, value) in zip(bars, items):
                ax.text(bar.get_width() + limit * 0.01, bar.get_y() + bar.get_height() / 2, fmt(value),
                        va="center", color=TEXT, fontsize=9)
            ax.set_xticks([])
            ax.tick_params(axis="y", labelcolor=TEXT)
        else:
            _empty(ax)
    else:
        _style_axes(ax, "Бустеры")
        _empty(ax)

    table_items = list(tables.values())
    for column in range(2):
        _table(fig.add_subplot(grid[4, column]), table_items[column] if column < len(table_items) else None)

    ax = fig.add_subplot(grid[5, 0])
    _style_axes(ax, "История по месяцам (архив): игроки")
    ax.grid(axis="x", visible=False)
    ax.grid(axis="y", color=GRID, linewidth=0.6)
    if months:
        labels = [month["month"] for month in months]
        positions = range(len(months))
        width = 0.38
        ax.bar([p - width / 2 for p in positions], [month["players"] for month in months], width,
               color=SERIES[0], label="активные", edgecolor=PANEL, linewidth=1)
        ax.bar([p + width / 2 for p in positions], [month["new_players"] for month in months], width,
               color=SERIES[1], label="новые", edgecolor=PANEL, linewidth=1)
        ax.set_xticks(list(positions), labels, rotation=35)
        ax.set_ylim(0, max(max(month["players"], month["new_players"]) for month in months) * 1.25 or 1)
        legend = ax.legend(frameon=False, loc="upper right", ncol=2, fontsize=9)
        for item in legend.get_texts():
            item.set_color(TEXT)
    else:
        _empty(ax, "архив пуст: месяц попадает сюда после окончания")

    ax = fig.add_subplot(grid[5, 1])
    _style_axes(ax, f"Время по разделам, за {period_title(window)}")
    areas = list(overview["time_by_area"].items())[:6][::-1]
    if areas:
        bars = ax.barh([area for area, _ in areas], [seconds / 3600 for _, seconds in areas], color=SERIES[2],
                       height=0.65, edgecolor=PANEL, linewidth=2)
        limit = max(seconds for _, seconds in areas) / 3600 or 1
        ax.set_xlim(0, limit * 1.25)
        for bar, (_area, seconds) in zip(bars, areas):
            ax.text(bar.get_width() + limit * 0.01, bar.get_y() + bar.get_height() / 2, duration(seconds),
                    va="center", color=TEXT, fontsize=9)
        ax.set_xticks([])
        ax.tick_params(axis="y", labelcolor=TEXT)
    else:
        _empty(ax)
    versions = ", ".join(f"{version or '?'}: {count}" for version, count in overview["versions"])
    if versions:
        ax.text(0, -0.12, f"Версии клиента: {versions}", color=TEXT_2, fontsize=9, transform=ax.transAxes)

    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", facecolor=SURFACE)
    plt.close(fig)
    return buffer.getvalue()


__all__ = ["VIEWS", "VIEW_TITLES", "PERIODS", "text", "month_csv", "dashboard", "period_title"]
