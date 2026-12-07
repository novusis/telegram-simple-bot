from urllib.parse import urlencode

from aiogram import types
from aiogram.types import InlineKeyboardButton, KeyboardButton
from aiogram.utils.keyboard import InlineKeyboardBuilder, ReplyKeyboardBuilder


class Keyboards:
    def __init__(self, game, templator):
        self.game = game
        self.templator = templator

    def main_menu(self, start_game, bonuses, friends, records):
        builder = ReplyKeyboardBuilder()
        builder.row(types.KeyboardButton(text=start_game))
        builder.row(KeyboardButton(text=bonuses), KeyboardButton(text=friends))
        builder.row(KeyboardButton(text=records))
        return builder.as_markup(resize_keyboard=False)

    def delete_user(self):
        return types.InlineKeyboardMarkup(inline_keyboard=[[types.InlineKeyboardButton(text='Yes', callback_data=f'delete_user_yes'),
                                                            types.InlineKeyboardButton(text='No', callback_data=f'delete_user_no')]])

    def _claim_and_shop(self, builder, claim_amount, shop):
        if claim_amount > 0:
            # "|new": the result goes to a new message and the screen with the button stays as is.
            builder.row(InlineKeyboardButton(text=self.templator.get('daily_claim_button', claim_amount), callback_data='daily_claim|new'))
        if shop:
            for product_id, product in self.game.throws.config.shop_products():
                builder.row(InlineKeyboardButton(
                    text=self.templator.get("action_throws_shop_item", product["count"], product["stars"]),
                    callback_data=f'buy_throws|{product_id}'))

    def throws_status(self, claim_amount=0, shop=True):
        """Claim button for the daily friends bonus (when available) and the throws shop."""
        builder = InlineKeyboardBuilder()
        self._claim_and_shop(builder, claim_amount, shop)
        return builder.as_markup()

    def _pages_row(self, builder, action, page, pages):
        if pages > 1:
            builder.row(
                InlineKeyboardButton(text=self.templator.get('page_prev'), callback_data=f'{action}|{max(0, page - 1)}'),
                InlineKeyboardButton(text=self.templator.get('page_label', page + 1, pages), callback_data='noop'),
                InlineKeyboardButton(text=self.templator.get('page_next'), callback_data=f'{action}|{min(pages - 1, page + 1)}'),
            )

    def pager(self, action, page, pages, claim_amount=0, remove_friends=False):
        """Page buttons (callback ``<action>|<page>``) plus the daily claim button when available.
        remove_friends adds the button that opens the list for removing a friend."""
        builder = InlineKeyboardBuilder()
        self._pages_row(builder, action, page, pages)
        if remove_friends:
            builder.row(InlineKeyboardButton(text=self.templator.get('button_remove_friend'), callback_data='unfriend_list|0'))
        self._claim_and_shop(builder, claim_amount, False)
        return builder.as_markup()

    def remove_friend_list(self, friends, page, pages):
        """friends: [(user_id, name)] of the page. A button asks to confirm removing that friend."""
        builder = InlineKeyboardBuilder()
        for friend_id, name in friends:
            builder.row(InlineKeyboardButton(text=self.templator.get('remove_friend_item', name),
                                             callback_data=f'unfriend|{friend_id}|{page}'))
        self._pages_row(builder, 'unfriend_list', page, pages)
        builder.row(InlineKeyboardButton(text=self.templator.get('button_back'), callback_data='friends|0'))
        return builder.as_markup()

    def remove_friend_confirm(self, friend_id, page):
        builder = InlineKeyboardBuilder()
        builder.row(
            InlineKeyboardButton(text=self.templator.get('remove_friend_yes'), callback_data=f'unfriend_yes|{friend_id}'),
            InlineKeyboardButton(text=self.templator.get('remove_friend_no'), callback_data=f'unfriend_list|{page}'),
        )
        return builder.as_markup()

    def collect_bonus(self, coins):
        builder = InlineKeyboardBuilder()
        if coins > 0:
            builder.button(text=self.templator.get('collect_followers_bonus', coins), callback_data=f'collect_bonus')
        return builder.as_markup()

    def daily_claim(self, amount):
        """Claim button of the daily reward screen; the result replaces that screen."""
        builder = InlineKeyboardBuilder()
        builder.row(InlineKeyboardButton(text=self.templator.get('daily_claim_button', amount), callback_data='daily_claim'))
        self._claim_and_shop(builder, 0, True)
        return builder.as_markup()

    def bonus_invite(self, invite_url, text=""):
        share_url = "https://t.me/share/url?" + urlencode({"url": invite_url, "text": text})
        return types.InlineKeyboardMarkup(inline_keyboard=[[types.InlineKeyboardButton(text=self.templator.get("open_your_invite_url"), url=share_url)]])

    def sponsor(self, label, url):
        return types.InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text=label, url=url)]])

    def cheats(self):
        return (InlineKeyboardBuilder().
                button(text=self.templator.get("slot_icon_live"), callback_data=f"cheat_lives").
                button(text=self.templator.get("slot_icon_coins"), callback_data=f"cheat_coins").
                button(text=self.templator.get("slot_icon_armor"), callback_data=f"cheat_armor").
                as_markup())
