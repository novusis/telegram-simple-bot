import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { gameLanguage, telegramLanguage } from '../web/webroot/trip/locale.js'

test('Telegram region overrides language, including tags with a script', () => {
  for (const region of ['RU', 'KZ', 'BY', 'KG', 'GE', 'AZ', 'AM', 'RS']) {
    assert.equal(gameLanguage('en-' + region), 'ru')
  }
  assert.equal(gameLanguage('sr_Latn_RS'), 'ru')
  assert.equal(gameLanguage('sr-Latn-US'), 'en')
  assert.equal(gameLanguage('ru-DE'), 'en')
})

test('Telegram language without region and missing data', () => {
  for (const code of ['ru', 'kk', 'be', 'ky', 'ka', 'az', 'hy', 'sr', 'sr-Latn']) {
    assert.equal(gameLanguage(code), 'ru')
  }
  for (const code of ['en', 'fr', 'uk', '', null, undefined]) assert.equal(gameLanguage(code), 'en')
  const raw = new URLSearchParams({ user: JSON.stringify({ language_code: 'en-KZ' }) }).toString()
  assert.equal(telegramLanguage(undefined, raw), 'ru')
  assert.equal(telegramLanguage({ initDataUnsafe: { user: { language_code: 'ru-DE' } } }, raw), 'en')
  assert.equal(telegramLanguage(undefined, 'user=bad'), 'en')
})

test('English UI covers all translated literals and legacy journal entries', async () => {
  globalThis.location = { hash: '' }
  globalThis.window = {}
  const { tr, journalReason } = await import('../web/webroot/trip/i18n.js')
  for (const file of ['client.js', 'shops.js', 'counters.js']) {
    const source = await readFile(new URL('../web/webroot/trip/' + file, import.meta.url), 'utf8')
    for (const [, text] of source.matchAll(/tr\('([^']+)'\)/g)) {
      assert.doesNotMatch(tr(text.replaceAll('\\n', '\n')), /[а-яё]/i)
    }
  }
  assert.equal(journalReason('damage form Маг'), 'Damage · Mage')
  assert.equal(journalReason('Подарок друзей'), 'Gift from friends')
})

test('manual setting overrides Telegram and Auto restores it without a reload', async () => {
  globalThis.window = { Telegram: { WebApp: { initDataUnsafe: { user: { language_code: 'kk' } } } } }
  globalThis.location = { hash: '' }
  const play = { dataset: { ru: 'Играть' }, textContent: 'Play' }
  globalThis.document = {
    documentElement: {},
    querySelectorAll: selector => selector === '[data-ru]' ? [play] : [],
  }
  const ui = await import('../web/webroot/trip/i18n.js')
  for (const [setting, lang, label] of [['ru', 'ru', 'Играть'], ['en', 'en', 'Play'], ['auto', 'ru', 'Играть']]) {
    ui.localizePage(setting)
    assert.equal(document.documentElement.lang, lang)
    assert.equal(play.textContent, label)
    assert.equal(ui.tr('Язык'), lang === 'ru' ? 'Язык' : 'Language')
    assert.equal(ui.tr('Колесо удачи'), lang === 'ru' ? 'Колесо удачи' : 'Lucky wheel')
    assert.equal(ui.journalReason('Колесо торговца'), lang === 'ru' ? 'Колесо торговца' : 'Merchant’s wheel')
  }
})
