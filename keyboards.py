from urllib.parse import quote, urlencode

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
        if shop and self.game.throws.config.shop_products():
            builder.row(InlineKeyboardButton(text=self.templator.get("throws_shop_button"), callback_data="throws_shop"))

    def shop_menu(self, current, expanded):
        """Keep the original claim action (daily screen or balance) when toggling prices."""
        builder = InlineKeyboardBuilder()
        if current:
            for row in current.inline_keyboard:
                for button in row:
                    if button.callback_data in ("daily_claim", "daily_claim|new"):
                        builder.row(button)
        if expanded:
            for product_id, product in self.game.throws.config.shop_products():
                builder.row(InlineKeyboardButton(
                    text=self.templator.get("action_throws_shop_item", product["count"], product["stars"]),
                    callback_data=f'buy_throws|{product_id}'))
            builder.row(InlineKeyboardButton(text=self.templator.get("button_back"), callback_data="throws_shop_back"))
        else:
            self._claim_and_shop(builder, 0, True)
        return builder.as_markup()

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

    def pager(self, action, page, pages, claim_amount=0, friend_actions=None):
        """Page buttons (callback ``<action>|<page>``) plus the daily claim button when available.
        friend_actions: (can_remove, has_removed) adds the row "Add a friend / Not friends / Remove"
        under the friends list; "Not friends" only when the player removed someone, "Remove" only with friends."""
        builder = InlineKeyboardBuilder()
        self._pages_row(builder, action, page, pages)
        if friend_actions is not None:
            self._friend_actions_row(builder, *friend_actions)
        self._claim_and_shop(builder, claim_amount, False)
        return builder.as_markup()

    def _friend_actions_row(self, builder, can_remove, has_removed):
        row = [InlineKeyboardButton(text=self.templator.get('button_add_friend'), callback_data='friend_add')]
        if has_removed:
            row.append(InlineKeyboardButton(text=self.templator.get('button_not_friends'), callback_data='nofriends_list|0'))
        if can_remove:
            row.append(InlineKeyboardButton(text=self.templator.get('button_remove_friend'), callback_data='unfriend_list|0'))
        builder.row(*row)

    def user_list(self, items, item_action, list_action, page, pages, back='friends|0'):
        """One list component for the friends screens: a button per player (callback
        ``<item_action>|<user_id>|<page>``), page buttons (``<list_action>|<page>``) and Back.
        items: [(user_id, button text)] of the page."""
        builder = InlineKeyboardBuilder()
        for user_id, text in items:
            builder.row(InlineKeyboardButton(text=text, callback_data=f'{item_action}|{user_id}|{page}'))
        self._pages_row(builder, list_action, page, pages)
        builder.row(InlineKeyboardButton(text=self.templator.get('button_back'), callback_data=back))
        return builder.as_markup()

    def confirm(self, yes_text, yes_data, no_text, no_data):
        """Confirmation row of a list item: yes runs the action, no returns to the list."""
        builder = InlineKeyboardBuilder()
        builder.row(
            InlineKeyboardButton(text=yes_text, callback_data=yes_data),
            InlineKeyboardButton(text=no_text, callback_data=no_data),
        )
        return builder.as_markup()

    def remove_friend_confirm(self, friend_id, page):
        return self.confirm(self.templator.get('remove_friend_yes'), f'unfriend_yes|{friend_id}',
                            self.templator.get('remove_friend_no'), f'unfriend_list|{page}')

    def return_friend_confirm(self, friend_id, page):
        return self.confirm(self.templator.get('return_friend_yes'), f'nofriend_yes|{friend_id}',
                            self.templator.get('remove_friend_no'), f'nofriends_list|{page}')

    def friend_request(self, requester_id):
        """Accept / Decline in the message "<name> wants to be friends again" sent to the remover."""
        return self.confirm(self.templator.get('friend_request_accept'), f'friend_req_yes|{requester_id}',
                            self.templator.get('friend_request_decline'), f'friend_req_no|{requester_id}')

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
        """Share button (Telegram share window with the link and text) and the invite QR button.
        quote, not quote_plus: the share window shows "+" literally instead of spaces."""
        share_url = "https://t.me/share/url?" + urlencode({"url": invite_url, "text": text}, quote_via=quote)
        return types.InlineKeyboardMarkup(inline_keyboard=[[
            types.InlineKeyboardButton(text=self.templator.get("open_your_invite_url"), url=share_url),
            types.InlineKeyboardButton(text=self.templator.get("button_invite_qr"), callback_data="invite_qr"),
        ]])

    def sponsor(self, label, url):
        return types.InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text=label, url=url)]])

    def cheats(self):
        return (InlineKeyboardBuilder().
                button(text=self.templator.get("slot_icon_live"), callback_data=f"cheat_lives").
                button(text=self.templator.get("slot_icon_coins"), callback_data=f"cheat_coins").
                button(text=self.templator.get("slot_icon_armor"), callback_data=f"cheat_armor").
                as_markup())
