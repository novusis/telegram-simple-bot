import * as quality from './quality.js?v=2'
import { castEffect, frozenBoard, scrollIds } from './spells.js?v=9'
import { createHints } from './hints.js?v=4'
import { language, raw, tr, localizePage, journalReason } from './i18n.js?v=22'
import { updateCounters, counterHint } from './counters.js?v=3'
// Import audio only here. Different URL versions create independent music players.
import { initAudio, sound, spinSound, bindTelegramAudio, wake, footsteps, music, defeat, musicEnabled, toggleMusic, setDialogOpen } from './audio.js?v=25'
import { breakWheel, casino, merchandise, merchantWheel, payouts, roll, turnWheel, wallet } from './shops.js?v=38'

import { graphic } from './graphics.js?v=6'
import { decodeImage, preloadImage, preloadWindow, sprite } from './preload.js?v=1'
import { loadResource, within } from './resources.js?v=1'
import { ConnectionError, postAction } from './api.js?v=1'

const $ = (selector) => document.querySelector(selector)
const itemNames = () => ({
  coin: tr('Монета'),
  chest: tr('Сундук золота'),
  live: tr('Сердце'),
  armor: tr('Щит'),
  energy: tr('Энергия'),
  fists: tr('Кулаки'),
  enemy: tr('Скелет'),
  enemy_rat: tr('Крыса-бандит'),
  enemy_dragon: tr('Дракон'),
  enemy_wizard: tr('Маг'),
  enemy_devil: tr('Демон'),
  enemy_ghost_boss: tr('Призрак'),
  enemy_crocodile: tr('Крокодил'),
  magic_shop: tr('Магия'),
  armageddon: tr('Армагеддон'),
  gold: tr('Богатство'),
  escape: tr('Побег'),
  freeze: tr('Заморозка'),
  shop: tr('Лавка'),
  items_shop: tr('Оружейная'),
  slot_machine: tr('Казино'),
  merchant: tr('Торговец'),
  ticket: tr('Билет'),
  free_spin: tr('Билет'),
  item_woodcutters_ax: tr('Топор'),
  item_shot_sword: tr('Короткий меч'),
  item_bow: tr('Лук'),
  item_smarty_hat: tr('Шляпа'),
  empty: tr('Пусто'),
})
let names = itemNames()
function slotLabel(id, slots) {
  if (id !== 'shop' && id !== 'items_shop') return names[id]
  const count = slots.filter(slot => slot === id).length
  return names[id] + (count >= 3 ? ' III' : count === 2 ? ' II' : '')
}
const chapters = () => [
  [tr('Родная деревня'), tr('На старой карте проступил путь к сокровищам.')],
  [tr('Забытый город'), tr('Под плющом на арке высечен знак горного озера.')],
  [tr('Горный оазис'), tr('В водопаде блеснул осколок золотой пирамиды.')],
  [tr('Земли песков'), tr('За пирамидой лестница уходит прямо в облака.')],
  [tr('Туманные острова'), tr('Последний подвесной мост ведёт в топь.')],
  [tr('Древние болота'), tr('Синие огни указывают вход в подземелье.')],
  [tr('Лабиринт Мармука'), tr('Доверься сквозняку. Он приведёт к выходу.')],
  [tr('Ветры силы'), tr('Крылья мельниц крутятся в сторону заката.')],
  [tr('Лиловые холмы'), tr('За полями лаванды слышен шёпот деревьев.')],
  [tr('Священные рощи'), tr('Между корней спрятан ключ от сокровищницы.')],
  [tr('Золотые сокровища'), tr('Среди золота лежит карта затонувшего дворца.')],
  [tr('Мглистые топи'), tr('Деревянный настил обрывается у самой воды.')],
  [tr('Подводные дворцы'), tr('Жемчужная тропа ведёт обратно к свету.')],
  [tr('Серебряные луга'), tr('Белые цветы растут вдоль следов великана.')],
  [tr('Затерянная долина'), tr('В пасти каменного зверя пылает огонь.')],
  [tr('Огненный город'), tr('За лавой виднеется последняя вершина.')],
  [tr('На вершине'), tr('Ты нашёл храм над облаками. Как далеко ты зайдёшь?')],
]
let lands = chapters()
const icon = (id) => '<svg><use href="#' + id + '"/></svg>'
const el = (tag, text, cls) => {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (cls) node.className = cls
  return node
}
const actionIcons = {
  payouts: 'paylist',
  returnCasino: 'back',
  resume: 'go',
  top: 'trophy',
  map: 'map',
  help: 'help',
  friends: 'friends',
  journal: 'journal',
  home: 'home',
  confirm: 'rotate',
  restart: 'rotate',
  close: 'back',
  menu: 'back',
  play: 'go',
  bonus: 'coin',
  share: 'friends',
  end: 'back',
}
function button(title, action, cls) {
  const b = el('button', title, cls)
  b.dataset.act = action
  const symbol = actionIcons[action]
  if (symbol) b.insertAdjacentHTML('afterbegin', icon(symbol))
  return b
}
function line(text, value) {
  const row = el('div', text, 'line')
  row.append(el('b', value))
  return row
}
const group = (...buttons) => {
  const row = el('div', '', 'buttons')
  row.append(...buttons)
  return row
}
const targets = Array.from({ length: 5 }, (_, i) => button('', 'slot' + (i + 1)))
let state,
  stage,
  busy = false,
  timer,
  windowId = '',
  finished,
  finishChapter
const tg = () => window.Telegram?.WebApp
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function notify(text, ms = 1900) {
  clearTimeout(timer)
  $('#toast').hidden = false
  $('#toast').textContent = text
  timer = setTimeout(() => ($('#toast').hidden = true), ms)
}
// Dispatch owns the transition. Keep the old view intact until the next one
// can be committed in one task, including its focus, wallet and animations.
let loading = false
async function withLoader(kind, prepare) {
  loading = true
  const overlay = $('#loading')
  const bar = $('#progress')
  const status = $('#loading > span')
  overlay.dataset.kind = kind
  bar.removeAttribute('value')
  status.textContent = kind === 'area' ? tr('Получаем сохранение…') : ''
  function report(value) {
    bar.value = Math.round(value)
    status.textContent = bar.value + '%'
  }
  const slow = setTimeout(() => {
    if (kind === 'area' && !bar.hasAttribute('value')) status.textContent = tr('Ждём ответа сервера…')
  }, 2000)
  const blocked = []
  const timer = setTimeout(() => {
    document.body.classList.remove('waiting')
    for (const panel of document.querySelectorAll('main > :is(section, nav, #modal, #chapter):not([hidden], [inert])')) {
      blocked.push(panel)
      panel.inert = true
    }
    overlay.hidden = false
  }, 220)
  try {
    return await prepare(report)
  } finally {
    loading = false
    clearTimeout(timer)
    clearTimeout(slow)
    for (const panel of blocked) panel.inert = false
    overlay.hidden = true
  }
}

async function openWindow(id) {
  try {
    await withLoader('window', () => preloadWindow(id, state))
  } catch {
    // Leave the board playable. In particular, never offer a spin on a blank wheel.
    return notify(tr('Нет связи. Проверь сеть и попробуй ещё раз.'), 3700)
  }
  return id === 'bag' ? inventory() : shop(id)
}

const fullScreenViews = new Set(['story', 'end', 'reunion'])
function animateWindow(panel, closing = false, backdrop = null) {
  if (quality.reducedMotion || document.hidden) return
  const timing = { duration: 250, easing: 'cubic-bezier(.25,.65,.35,1)', direction: closing ? 'reverse' : 'normal' }
  if (backdrop) {
    const opacity = closing ? getComputedStyle(backdrop).opacity : 1
    backdrop.animate([{ opacity: 0 }, { opacity }], timing)
  }
  // A quick tap can dismiss a window halfway through its entrance.
  const { opacity, transform } = closing ? getComputedStyle(panel) : { opacity: 1, transform: 'none' }
  return panel.animate([
    { opacity: 0, transform: 'scale(.9)' },
    { opacity, transform },
  ], timing)
}
function showDialog(dialog) {
  dialog.showModal()
  animateWindow(dialog)
}
async function close(dialog, value = 'cancel') {
  if (dialog ? !dialog.open : !windowId) return
  const panel = dialog || $('article')
  if (panel.inert) return
  if (dialog || !fullScreenViews.has(windowId)) {
    panel.inert = true
    try {
      await animateWindow(panel, true, dialog ? null : $('#modal'))?.finished.catch(() => {})
    } finally {
      panel.inert = false
    }
  }
  if (dialog) return dialog.close(value)
  $('#modal').hidden = true
  if ($('#chapter')) $('#chapter').inert = false
  windowId = ''
  if (finished) home()
}
function home() {
  finishChapter?.()
  music('intro')
  finished = null
  $('#modal').hidden = true
  windowId = ''
  $('#game').hidden = true
  $('#intro').hidden = false
  stage?.hide()
}
// Align newly drawn icons with the 3D sweep on the document timeline.
function shineIcons(selector) {
  if (quality.reducedMotion) return
  for (const svg of document.querySelectorAll(selector)) {
    const shine = svg.firstElementChild.cloneNode()
    shine.style.filter = 'brightness(2.8) saturate(.5)'
    svg.append(shine)
    const left = 'polygon(-60% 0, -36% 0, 0 100%, -24% 100%)'
    const right = 'polygon(104% 0, 128% 0, 164% 100%, 140% 100%)'
    const motion = shine.animate([
      { clipPath: left, offset: 0 },
      { clipPath: left, offset: 0.04 },
      { clipPath: right, offset: 0.24 },
      { clipPath: right, offset: 1 },
    ], { duration: 3200, iterations: Infinity })
    motion.startTime = 0
  }
}
function modal(id, label, title, ...content) {
  $('#toast').hidden = true
  const backdrop = $('#modal')
  const opening = backdrop.hidden
  const changing = windowId !== id
  windowId = id
  if ($('#chapter')) $('#chapter').inert = true
  $('article').dataset.view = id
  $('#label').removeAttribute('aria-label')
  $('#label').textContent = label
  $('#modal h2').textContent = title
  $('#content').replaceChildren(...content)
  shineIcons('#content .product > svg, #content .bag-stats > svg')
  backdrop.hidden = false
  if (changing && !fullScreenViews.has(id)) animateWindow($('article'), false, opening ? backdrop : null)
  $('article').scrollTop = 0
  $('#content').scrollTop = 0
}
// A cache eviction changes the revision even when the playable board is identical.
function sameTurn(before, after, action) {
  const fields = ['step', 'zone', 'slots', 'boss', 'bag', 'scrolls', 'tickets', 'doubleGold', 'frozen', 'lives', 'armor', 'energy', 'coins', 'kills', 'ransom']
  if (action === 'bonus') fields.push('bonus')
  if (before.merchant || after.merchant) fields.push('merchant')
  if (/^(buy|spin|stars):/.test(action)) fields.push('shops', 'bets', 'payouts')
  if (action.startsWith('stars:') && before.starsPromo?.changesAt !== after.starsPromo?.changesAt) return false
  return fields.every(key => JSON.stringify(before[key]) === JSON.stringify(after[key]))
}
async function request(action, { timeout, refreshedRevision, enter, termsAccepted } = {}) {
  const { data, stale } = await postAction(
    { action, enter, termsAccepted, revision: refreshedRevision ?? state?.revision },
    tg()?.initData || raw || '', timeout,
  )
  const promo = data.starsPromo
  if (promo) promo.deadline = Date.now() + (promo.changesAt - promo.serverTime) * 1000
  if (stale) {
    // Only an explicit revision rejection guarantees the action wasn't applied.
    if (!refreshedRevision && data.revision && sameTurn(state, data, action)) {
      return request(action, { timeout, refreshedRevision: data.revision, enter, termsAccepted })
    }
    state = data
    throw new Error('stale')
  }
  return data
}
function panorama(node, zone) {
  const field = node.id === 'land'
  if (field) node.dataset.requestedZone = zone
  if (node.dataset.zone === String(zone)) return
  const image = decodedPaintings.get(landscape(zone))
  if (!image) {
    // A failed transition must never show the previous area's terrain.
    node.style.removeProperty('background-image')
    delete node.dataset.zone
    return
  }
  node.dataset.zone = zone
  node.style.backgroundImage = 'url(' + image.src + ')'
  node.style.backgroundPosition = [1, 50, 99][zone % 3] + '% ' + [1, 50, 99][Math.floor((zone % 9) / 3)] + '%'
}
async function map() {
  // All 17 thumbnails are crops of just two images.
  const atlases = await withLoader('window', () =>
    within(Promise.all([loadPainting(0), loadPainting(9)]), graphicsBudget).catch(() => null))
  if (!atlases || atlases.some(image => !image)) return notify(tr('Нет связи. Проверь сеть и попробуй ещё раз.'), 3700)
  const cards = lands.map(([title], index) => {
    const from = index * state.interval || 1
    const playable = state.demo || from <= state.best
    const card = playable ? button(title, 'preview:' + index, 'line preview') : line(title, tr('Шаг ') + from)
    if (playable) card.append(el('b', '▶  ' + from))
    const image = el('div', '', 'thumbnail')
    panorama(image, index)
    card.prepend(image)
    if (index === state.zone) card.classList.add('here')
    if (!playable) card.classList.add('locked')
    return card
  })
  modal(
    'map',
    tr('Открыто ') + Math.min(lands.length, 1 + Math.floor(state.best / state.interval)) + tr(' из ') + lands.length,
    tr('Карта мира'),
    el(
      'p',
      state.demo
        ? tr('Нажми на главу для просмотра заставки. В демо доступны все 17.')
        : tr('Нажми на открытую главу, чтобы повторить заставку.'),
    ),
    ...cards,
    button(tr('Дальше'), 'resume'),
  )
  const content = $('#content')
  content.scrollTop = Math.max(0, $('.here').offsetTop - content.clientHeight / 2)
}
async function flatShot(target, missed) {
  const from = $('#main').getBoundingClientRect()
  const to = target.getBoundingClientRect()
  const x = from.left + from.width / 2
  const y = from.top
  const dx = to.left + to.width / 2 - x
  const dy = to.top + to.height / 2 - y
  const arrow = el('div', '➤')
  arrow.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:5;pointer-events:none;
    color:#ffda69;font-size:32px;translate:-50% -50%;text-shadow:0 2px 4px #381620`
  document.body.append(arrow)
  const endX = missed ? dx - Math.sign(dx) * to.width * 0.75 : dx
  const angle = Math.atan2(dy, endX)
  await arrow.animate([
    { transform: `rotate(${angle}rad)` },
    { transform: `translate(${endX}px, ${dy}px) rotate(${angle}rad)` },
  ], 280).finished
  arrow.remove()
}
function showLosses(prev, next, duration) {
  const animations = []
  const stats = document.querySelectorAll('.stat')
  for (const [key, id, anchor] of [
    ['lives', 'live', stats[0]], ['armor', 'armor', stats[1]],
    ['coins', 'coin', stats[2]],
  ]) {
    const amount = prev[key] - next[key]
    if (!(amount > 0)) continue
    const rect = anchor.getBoundingClientRect()
    const chip = el('div', '', 'loss')
    chip.innerHTML = icon(id)
    chip.append(el('span', '−' + amount))
    chip.style.left = rect.left + rect.width / 2 + 'px'
    const top = Math.min(rect.bottom, innerHeight - 222)
    chip.style.top = top + 'px'
    document.body.append(chip)
    const animation = quality.reducedMotion
      ? chip.animate([{ opacity: 1 }, { opacity: 0 }], duration ?? 950)
      : chip.animate([
        { opacity: 0, transform: 'translateY(-10px)' },
        { opacity: 1, offset: .12 },
        { opacity: 1, offset: .85 },
        { opacity: 0, transform: 'translateY(124px)' },
      ], { duration: duration ?? 1900, easing: 'ease-in', fill: 'forwards' })
    animations.push(animation.finished.then(() => chip.remove()))
  }
  return Promise.all(animations)
}
function rewardChip(id, start) {
  const gold = id === 'payout' || id === 'chest' || id === 'coin'
  const chip = el('div', '', 'reward' + (gold ? ' gold-drop' : ''))
  if (id === 'payout') chip.classList.add('payout-coin')
  if (scrollIds.includes(id)) chip.innerHTML = icon('scroll')
  else chip.innerHTML = icon(gold ? 'coin' : id === 'energy' ? 'bolt' : document.getElementById(id) ? id : 'bag')
  chip.style.left = start.x + 'px'
  chip.style.top = start.y + 'px'
  document.body.append(chip)
  return chip
}

// Keep a visible pickup cue without travel or spinning in reduced motion mode.
function fadeReward(id, start) {
  const chip = rewardChip(id, start)
  const motion = chip.animate([
    { opacity: 0 }, { opacity: 1, offset: .18 },
    { opacity: 1, offset: .65 }, { opacity: 0 },
  ], 420)
  pickups.animations.push(motion)
  return motion.finished.finally(() => chip.remove())
}

// A short fountain carries the drop away from the tile. It then bends towards
// the HUD, accelerating along a second arc. Only transforms run per frame.
function flyReward(id, start, end, bounds, index, count, delayMs) {
  const daily = id === 'daily'
  const payout = id === 'payout' || daily
  const chest = id === 'chest' || payout
  const gold = chest || id === 'coin'
  const pair = id === 'coin' && count === 2
  const chip = rewardChip(daily ? 'payout' : id, start)
  const width = bounds.width
  const inward = start.x < bounds.left + width / 2 ? 1 : -1
  // Alternate sides so neighbouring coins never trace a single file.
  const lane = count === 1 ? 0 : ((index % 2 ? count - 1 - (index >> 1) : index / 2) / (count - 1)) * 2 - 1
  const scatter = payout ? .27 * lane : chest ? .16 + .31 * lane : pair ? .19 + .17 * lane : .32 + .16 * lane
  // The first and last daily tiles sit close to the sides of the window.
  const edge = Math.min(start.x - bounds.left, bounds.right - start.x)
  const inset = daily ? Math.max(0, width * .27 + 16 - edge) : 0
  const reach = inward * (width * scatter + inset)
  // Slow the daily fountain above the title, clear of the reward amount.
  const rise = daily
    ? (start.y - end.y) * (.74 - .12 * Math.abs(lane))
    : Math.min((start.y - bounds.top) * .43, width * (chest ? .28 + .17 * (1 - Math.abs(lane)) + .06 * Math.sin(index * 4) : .33))
  const dx = end.x - start.x, dy = end.y - start.y
  const bend = inward * width * (chest ? .15 + .10 * lane : pair ? .14 + .12 * lane : .22)
  // Keep the outside lane within the game even on a very narrow phone.
  const control = Math.max(bounds.left + 18 - start.x, Math.min(bounds.right - 18 - start.x, (reach + dx) / 2 + 2 * bend))
  const frames = []
  for (let k = 0; k <= 36; k++) {
    const t = k / 36
    const burst = Math.min(t / .4, 1)
    const draw = Math.max((t - .4) / .6, 0)
    const u = draw ** 1.65
    const x = reach * (1 - (1 - burst) ** 2) * (1 - u) ** 2 + 2 * control * u * (1 - u) + dx * u ** 2
    const y = -rise * burst * (2 - burst) * (1 - u) + dy * u
    const size = (.35 + .85 * Math.min(burst * 2, 1) - .67 * u) * (chest ? .84 : 1.15)
    const spin = gold ? .32 + .68 * Math.abs(Math.cos(Math.PI * (t * 3 + index * .17))) : 1
    const tilt = inward * (gold ? 95 : 28) * Math.sin(t * Math.PI)
    frames.push({
      transform: `translate3d(${x}px,${y}px,0) rotate(${tilt}deg) scale(${size * spin},${size})`,
      opacity: Math.min(1, t * 13, (1 - t) * 18),
    })
  }
  const motion = chip.animate(frames, {
    delay: delayMs + index * (payout ? 27 : pair ? 115 : chest ? 15 : 65),
    duration: payout ? 675 + index * 7 : chest ? 865 + index * 14 : 780, fill: 'both',
  })
  pickups?.animations.push(motion)
  return motion.finished.finally(() => chip.remove())
}

function centerOf(element) {
  const r = element.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

function setTicketBalance(target, count) {
  target.hidden = !count
  target.querySelector('b').textContent = count
}

function ticketAnchor(counter, count) {
  // Measure the first ticket with its incoming count, then hide it until landing.
  const hidden = counter.hidden
  if (hidden) setTicketBalance(counter, count)
  const point = centerOf(counter.querySelector('svg'))
  if (hidden) counter.hidden = true
  return point
}

// Casino, wheel and daily rewards all arrive at a balance supplied by the server.
async function payWinnings({ win, coins }, prize = null) {
  const digits = prize || $('.winner .win-amount')
  if (!digits || !win || quality.reducedMotion) return
  const article = $('article')
  const daily = windowId === 'daily'
  const stat = $('#resources .stat:last-child')
  const purse = prize ? stat : $('#label')
  const balance = purse.querySelector('.balance')
  const showCoins = value => {
    if (balance) balance.textContent = value
    stat.lastChild.textContent = value
    stat.setAttribute('aria-label', names.coin + ' ' + value)
  }
  const start = centerOf(digits)
  const end = centerOf(purse.querySelector('svg'))
  const bounds = (daily ? $('#game') : article).getBoundingClientRect()
  // Group large rewards while counting the exact amount on landing.
  const count = Math.min(win, daily ? 10 : 18)
  let landed = 0, chime = -Infinity
  showCoins(coins - win)
  if (!daily) article.inert = true
  try {
    digits.animate([{ scale: 1 }, { scale: 1.22 }, { scale: 1 }], 320)
    await Promise.all(Array.from({ length: count }, async (_, i) => {
      await flyReward(daily ? 'daily' : 'payout', start, end, bounds, i, count, daily ? 0 : 180)
      showCoins(coins - win + Math.round(++landed * win / count))
      if (performance.now() - chime > 95) {
        chime = performance.now()
        sound('coin-tick')
        purse.animate([{ scale: 1 }, { scale: 1.1 }, { scale: 1 }], 155)
      }
    }))
  } finally {
    showCoins(coins)
    if (!daily) article.inert = false
  }
}

async function collectRewards(indices, prev, next) {
  const reduced = quality.reducedMotion
  const bounds = $('#game').getBoundingClientRect()
  const stats = [...document.querySelectorAll('.stat')]
  const destinations = [...stats, $('[data-act=bag]')]
  const anchors = reduced ? [] : destinations.map(node => centerOf(node.querySelector('svg') || node))
  if (!reduced && indices.some(i => prev.slots[i] === 'ticket')) {
    const counter = $('#ticket-count')
    destinations.push(counter)
    anchors.push(ticketAnchor(counter, next.tickets))
  }
  const amounts = [prev.lives, prev.armor, prev.coins, null, prev.tickets]
  // Show only landed pickups while the board still represents the previous step.
  const items = prev.bag.map(item => ({ ...item }))
  const scrolls = { ...prev.scrolls }
  const charges = new Map()
  function landItem(id) {
    if (scrollIds.includes(id)) {
      scrolls[id] = (scrolls[id] || 0) + 1
    } else {
      const reward = next.bag.find(item => item.id === id)
      if (!reward) return
      let item = items.find(item => item.id === id)
      if (!item) {
        item = { ...reward, count: 0 }
        items.push(item)
      }
      // Each copy of the same weapon grants the same number of charges.
      if (!charges.has(id)) {
        const copies = indices.filter(i => prev.slots[i] === id).length
        charges.set(id, (reward.count - item.count) / copies)
      }
      item.count += charges.get(id)
      if (reward.active) {
        for (const weapon of items) weapon.active = weapon === item
      }
    }
    drawInventory(items, scrolls, false)
  }
  const boxes = indices.filter(i => prev.slots[i] === 'chest')
  let chests = boxes.length
  if (chests && !reduced && !pickups.skip) {
    sound('unlock')
    await stage?.openChests(boxes, () => pickups.skip)
  }
  // Collect all returns one aggregate. Reserve the loose coins before
  // distributing the rest among simultaneous fountains.
  const coinValue = prev.doubleGold ? 2 : 1
  let gold = next.coins - prev.coins - coinValue * indices.filter(i => prev.slots[i] === 'coin').length
  let lastChime = -Infinity
  const pulses = new Map()
  const flights = []
  for (const [order, i] of indices.entries()) {
    const id = prev.slots[i]
    const target = ({ live: 0, armor: 1, coin: 2, chest: 2, ticket: 4 })[id] ?? 3
    const rect = targets[i].getBoundingClientRect()
    const start = stage?.take(i) ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height * .4 }
    if (pickups.skip) continue
    const chest = id === 'chest'
    const count = chest ? Math.round(gold / chests) : id === 'coin' ? coinValue : 1
    for (const child of targets[i].children) {
      child.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 165, fill: 'forwards' })
    }
    if (reduced) {
      if (id === 'coin' && count === 2) {
        for (const side of [-1, 1]) {
          flights.push(fadeReward(id, { x: start.x + side * 22, y: start.y }))
        }
      } else if (target === 3) flights.push(fadeReward(id, start).then(() => landItem(id)))
      else flights.push(fadeReward(id, start))
      continue
    }
    if (chest) {
      gold -= count
      chests--
      const flash = el('div', '', 'treasure-flare')
      flash.style.left = start.x + 'px'
      flash.style.top = start.y + 'px'
      document.body.append(flash)
      const flare = flash.animate([
        { scale: .15, opacity: 0 },
        { scale: .88, opacity: 1, offset: .23 },
        { scale: 1.5, opacity: 0 },
      ], 460)
      pickups.animations.push(flare)
      flare.finished.then(() => flash.remove())
    }
    for (let j = 0; j < count; j++) {
      flights.push(flyReward(id, start, anchors[target], bounds, j, count, order * 48).then(() => {
        if (pickups.skip) return
        const dest = destinations[target]
        if (target < 3) dest.lastChild.textContent = ++amounts[target]
        else if (id === 'ticket') setTicketBalance(dest, ++amounts[target])
        else landItem(id)
        if (!pulses.has(dest) || pulses.get(dest).playState === 'finished') {
          const pulse = dest.animate([
            { scale: 1 }, { scale: 1.16, filter: 'brightness(1.55)' }, { scale: 1 },
          ], 165)
          pulses.set(dest, pulse)
          pickups.animations.push(pulse)
        }
        if (target === 2 && performance.now() - lastChime > 90) {
          lastChime = performance.now()
          sound('coin-tick')
        }
      }))
    }
  }
  await Promise.all(flights)
  await Promise.all([...pulses.values()].map(pulse => pulse.finished))
}
function drawWeapon(button, item, prefix = '') {
  const face = el('span', '', 'weapon-face')
  if (scrollIds.includes(item.id)) face.append(el('i', '', 'parchment ' + item.id))
  else face.innerHTML = icon(item.id)
  if (item.count != null) face.append(el('b', item.count))
  button.replaceChildren(face)
  button.setAttribute('aria-label', prefix + names[item.id] + (item.count != null ? ' × ' + item.count : ''))
}
// Scroll selection overlays the equipped weapon without spending its charges.
let heldScroll = null
const isTreasure = id => id === 'coin' || id === 'chest'
function canCast(id, board = state) {
  if (id === 'gold') return !board.doubleGold
  if (board.boss) return id === 'armageddon'
  return board.slots.some(k => board.enemies[k])
}
function drawInventory(items, scrolls, enemy) {
  const total = Object.values(scrolls || {}).reduce((a, b) => a + b, 0)
  const bag = $('[data-act=bag]')
  const counter = bag.querySelector('.scroll-count')
  counter.hidden = !total
  counter.lastElementChild.textContent = total
  bag.setAttribute('aria-label', tr('Рюкзак') + (total ? ' · ' + tr('Свитки') + ' ' + total : ''))
  drawWeapons(items, enemy, undefined, scrolls)
  const won = state.merchant?.winner != null
  $('#tip').classList.toggle('wheel-result', won)
  $('#tip').hidden = Boolean(enemy || (!won && !$('#combat-gear').hidden))
}
function drawWeapons(bag, enemy, used, scrolls = state.scrolls) {
  // Keep the last charge visible as zero until the strike lands.
  const weapons = bag.filter(item => item.count > 0 && item.chance > 0)
    .map(item => item === used ? { ...item, count: item.count - 1 } : item)
  const spells = scrollIds.filter(id => scrolls?.[id] > 0).map(id => ({ id, count: scrolls[id] }))
  const current = spells.find(item => item.id === heldScroll) || weapons.find(item => item.active) || { id: 'fists' }
  const strip = $('#combat-gear')
  strip.replaceChildren()
  strip.hidden = !weapons.length && !spells.length
  for (const item of [{ id: 'fists' }, ...weapons, ...spells]) {
    const slot = el('button')
    slot.dataset.act = 'quick:' + item.id
    slot.disabled = scrollIds.includes(item.id) && !canCast(item.id)
    slot.title = names[item.id]
    slot.setAttribute('aria-pressed', String(current.id === item.id))
    drawWeapon(slot, item)
    strip.append(slot)
  }
  const main = $('#main')
  main.removeAttribute('aria-label')
  main.classList.toggle('casting', !!heldScroll)
  if (heldScroll) {
    main.dataset.act = 'read'
    drawWeapon(main, current, tr('Читать') + ' · ')
  } else if (enemy) {
    drawWeapon(main, current, tr('Атаковать') + ' · ')
  }
}
// The chapter and entry bonuses must close before timing either cue.
const hints = createHints()
let shownZone, zoneFade
function syncBoardCues() {
  const visible = !document.hidden && tg()?.isActive !== false && !$('#game').hidden && !finished
  const ready = visible && !busy && !loading && !windowId && !$('#chapter') && !$('dialog[open]')
  if (ready && !heldScroll) hints.offer(state)
  else hints.dismiss()

  const title = $('#zone')
  if (!visible || windowId === 'menu' || windowId === 'map') {
    shownZone = undefined
    title.hidden = true
    return
  }
  if (!ready || shownZone === state.zone) return
  shownZone = state.zone
  if (state.boss) return
  zoneFade?.cancel()
  title.hidden = false
  const fade = quality.reducedMotion ? 0 : 350
  zoneFade = title.animate([{ opacity: 1 }, { opacity: 0 }], { delay: 2500 - fade, duration: fade })
  zoneFade.onfinish = () => { title.hidden = true }
}
function redraw(prev, instant = false) {
  const previousStage = stage
  selectStage()
  $('#game').hidden = false
  $('#intro').hidden = true
  const s = state
  if (prev && prev.step !== s.step) $('#zone').hidden = true
  if (!s.scrolls?.[heldScroll] || !canCast(heldScroll, s) || !prev) heldScroll = null
  const enemy = s.slots.find((id) => s.enemies[id])
  music(s.boss ? 'boss' : enemy ? 'battle' : 'travel', s.zone)
  panorama($('#land'), s.zone)

  // The entry response already includes the reward. Display it as the coins land.
  const pendingReward = quality.reducedMotion ? 0 : s.dailyBonus?.coins ?? 0
  $('#resources').innerHTML = [
    ['live', s.lives],
    ['armor', s.armor],
    ['coin', s.coins - pendingReward],
  ]
    .map(([k, v]) => k === 'coin'
      ? '<button class="stat" data-act="debt" aria-label="' + names[k] + ' ' + v + '">' + icon(k) + v + '</button>'
      : '<div class="stat" aria-label="' + names[k] + '">' + icon(k) + v + '</div>')
    .join('')
  shineIcons('.stat svg')
  updateCounters(s, prev)
  $('#repeat-magic').hidden = !s.magicDemo
  $('#demo-boss').hidden = !s.magicDemo || !!s.boss
  // Keep the outgoing labels through their fade. Swap them before fading back in.
  if (instant || !prev || prev.step === s.step) drawControls(s)
  stage?.sync(s, stage === previousStage ? prev : undefined, heldScroll, instant)
  if (!prev || instant || stage !== previousStage) stage?.drawNow()
  if (s.shops.merchant) preloadWindow('merchant', s).catch(() => {})
}
function drawEmpty(button, frozen) {
  button.className = frozen ? 'empty frozen' : 'empty'
  button.disabled = heldScroll !== 'gold'
  button.replaceChildren()
  button.setAttribute('aria-label', frozen ? names.freeze + ' · ' + names[frozen] : tr('Пусто'))
}
function drawControls(s) {
  const enemy = s.slots.find((id) => s.enemies[id])
  const loot = s.slots.some((id) => id !== 'empty' && !s.shops[id])
  const health = $('#boss-health')
  health.hidden = !s.boss
  if (s.boss) {
    const { hp, remaining } = s.boss
    const name = s.boss[language]
    health.querySelector('strong').textContent = name + '  ·  ' + remaining + '/' + hp
    const meter = health.querySelector('[role=meter]')
    meter.setAttribute('aria-label', name)
    meter.setAttribute('aria-valuemax', hp)
    meter.setAttribute('aria-valuenow', remaining)
    meter.replaceChildren(...Array.from({ length: hp }, (_, i) => el('i', '', i < remaining ? 'live' : '')))
  }
  $('#step').textContent = (s.boss ? tr('Босс • ') : tr('Путь • ')) + s.step
  $('#zone').textContent = lands[s.zone][0]
  $('.track i').style.width = (s.zone === 16 ? 100 : (100 * (s.step % s.interval)) / s.interval) + '%'
  targets.forEach((b, i) => {
    b.hidden = i >= s.slots.length
    const id = s.slots[i] ?? 'empty',
      danger = s.enemies[id]
    if (id === 'empty') return drawEmpty(b, s.frozen?.[i])
    b.className = danger ? 'danger' : ''
    const isBoss = s.boss?.enemy === id
    b.classList.toggle('boss', isBoss)
    b.classList.toggle('merchant', id === 'merchant')
    b.classList.toggle('chest', id === 'chest')
    const doubled = s.doubleGold && isTreasure(id)
    const label = doubled ? names[id] + ' ×2' : isBoss ? s.boss[language] : slotLabel(id, s.slots)
    b.disabled = false
    b.replaceChildren()
    if (!stage && scrollIds.includes(id)) b.append(el('i', '', 'parchment on-field ' + id))
    if (!stage && id === 'ticket') b.insertAdjacentHTML('beforeend', icon(id))
    b.append(el('span', label + (danger ? '  −' + danger.damage : '')))
    b.removeAttribute('aria-label')
  })
  $('#main').dataset.act = enemy ? 'fight_weapon' : loot ? 'collect_all' : 'walk'
  $('#main').classList.toggle('fight', !!enemy)
  $('#main').textContent = enemy ? '' : loot ? tr('Взять всё') : tr('Идти дальше')
  if (!enemy) $('#main').insertAdjacentHTML('afterbegin', icon(loot ? 'chest' : 'forward'))
  $('#alt').hidden = !enemy || !!s.boss
  drawInventory(s.bag, s.scrolls, enemy)
  if (!enemy) {
    const tip = $('#tip')
    if (s.merchant?.pending) tip.textContent = tr('Ждём подтверждения оплаты')
    else if (s.merchant?.broken) tip.textContent = tr('Колесо сломано')
    else if (s.merchant && s.merchant.winner == null) tip.textContent = tr('Нажми на торговца, чтобы открыть колесо')
    else if (s.merchant) {
      const [id, amount] = s.merchant.sectors[s.merchant.winner]
      tip.textContent = tr('Выигрыш') + ' · ' + names[id] + ' +' + amount
    }
    else if (s.step < 4) tip.textContent = tr('Нажми на добычу или забери всё')
    else tip.textContent = loot ? tr('Путь свободен. Собери добычу') : tr('Зайди в лавку или иди дальше')
  }
}
function gearCard(item, canEquip) {
  const fists = item.id === 'fists'
  const title = fists ? tr('Кулаки') : names[item.id]
  const card = el(canEquip ? 'button' : 'div', '', 'gear')
  card.classList.toggle('equipped', item.active)
  if (canEquip) {
    card.dataset.act = 'equip:' + item.id
    card.setAttribute('aria-pressed', String(item.active))
  }
  const image = el('span', '', 'product')
  image.innerHTML = icon(item.id)
  const info = el('span', title, 'gear-name')
  if (!fists) info.append(el('span', tr('Заряды × ') + item.count, 'amount'))
  card.append(image, info)
  const chance = Math.round(item.chance * 100)
  const odds = el('span', tr('Шанс атаки'), 'odds')
  const bar = el('span', '', 'odds-bar')
  bar.style.setProperty('--chance', chance + '%')
  odds.append(el('strong', chance + '%'), bar)
  card.append(odds)
  if (item.active) {
    const badge = el('span', '', 'gear-check')
    badge.innerHTML = icon('equipped')
    badge.ariaLabel = tr('Выбрано')
    image.append(badge)
  }
  return card
}
function scrollCards(store = false) {
  const cards = []
  const exceptBosses = tr('кроме боссов.')
  for (const [id, description, emphasis] of [
    ['armageddon', tr('По 1 урону каждому врагу.')],
    ['gold', tr('Добыча умножается на 2,'), tr('действует 5 ходов.')],
    ['escape', tr('Позволяет уйти без потери жизни от всех,'), exceptBosses],
    ['freeze', tr('Позволяет заморозить любого врага,'), exceptBosses],
  ]) {
    const usable = canCast(id)
    const offer = store && state.shops.magic_shop.find(o => o.id === id)
    const quantity = store ? offer.goods[0][1] : state.scrolls?.[id]
    if (!quantity) continue
    const action = store ? 'buy:magic_shop:' + id : 'quick:' + id
    const card = button('', action, 'spell')
    card.disabled = store ? state.coins < offer.price : !usable
    const copy = el('div')
    const title = store && quantity > 1 ? names[id] + ' ×' + quantity : names[id]
    const details = el('small', description)
    if (emphasis) details.append(' ', el('span', emphasis, id === 'gold' ? 'duration' : 'exception'))
    copy.append(el('strong', title), details)
    const instant = id === 'gold' && state.slots.some(isTreasure)
    const cost = el('b', store ? String(offer.price) : !usable ? '—' : instant ? tr('Читать') : tr('В руку'))
    if (store) cost.insertAdjacentHTML('beforeend', icon('coin'))
    const parchment = el('i', '', 'parchment ' + id)
    if (!store) parchment.append(el('span', '×' + quantity))
    card.append(parchment, copy, cost)
    cards.push(card)
  }
  return cards
}
async function showSpell(action, next) {
  await close()
  const [, spell, target] = action.split(':')
  const affected = targets.filter((_, i) => {
    const id = state.slots[i]
    if (target) return target === 'slot' + (i + 1)
    return spell === 'gold' ? isTreasure(id) : state.enemies[id]
  })
  let effect
  if (quality.reducedMotion) notify(names[spell], 900)
  else {
    stage?.cast()
    effect = castEffect($('#scenery'), spell, affected, sound)
    await effect?.landed
  }
  if (spell === 'freeze' && next.step !== state.step) {
    const i = targets.indexOf(affected[0])
    const outgoing = frozenBoard(state, i)
    drawEmpty(targets[i], outgoing.frozen[i])
    stage?.sync(outgoing, state, heldScroll)
    await (effect?.finished ?? delay(240))
  }
}
function inventory() {
  const spells = scrollCards()
  const canEquip = state.bag.length > 0
  const list = el('div', '', 'loadout')
  const fists = { id: 'fists', chance: state.fistsChance, active: !state.bag.some((item) => item.active) }
  for (const item of [...state.bag, fists]) list.append(gearCard(item, canEquip))
  const stats = el('div', tr('Бои'), 'bag-stats')
  stats.insertAdjacentHTML('afterbegin', icon('trophy'))
  stats.append(el('strong', state.kills))
  const note = tr('Шанс атаки — вероятность победить без урона. Удар оружием тратит один заряд, кулаки доступны всегда.')
  modal(
    'bag',
    '',
    tr('Рюкзак'),
    ...(spells.length ? [el('div', tr('Свитки'), 'shelf'), ...spells] : []),
    el('div', canEquip ? tr('Выбери оружие') : tr('Снаряжение'), 'shelf'),
    list,
    el('p', note, 'bag-note'),
    el('div', tr('Статистика похода'), 'shelf'),
    stats,
    button(tr('Вернуться'), 'close', 'primary'),
  )
}
const checkout = $('#checkout')
const agreement = checkout.querySelector('input')
const proceed = checkout.querySelector('[value=accept]')
function confirmPurchase(action) {
  const [, store, id] = action.split(':')
  const summary = $('#purchase-summary')
  if (store === 'ticket') {
    summary.textContent = tr('Билет') + ' × 1 — ' + state.merchant.price + ' ⭐'
    summary.append(el('div', tr('Билет действует до конца похода. Вращение запускается отдельно.') + ' ' +
      tr('Следующий билет в этом походе в 10 раз дороже.'), 'wheel-hint'))
  } else {
    const offer = state.shops[store].find(item => item.stars && item.id === id)
    const goods = offer.goods.map(([key, n]) => names[key] + ' × ' + n)
    summary.textContent = goods.join(', ') + ' — ' + offer.price + ' ⭐'
  }
  for (const link of checkout.querySelectorAll('a')) link.hash = language
  agreement.checked = false
  proceed.disabled = true
  checkout.returnValue = ''
  showDialog(checkout)
  return new Promise(resolve => {
    checkout.onclose = () => resolve(checkout.returnValue === 'accept' && agreement.checked)
  })
}
async function deliverWheelPrize(next) {
  const { sectors, winner } = next.merchant
  const [id, amount] = sectors[winner]
  const sector = $('.wheel-rotor').children[winner]
  sector.classList.add('won')
  const prize = sector.querySelector('.wheel-prize')
  $('.wheel-status').textContent = names[id] + ' +' + amount
  if (quality.reducedMotion) return
  await prize.animate([{ scale: 1 }, { scale: 1.15 }, { scale: 1 }], 480).finished
  if (id === 'coin') return payWinnings({ win: amount, coins: next.coins }, prize)

  const start = centerOf(prize)
  const resource = id === 'live' || id === 'armor'
  const target = resource ? $('#resources').children[id === 'live' ? 0 : 1]
    : id === 'ticket' ? $('.wheel-tickets') : $('[data-act=bag]')
  const end = id === 'ticket' ? ticketAnchor(target, next.tickets) : centerOf(target.querySelector('svg'))
  const bounds = $('#game').getBoundingClientRect()
  const count = Math.min(amount, 6)
  let landed = 0
  const value = id === 'live' ? next.lives : next.armor
  await Promise.all(Array.from({ length: count }, async (_, i) => {
    await flyReward(id, start, end, bounds, i, count, 0)
    if (resource) target.lastChild.textContent = value - amount + Math.round(++landed * amount / count)
    if (id === 'ticket') setTicketBalance(target, next.tickets)
    if (i === 0 || i === count - 1)
      target.animate([{ scale: 1 }, { scale: 1.14 }, { scale: 1 }], 190)
  }))
}

// The invoice buys a ticket. Only a separate, confirmed spin can animate a prize.
async function merchantAction(action) {
  const prev = state
  const wheel = prev.merchant
  if (!wheel || wheel.broken || windowId !== 'merchant') return
  const checking = action === 'merchant-check'
  const spinning = action.startsWith('spin:merchant:')
  const paid = !spinning && !checking && !prev.demo
  const app = tg()
  if (paid) {
    if (!app?.openInvoice || !app.isVersionAtLeast('6.1')) return notify(tr('Обновите Telegram'))
    if (!await confirmPurchase(action)) return
  }
  const controls = [...document.querySelectorAll('#modal button:enabled')]
  controls.forEach(button => { button.disabled = true })
  try {
    let next = await request(checking ? 'state' : action, { termsAccepted: paid })
    if (next.invoice) {
      const status = await new Promise(resolve => app.openInvoice(next.invoice, resolve))
      if (status === 'cancelled') return
      if (status !== 'paid' && status !== 'pending') return notify(tr('Оплата не прошла'))
      $('.wheel-status').textContent = tr('Ждём подтверждения оплаты')
      // Telegram may close the invoice before the bot receives successful_payment.
      for (const wait of [350, 650, 1000, 1600, 2400, 3500]) {
        await delay(wait)
        next = await request('state')
        if (next.merchant?.id !== wheel.id) break
      }
      if (next.merchant?.id === wheel.id) next.merchant.pending = true
    }
    const confirmed = next.merchant?.previousId === wheel.id
    const sameWheel = confirmed || next.merchant?.id === wheel.id
    try {
      if (confirmed && spinning) {
        setTicketBalance($('#ticket-count'), prev.tickets - 1)
        setTicketBalance($('.wheel-tickets'), prev.tickets - 1)
        await turnWheel(next.merchant.winner, sound)
        sound('payout')
        await deliverWheelPrize(next)
        if (next.merchant.broken) await breakWheel()
      } else if (confirmed && next.tickets > prev.tickets) sound('loot')
    } finally {
      state = next
      await withLoader('area', locationAssets(next))
      redraw(sameWheel ? prev : undefined)
      if (sameWheel) {
        shop('merchant')
        $('.wheel-action').focus({ preventScroll: true })
      } else await close()
    }
  } finally {
    controls.forEach(button => { button.disabled = false })
  }
}
let shopTimer
function shop(id) {
  clearInterval(shopTimer)
  if (!state.shops[id]) return close()
  if (id === 'merchant') {
    if (!state.merchant) return close()
    return modal(id, names[id], tr('Колесо удачи'), ...merchantWheel(state, names))
  }
  if (id === 'magic_shop') {
    modal(id, '', names[id], ...scrollCards(true), button(tr('Вернуться'), 'close', 'primary'))
    return wallet(state.coins)
  }
  const slots = id === 'slot_machine'
  const rows = slots ? [...casino(state, sound), button(tr('Таблица выплат'), 'payouts')] : [el('div', '', 'awning')]
  rows.push(...merchandise(id, state, names), button(tr('Дальше'), 'resume'))
  modal(id, '', slotLabel(id, state.slots), ...rows)
  wallet(state.coins)
  const promo = state.starsPromo
  if (!promo || !state.shops[id].some(item => item.stars)) return
  const clock = $('#content .promo-clock')
  const tick = () => {
    if (windowId !== id) return clearInterval(shopTimer)
    const seconds = Math.max(0, Math.ceil((promo.deadline - Date.now()) / 1000))
    if (clock) clock.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(n => String(n).padStart(2, '0')).join(':')
    if (!seconds && !busy) {
      clearInterval(shopTimer)
      dispatch('refresh-shop')
    }
  }
  shopTimer = setInterval(tick, 1000)
  tick()
}
function soundControl() {
  const b = button(tr('Эффекты'), 'sound')
  b.insertAdjacentHTML('afterbegin', icon('speaker'))
  return b
}
function syncAudio() {
  const on = !document.body.classList.contains('muted')
  for (const b of document.querySelectorAll('[data-act=music]')) {
    b.setAttribute('aria-pressed', String(musicEnabled))
    b.title = musicEnabled ? tr('Выключить музыку') : tr('Включить музыку')
    if (!b.querySelector('svg')) b.textContent = musicEnabled ? tr('Музыка вкл.') : tr('Музыка выкл.')
  }
  for (const b of document.querySelectorAll('[data-act=sound]')) {
    b.setAttribute('aria-pressed', String(on))
    b.title = on ? tr('Выключить эффекты') : tr('Включить эффекты')
    b.querySelector('use').setAttribute('href', on ? '#speaker' : '#silent')
  }
}
let openingStory = false
let storyIndex = 0

// Only publish a CSS background after decoding it. Missing illustrations leave
// a readable caption and working navigation even if the network stays offline.
async function comic(id) {
  try {
    const image = await within(loadArtwork(graphic('comic/' + id + '.jpg')), graphicsBudget)
    if (!image) return null
    document.documentElement.style.setProperty('--comic-' + id, 'url("' + image.src + '")')
    return image
  } catch {
    return null
  }
}

function comicPanel(art, id, description, speech, speaker, caption) {
  const panel = el('div', '', 'comic-panel panel-' + id)
  if (art) {
    art.alt = description
    panel.append(art)
  } else panel.append(el('p', description, 'missing-art'))
  if (caption) panel.append(el('span', caption, 'comic-time'))
  panel.append(el('div', speech, 'speech ' + speaker))
  return panel
}
function storyNav(index, count) {
  const back = button(index ? tr('Назад') : tr('Пропустить'), index ? 'story:' + (index - 1) : 'close')
  const last = index === count - 1
  const exit = finished ? tr('К итогам') : openingStory ? tr('В путь') : tr('К меню')
  const next = button(last ? exit : tr('Далее'), last ? 'close' : 'story:' + (index + 1), 'primary')
  next.querySelector('svg')?.remove()
  return group(back, el('span', (index + 1) + ' / ' + count), next)
}
function reunionSlides(run) {
  const last = Math.min(state.mission.stage, gifts.length)
  const first = run ? Math.max(1, run.mission.stage) : last
  const slides = [0]
  for (let i = first; i <= last; i++) slides.push(i)
  return slides
}
async function storyArt(index, reunion, run) {
  if (!reunion) return Promise.all([comic(index * 2 + 1), comic(index * 2 + 2)])
  const id = reunionSlides(run)[index]
  const url = 'https://storage.googleapis.com/treasure-trip/media/story/' + (id ? prize(id).art : 'reunion') + '.webp'
  return [await preloadImage(url).catch(() => null)]
}
async function storyPage(index, prepared) {
  const reunion = (openingStory || finished) && state.mission.stage
  const art = prepared ?? await withLoader('screen', () => storyArt(index, reunion, finished))
  storyIndex = index
  if (reunion) return reunionPage(index, art[0])
  const pages = [
    [
      [1, tr('Лис обнимает принцессу на закате.'), tr('Я люблю тебя.\nЯ всегда буду тебя защищать.'), 'fox'],
      [2, tr('У ворот тюрьмы стражник останавливает Лиса.'), tr('Она собирала травы. Её обвинили в колдовстве!'), 'guard', tr('Позже…')],
    ],
    [
      [3, tr('Принцесса за решёткой. Стражник показывает монету.'), tr('За её свободу — ') + state.ransom.goal.toLocaleString(language) + tr(' монет.'), 'guard'],
      [4, tr('Лис отправляется за сокровищами.'), tr('Я соберу выкуп.\nЖди меня!'), 'fox'],
    ],
  ]
  const nav = storyNav(index, pages.length)
  modal('story', '', '', ...pages[index].map((args, i) => comicPanel(art[i], ...args)), nav)
  nav.lastChild.focus({ preventScroll: true })
}
const rewards = () => [
  {
    art: 'ring', title: tr('Кольцо рассвета'),
    task: tr('Подарить принцессе кольцо с солнечным камнем.'),
    wish: tr('«Помнишь наш закат? Я хочу найти камень такого же цвета».'),
    thanks: tr('«Теперь у меня всегда с собой кусочек нашего заката!»'),
  },
  {
    art: 'house', title: tr('Дом у озера'),
    task: tr('Построить дом для двоих на лесной поляне.'),
    wish: tr('«А если построить дом у озера? С крыльцом на двоих!»'),
    thanks: tr('«А на крыльце мы будем встречать рассвет».'),
  },
  {
    art: 'garden', title: tr('Зимний сад'),
    task: tr('Вырастить целебные травы даже среди снегов.'),
    wish: tr('«Зимой в деревне кончаются травы. Давай вырастим их под стеклом!»'),
    thanks: tr('«Эти травы помогут всей деревне!»'),
  },
  {
    art: 'airship', title: tr('Небесный корабль'),
    task: tr('Вместе увидеть острова над облаками.'),
    wish: tr('«Видишь тень на облаках? Вдруг там целый остров?»'),
    thanks: tr('«Куда летим, капитан?»'),
  },
  {
    art: 'tower', title: tr('Звёздная башня'),
    task: tr('Построить обсерваторию и дать имя новой звезде.'),
    wish: tr('«С высоты я заметила новую звезду. Как бы разглядеть её поближе?»'),
    thanks: tr('«Смотри, две звезды рядом. Как мы с тобой!»'),
  },
]
let gifts = rewards()
function prize(stage) {
  if (!stage) return { art: 'princess', title: tr('Выкуп'), thanks: tr('«Ты сдержал обещание!»') }
  return gifts[stage - 1]
}
const gold = value => value.toLocaleString(language)
function badge(stage) {
  const art = prize(stage).art
  const badge = el('span', '', 'prize ' + art)
  if (stage) badge.innerHTML = icon('gift-' + art)
  return badge
}
function chapterCast(board = state) {
  return board.mission.stage ? ['fox', 'princess'] : ['fox']
}
function tableau(zone) {
  const ids = chapterCast()
  const host = el('div', '', 'tableau ' + (ids.includes('princess') ? 'together' : ids.includes('guard') ? 'waiting-guard' : 'solo'))
  // The cast has already been loaded with the area, before mounting the chapter.
  const fallback = ids.includes('princess') ? 1 : 4
  if (stage?.ready(state, zone, ids)) {
    stage.portrait(host, ids).catch(error => {
      console.warn('Portrait unavailable', error)
      host.hidden = true
    })
  } else if (!document.documentElement.style.getPropertyValue('--comic-' + fallback)) host.hidden = true
  return host
}
function menu() {
  modal(
    'menu',
    state.demo ? tr('Локальное демо') : 'Treasure Trip',
    state.name,
    $('.start .invite').cloneNode(true),
    button(tr('Продолжить'), 'resume', 'primary'),
    group(button(tr('Рекорды'), 'top'), button(tr('Правила'), 'help')),
    group(soundControl(), button(tr('Музыка'), 'music')),
    group(button(tr('Настройки'), 'settings'), button(tr('Друзья'), 'friends')),
    group(button(tr('Пролог'), 'story:0'), button(tr('Домой'), 'confirm')),
    button(tr('На главный экран'), 'home'),
  )
  syncAudio()
}
// Older servers may still report repeating gift tiers.
const freeStage = gifts.length + 1
function score(info) {
  return info.score ?? (state.ransom.goal * (2 ** info.stage - 1) + info.goal - info.remaining)
}
// The server settles a journey once, on return. Preview its credits without touching the wallet.
function projectedGoal(info, pending) {
  const total = score(info) + pending
  let { stage, goal, remaining } = info
  while (stage < freeStage && pending >= remaining) {
    pending -= remaining
    stage++
    goal *= 2
    remaining = goal
  }
  return stage < freeStage ? { stage, goal, remaining: remaining - pending } : { stage, score: total }
}
function goalPanel(info) {
  const panel = el('div', '', 'trip-account')
  const title = el('strong')
  const balance = el('b')
  const rail = el('div', '', 'trip-rail')
  const fill = el('i')
  rail.append(fill)
  panel.append(title, balance, rail)
  function draw(pending) {
    const { stage, goal, remaining: left, score: total } = projectedGoal(info, pending)
    rail.hidden = stage >= freeStage
    title.textContent = rail.hidden ? tr('Для души') : prize(stage).title
    balance.textContent = rail.hidden ? tr('Очки выкупа · ') + gold(total)
      : tr('Осталось ') + gold(left) + tr(' из ') + gold(goal)
    if (!rail.hidden) fill.style.width = (100 * (1 - left / goal)) + '%'
  }
  draw(state.checkpointCoins ?? 0)
  return { panel, balance, rail, fill, draw }
}
function showGoal(host = $('#game'), earned) {
  $('#goal')?.remove()
  const summary = earned !== undefined
  const duration = summary ? 3000 : 2000
  const animate = summary && earned > 0 && !quality.reducedMotion
  const { panel, balance, rail, fill, draw } = goalPanel(state.mission)
  if (!summary) panel.id = 'goal'
  panel.setAttribute('role', 'status')
  const loot = el('span', '', 'step-loot')
  if (summary) {
    loot.innerHTML = icon('coin')
    loot.append('+' + gold(earned))
    panel.prepend(loot)
  }
  host.append(panel)
  panel.setAttribute('aria-label', panel.textContent)
  if (animate) {
    const start = performance.now()
    function tick(now) {
      if (!panel.isConnected) return
      const t = Math.max(0, Math.min(1, (now - start - 430) / 1350))
      const fraction = t * t * (3 - 2 * t)
      draw((state.checkpointCoins ?? 0) - Math.round(earned * (1 - fraction)))
      if (t < 1) requestAnimationFrame(tick)
    }
    const count = Math.min(earned, 9)
    const origin = loot.getBoundingClientRect()
    const target = (rail.hidden ? balance : fill).getBoundingClientRect()
    const dx = target.right - origin.left - origin.width / 2
    const dy = target.top + target.height / 2 - origin.top - origin.height / 2
    tick(start)
    for (let i = 0; i < count; i++) {
      const coin = el('span', '', 'trip-coin')
      coin.innerHTML = icon('coin')
      loot.append(coin)
      coin.animate([
        { opacity: 0, transform: 'scale(.6)' },
        { opacity: 1, transform: `translate(0,${dy * .65}px) scale(.8)`, offset: .34 },
        { opacity: 1, transform: `translate(${dx * .35}px,${dy}px) scale(.65)`, offset: .62 },
        { opacity: 0, transform: `translate(${dx}px,${dy}px) rotate(260deg) scale(.4)` },
      ], { delay: 260 + i * 1000 / count, duration: 540, fill: 'both' })
    }
  }
  if (!quality.reducedMotion) panel.animate([
    { opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, offset: .08 },
    { opacity: 1, offset: summary ? .91 : .8 }, { opacity: 0 },
  ], duration)
  return delay(duration).then(() => panel.remove())
}
function reunionPage(index, image) {
  const stage = Math.min(state.mission.stage, freeStage)
  const slides = reunionSlides(finished)
  const id = slides[index]
  const { title, task, wish, thanks } = prize(id)
  const dream = id === stage
  const page = el('section', '', 'reunion')
  const frame = el('div', '', 'comic-panel')
  const heading = id ? title : tr('Принцесса свободна!')
  if (image) {
    image.alt = heading
    frame.append(image)
  } else frame.hidden = true
  const nav = storyNav(index, slides.length)
  page.append(el('small', !id ? tr('Обещание Лиса') : dream ? tr('Следующая мечта') : tr('Мечта сбылась')),
    el('h2', heading), frame, el('blockquote', dream ? wish : thanks))
  if (dream) page.append(el('p', task))
  if (id === gifts.length && stage === freeStage)
    page.append(el('p', tr('Теперь каждый поход приносит очки выкупа. Сколько соберём вместе?')))
  page.append(nav)
  modal('reunion', '', '', page)
  nav.lastChild.focus({ preventScroll: true })
}
async function results(animate = false) {
  const run = finished
  const { earned } = state.settlement
  const unsettled = earned - run.checkpointCoins
  const info = animate ? projectedGoal(run.mission, run.checkpointCoins) : state.mission
  await withLoader('screen', () => Promise.all([comic(4), !info.stage && comic('princess')]))
  music('end')
  const endless = info.stage >= freeStage
  const advanced = run.mission.stage < Math.min(state.mission.stage, freeStage)
  const page = el('section', '', 'road')
  const stats = el('div', '', 'trip-stats')
  const numbers = [tr('Шаги'), tr('Бои'), tr('Рекорд')].map(label => {
    const cell = el('div', label)
    const number = el('b', '0')
    cell.prepend(number)
    stats.append(cell)
    return number
  })
  const loot = el('div', '', 'trip-loot')
  const amount = el('b')
  loot.innerHTML = icon('coin')
  loot.append(amount)
  const account = el('div', '', 'trip-account')
  const balance = el('b')
  const bar = el('i')
  account.append(el('strong', endless ? tr('Для души') : prize(info.stage).title), balance)
  if (!endless) {
    const rail = el('div', '', 'trip-rail')
    rail.append(bar)
    account.prepend(badge(info.stage))
    account.append(rail)
  }
  const actions = el('div', '', 'trip-actions')
  const title = el('h2', tr('Дорога домой'))
  const caption = el('small', tr('Добыто за поход'))
  actions.append(button(tr('Ещё раз'), 'play', 'primary'),
    group(button(tr('Рекорды'), 'top'), button(tr('На главную'), 'home')))
  page.append(title, stats, caption, loot, account, actions)
  modal('end', '', '', page)

  // Keep the final layout in place while revealing each block from the top down.
  const statsAt = 1100
  const lootAt = statsAt + 1400
  const progressAt = lootAt + 600
  const actionsAt = lootAt + 2000
  const totals = [run.step, run.kills, state.best]
  function draw(t) {
    const ease = x => 1 - (1 - Math.min(1, Math.max(x, 0))) ** 3
    totals.forEach((n, i) => {
      numbers[i].textContent = gold(Math.round(n * ease((t - statsAt - 150 - i * 130) / 960)))
    })
    amount.textContent = '+' + gold(Math.round(earned * ease((t - lootAt - 120) / 1100)))
    const fraction = ease((t - progressAt) / 1250)
    if (endless) {
      balance.textContent = tr('Очки выкупа · ') + gold(score(info) + (animate ? Math.round(unsettled * fraction) : 0))
    } else {
      const left = info.remaining - (animate ? Math.round(Math.min(info.remaining, unsettled) * fraction) : 0)
      balance.textContent = left ? tr('Осталось ') + gold(left) + tr(' из ') + gold(info.goal) : tr('Цель достигнута!')
      bar.style.width = 100 * (1 - left / info.goal) + '%'
    }
  }
  if (!animate) return draw(actionsAt)
  const reduced = quality.reducedMotion
  if (reduced && !advanced) return draw(actionsAt)

  const skip = button(tr('К итогам'), 'skip-count')
  page.append(skip)
  actions.inert = true
  actions.style.visibility = 'hidden'
  const motions = []
  function reveal(node, delay, duration) {
    motions.push(node.animate([
      { opacity: 0, transform: 'translateY(2cqw)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { delay, duration, easing: 'ease-in-out', fill: 'backwards' }))
  }
  function complete(skipped) {
    run.skip = null
    skip.remove()
    if (advanced) {
      sound('victory')
      return skipped ? storyPage(0) : dispatch('story:0')
    }
    draw(actionsAt)
    if (skipped) {
      for (const motion of motions) motion.finish()
      loot.querySelectorAll('.trip-coin').forEach(coin => coin.remove())
    }
    actions.style.visibility = ''
    actions.inert = false
    if (!skipped) {
      reveal(actions.firstChild, 0, 750)
      reveal(actions.lastChild, 260, 750)
    }
  }
  run.skip = () => complete(true)
  const start = performance.now()
  let ticks = 0
  function tick(now) {
    if (finished !== run || windowId !== 'end' || !page.isConnected || !run.skip) return
    const t = Math.max(0, now - start)
    if (t >= (reduced ? 1300 : actionsAt)) return complete(false)
    draw(reduced ? actionsAt : t)
    if (!reduced && earned && ticks < 9 && t > lootAt + 150 + ticks * 185) {
      sound('coin-tick')
      ticks++
    }
    requestAnimationFrame(tick)
  }
  tick(start)
  if (reduced) return
  reveal(title, 0, statsAt)
  reveal(stats, statsAt, 700)
  reveal(caption, lootAt, 500)
  reveal(loot, lootAt + 100, 600)
  reveal(account, lootAt + 350, 650)
  if (unsettled) {
    for (let i = 0; i < 14; i++) {
      const coin = el('span', '', 'trip-coin')
      coin.innerHTML = icon('coin')
      loot.append(coin)
      coin.animate([{ opacity: 0, transform: 'scale(.3)' },
        { opacity: 1, transform: 'translate(' + (Math.random() * 52 - 26) + 'cqw,-11cqw) rotate(150deg)', offset: .35 },
        { opacity: 0, transform: 'translateY(23cqw) rotate(400deg) scale(.55)' }],
        { duration: 880, delay: lootAt + 250 + i * 65, easing: 'ease-in', fill: 'both' }).finished.then(() => coin.remove())
    }
  }
}
function flashDamage() {
  $('#fx').animate([{ opacity: 0.8 }, { opacity: 0 }], 550)
}
const landscape = zone => graphic(zone < 9 ? 'lands.jpg' : 'lands2.jpg')
const artwork = new Map()
const decodedPaintings = new Map()
const loadPainting = zone => loadArtwork(landscape(zone))
function loadArtwork(url) {
  if (!artwork.has(url)) {
    // Reuse the same decoded file for CSS backgrounds, cards and WebGL.
    const painting = loadResource(url, async bytes => {
      const src = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
      try {
        return await decodeImage(src)
      } catch (error) {
        URL.revokeObjectURL(src)
        throw error
      }
    }).catch(error => {
      // A host without CORS can still supply the CSS landscape.
      if (error instanceof TypeError && navigator.onLine) return preloadImage(url)
      throw error
    }).then(image => {
      decodedPaintings.set(url, image)
      return image
    }).catch(() => {
      artwork.delete(url)
      return null
    })
    artwork.set(url, painting)
  }
  return artwork.get(url)
}

let renderer, sceneTask, noWebGL = false
function fetchScene() {
  if (renderer || noWebGL) return Promise.resolve()
  if (!sceneTask) {
    sceneTask = loadScene().catch(async () => {
      await delay(600)
      return loadScene()
    }).then(module => {
      try {
        renderer = module.createStage($('#world'), targets, quality)
      } catch (error) {
        noWebGL = true
        console.warn('WebGL unavailable', error)
        notify(tr('Режим без 3D'))
      }
    }).catch(error => console.warn('Scene unavailable', error))
      .finally(() => { sceneTask = null })
  }
  return sceneTask
}

// Keep the WebGL cache even when a slow or failed model forces this turn into
// flat mode. Never expose a partially populated canvas or its hit coordinates.
function selectStage() {
  const ready = renderer?.ready(state, state.zone) && decodedPaintings.has(landscape(state.zone))
  if (!ready && stage) {
    stage.hide()
    stage.settle()
    for (const button of targets) button.removeAttribute('style')
  }
  stage = ready ? renderer : null
  $('#game').classList.toggle('flat', !stage)
}

function attachLateScene() {
  if (busy || document.hidden || finished || $('#game').hidden || $('#chapter') || windowId) return
  if (!decodedPaintings.has(landscape(state.zone))) return
  panorama($('#land'), state.zone)
  if (stage || !renderer?.ready(state, state.zone)) return
  selectStage()
  drawControls(state)
  stage.sync(state, undefined, heldScroll, true)
  stage.drawNow()
}

function restoreGraphics() {
  if (document.hidden || $('#game').hidden || finished) return
  locationAssets(state, { reconnect: true })
}

const graphicsBudget = 8500
// Start downloads while the previous turn's effects are still playing. The
// returned function joins that same work when the board is ready to change.
function locationAssets(board, { zone = board.zone, chapter = false, reconnect = false } = {}) {
  const cast = chapter ? chapterCast(board) : []
  const images = ['gear.webp']
  if (board.slots.includes('merchant')) images.push('merchant.webp')
  if (board.doubleGold || scrollIds.some(key => board.scrolls?.[key] || board.slots.includes(key))) images.push('scrolls.png')

  let progress = 0, report
  function advance(amount) {
    progress += amount
    report?.(progress)
  }
  const painting = loadPainting(zone).then(() => advance(30))
  const icons = Promise.allSettled(images.map(file => sprite(file, !reconnect))).then(() => advance(20))
  const portrait = chapter && comic(cast.includes('princess') ? 1 : 4)
  const models = fetchScene().then(async () => {
    const tasks = renderer?.preload(board, zone, cast, reconnect) ?? []
    const complete = () => advance(50 / (tasks.length + 1))
    await Promise.all(tasks.map(task => task.then(complete)))
    if (chapter) {
      await painting
      if (!renderer?.ready(board, zone, cast) || !decodedPaintings.has(landscape(zone))) await portrait
    }
    complete()
  })
  const ready = Promise.all([painting, icons, models]).then(attachLateScene)
    .catch(error => console.warn('Area unavailable', error))
  // A previous timeout should not cost another full wait on every tap.
  const background = !stage && !chapter && !$('#game').hidden && $('#land').dataset.requestedZone === String(zone)
  return async show => {
    report = show
    report(progress)
    try {
      await within(background ? icons : ready, graphicsBudget)
    } catch {
      // Only release the UI. A late complete scene can still join between moves.
    } finally {
      report = null
    }
  }
}

async function play(enter = false) {
  finishChapter?.()
  fetchScene()
  const art = await withLoader('area', async report => {
    state = await request('state', { enter })
    const opening = enter && state.showIntro === true
    const prepare = locationAssets(state, { chapter: opening })
    let base = 20, progress = 0
    const update = () => report(base + progress * (opening ? .6 : .8))
    const [page] = await Promise.all([
      opening && storyArt(0, state.mission.stage, null).then(images => {
        base += 20
        update()
        return images
      }),
      prepare(value => {
        progress = value
        update()
      }),
    ])
    return page
  })
  finished = null
  openingStory = !!art
  redraw(undefined, true)
  if (openingStory) return storyPage(0, art)
  await close()
  showBonus()
}
function showDailyBonus() {
  const { day, coins, rewards, nextAt } = state.dailyBonus
  const days = el('div', '', 'daily-days')
  rewards.forEach((amount, i) => {
    const tile = el('div', '', i + 1 === day ? 'today' : i < day ? 'earned' : '')
    tile.append(el('small', i + 1))
    tile.insertAdjacentHTML('beforeend', icon('coin'))
    tile.append(el('strong', '+' + amount))
    days.append(tile)
  })
  const time = new Date(nextAt * 1000).toLocaleString(language, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
  modal('daily', tr('Ежедневный бонус'), '+' + coins + tr(' монет'),
    el('div', tr('Бонус каждый день:')), days,
    el('p', tr('Монеты уже на счету. Пропустишь день — серия начнётся заново.')),
    el('div', tr('Следующий бонус · ') + time, 'daily-next'),
    button(tr('Далее'), 'close', 'primary'))
}
function showBonus() {
  if (state.dailyBonus) {
    showDailyBonus()
    // Only play on entry. A language change redraws the calendar separately.
    payWinnings({ win: state.dailyBonus.coins, coins: state.coins }, $('.daily-days .today svg'))
      .catch(error => console.warn('Daily reward animation unavailable', error))
    return
  }
  if (state.bonus)
    modal('bonus', tr('Друзья'), tr('Подарок'), button(tr('Забрать ') + state.bonus + tr(' монет'), 'bonus', 'primary'))
}
async function fadeBoard() {
  if (quality.reducedMotion) return
  await $('#world').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-in' }).finished
}
async function finishLocation(earned, prepare) {
  const game = $('#game')
  const summary = el('div', '', 'summary')
  summary.id = 'chapter'
  game.inert = true
  game.classList.add('travelling', 'finishing')
  try {
    if (!quality.reducedMotion) await stage?.depart()
    stage?.hide() // redraw() resumes rendering with the new zone.
    $('main').append(summary)
    // Keep the old painting and camera until the last coin has landed.
    await delay(1000)
    await showGoal(summary, earned)
    // Keep the outgoing targets hidden until the new chapter can replace them.
    await withLoader('area', prepare)
  } finally {
    summary.remove()
    game.classList.remove('travelling', 'finishing')
    game.inert = false
  }
}
async function reveal(chapter, zone = state.zone, onContinue) {
  const { step } = state
  const [name, story] = lands[zone]
  const reduced = quality.reducedMotion
  const stepDuration = reduced ? 240 : 940
  document.body.classList.remove('waiting')
  $('#toast').hidden = true
  const screen = el('div', '', 'passage')
  screen.id = 'chapter'
  screen.dataset.zone = zone

  const panel = el('div', '', 'caption')
  let arrival
  if (chapter) {
    music('travel', zone)
    screen.classList.add('opening')
    sound('chapter')
    if (!reduced) arrival = $('#world').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1050, easing: 'ease-out' })
    const medallion = tableau(zone)
    const heading = el('h2', name)
    heading.dataset.title = name
    panel.append(medallion, el('small', tr('Глава ') + (zone + 1)), heading, el('p', story))
    screen.append(button(tr('Далее'), 'continue', 'primary'))
  } else {
    screen.style.setProperty('--duration', stepDuration + 'ms')
    panel.append(el('strong', tr('Шаг ') + step))
  }
  screen.append(panel)
  $('main').append(screen)
  $('#game').inert = true
  $('#game').classList.add('travelling')
  let stop
  function settle() {
    drawControls(state)
    screen.remove()
    $('#game').inert = false
    $('#game').classList.remove('travelling')
    stop?.()
    stage?.settle()
    if (chapter) music(state.boss ? 'boss' : state.slots.some((id) => state.enemies[id]) ? 'battle' : 'travel', state.zone)
  }
  try {
    if (!reduced) stage?.travel(chapter, step)
    stage?.drawNow()
    stop = footsteps(chapter, reduced)
    if (chapter) {
      // Waiting for “Далее” must leave the menu free to handle actions.
      const proceedButton = screen.querySelector('button')
      if (!$('#options').open && !windowId) proceedButton.focus({ preventScroll: true })
      finishChapter = async (proceed) => {
        finishChapter = null
        if (proceed && !reduced) {
          const duration = 850
          stop?.()
          screen.inert = true
          // Even an immediate tap must keep the painting full-size until the road is opaque.
          await arrival.finished
          screen.classList.add('departing')
          stage?.descend(duration)
          await screen.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration, easing: 'ease-in-out', fill: 'forwards',
          }).finished
        }
        settle()
        if (proceed) await onContinue?.()
      }
      return
    }
    await delay(stepDuration)
  } finally {
    if (!finishChapter) settle()
  }
}
async function act(a, pending) {
  wake()
  if (!/^(play$|buy:|spin:|loot:|slot[1-5]$|fight_weapon$|walk$|collect_all$|run$)/.test(a)) sound(a)
  if (a.startsWith('preview:')) {
    const zone = Number(a.slice(8))
    const scroll = $('#content').scrollTop
    await withLoader('area', locationAssets(state, { zone, chapter: true }))
    if (stage && !stage.ready(state, zone, chapterCast())) return notify(tr('Нет связи. Проверь сеть и попробуй ещё раз.'), 3700)
    clearTimeout(pending)
    await fadeBoard()
    finishChapter?.()
    await close()
    panorama($('#land'), zone)
    stage?.setTheme(zone)
    return reveal(true, zone, async () => {
      panorama($('#land'), state.zone)
      stage?.setTheme(state.zone)
      await map()
      $('#content').scrollTop = scroll
    })
  }
  if (a.startsWith('story:')) return storyPage(Number(a.slice(6)))
  if (a === 'close' && (windowId === 'story' || windowId === 'reunion')) {
    if (finished) return results()
    if (!openingStory) return menu()
    openingStory = false
    // Start the camera behind the opaque prologue before fading it out.
    const prologue = $('#modal')
    prologue.inert = true
    try {
      await reveal(true, state.zone, showBonus)
      if (!quality.reducedMotion)
        await prologue.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'ease-in-out' }).finished
    } finally {
      await close()
      prologue.inert = false
    }
    return
  }
  if (a === 'close' && windowId === 'daily') {
    // Let either close button skip the remaining flights without losing the total.
    for (const coin of document.querySelectorAll('.payout-coin')) {
      for (const motion of coin.getAnimations()) motion.finish()
    }
    await close()
    delete state.dailyBonus
    return showBonus()
  }
  switch (a) {
    case 'magic_boss':
    case 'reset_magic':
      if (!state.magicDemo) return
      $('#toast').hidden = true
      $('#goal')?.remove()
      state = await request(a)
      await withLoader('area', locationAssets(state))
      hints.reset()
      redraw()
      return
    case 'sync':
      return play()
    case 'play':
      return play(true)
    case 'continue':
      return finishChapter?.(true)
    case 'resume':
    case 'close':
      return close()
    case 'home':
      if (windowId === 'menu') await close()
      return home()
    case 'skip-count':
      return finished?.skip?.()
    case 'menu':
      return menu()
    case 'bag':
      return openWindow('bag')
    case 'ticket-info':
    case 'wealth-info':
      return modal(a, ...counterHint(a, state), button(tr('Вернуться'), 'close', 'primary'))
    case 'help':
      return modal(
        'help',
        tr('Памятка'),
        tr('Как играть'),
        el('p', tr('Выбери свиток слева и нажми на врага или на кнопку свитка внизу. Повторное нажатие слева вернёт оружие.')),
        el(
          'p',
          tr('Собирай добычу на четырёх площадках. В сундуке от 5 до 15 монет. Раз в ') + state.interval + tr(' шагов открывается новая земля.'),
        ),
        el(
          'p',
          tr('Нажми на врага, чтобы выбрать цель. Щит поглощает часть урона. Можно победить без урона даже кулаками. Оружие повышает шанс. Выбери его в рюкзаке во время боя.'),
        ),
        el(
          'p',
          tr('Уход стоит одно сердце. При нуле ещё можно выжить. Ниже нуля поход заканчивается. Рекорд — самый дальний шаг.'),
        ),
        el('p', tr('В конце каждой главы босс. Уйти нельзя. Каждый удар снимает одно деление здоровья. За победу получишь жизнь, оружие, сундук, свиток или билет.')),
        el('p', tr('Заходи каждый день. Через сутки после регистрации первый повторный вход принесёт 10 монет. С пятого дня получай по 50 монет.')),
        button(tr('Назад'), 'menu'),
      )
    case 'map':
      return map()
    case 'friends': {
      const { friends, invite } = await withLoader('window', () => request('friends'))
      const share = button(tr('Пригласить друга'), 'share', 'primary')
      share.dataset.invite = invite
      return modal(
        'friends',
        tr('В поход вместе'),
        tr('Друзья'),
        el('p', tr('В начале похода активные друзья приносят монеты.')),
        ...(invite ? [share] : [el('p', tr('Приглашения доступны в Telegram'))]),
        ...friends.map((name, i) => line(name, i + 1)),
        button(tr('Назад'), 'menu'),
      )
    }
    case 'share': {
      const app = tg()
      if (!app || state?.demo) return notify(tr('Приглашения доступны в Telegram'))
      if (app.shareMessage && app.isVersionAtLeast?.('8.0')) {
        try {
          const { messageId } = await request('share')
          if (messageId) return app.shareMessage(messageId)
        } catch (error) {
          console.warn('Could not prepare invitation', error)
        }
      }
      const invite = $('#content [data-invite]')?.dataset.invite || (await request('friends')).invite
      if (!invite) return notify(tr('Приглашения доступны в Telegram'))
      return app.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(invite))
    }
    case 'journal': {
      const { logs, step } = await withLoader('window', () => request('journal'))
      return modal(
        'journal',
        tr('Шаг ') + step,
        tr('Журнал'),
        ...(logs.length
          ? logs.map(([id, count, why]) =>
              line((names[id] || id) + (why ? ' · ' + journalReason(why) : ''), count ? (count > 0 ? '+' : '') + count : ''),
            )
          : [el('p', tr('На этом поле ещё нет событий'))]),
        button(tr('Назад'), 'menu'),
      )
    }
    case 'payouts':
      modal('slot_machine', '', tr('Выплаты'), payouts(state), button(tr('К автомату'), 'returnCasino', 'primary'))
      return wallet(state.coins)
    case 'returnCasino':
      return shop('slot_machine')
    case 'confirm':
      return modal('confirm', tr('Дорога домой'), tr('Завершить поход?'),
        el('p', tr('Засчитаем все добытые монеты, даже потраченные. Рекорд сохранится. В следующий поход ты отправишься с новым рюкзаком.')),
        button(tr('Вернуться домой'), 'restart', 'primary'), button(tr('Продолжить поход'), 'close'))
    case 'end':
      return results()
    case 'top': {
      const data = await withLoader('window', () => request('top'))
      modal(
        'top',
        data.demo ? tr('Демо • на устройстве') : tr('Топ путешественников'),
        tr('Рекорды'),
        line(tr('Мой путь'), data.best),
        ...data.top.map(([n, v], i) => line(i + 1 + '. ' + n, v)),
        button(tr('Назад'), finished ? 'end' : 'close'),
      )
      return
    }
  }
  if (a.startsWith('quick:')) {
    const id = a.slice(6)
    if (scrollIds.includes(id)) {
      if (!state.scrolls?.[id] || !canCast(id)) return
      heldScroll = heldScroll === id && !windowId ? null : id
      await close()
      redraw(state)
      return
    }
    if ((state.bag.find(item => item.active)?.id ?? 'fists') === id) {
      heldScroll = null
      redraw(state)
      return
    }
    heldScroll = null
    const prev = state
    state = await request('equip:' + id)
    await withLoader('area', locationAssets(state))
    redraw(prev)
    return
  }
  if (a.startsWith('equip:')) {
    heldScroll = null
    if ($('#content .equipped')?.dataset.act === a) {
      await close()
      redraw(state)
      return
    }
  }
  if (a === 'read' || (heldScroll && /^slot[1-5]$/.test(a) && state.enemies[state.slots[Number(a.at(-1)) - 1]])) {
    if (!heldScroll || !canCast(heldScroll)) return
    const target = a === 'read' ? 'slot' + (1 + state.slots.findIndex(id => state.enemies[id])) : a
    a = 'cast:' + heldScroll + (heldScroll === 'freeze' ? ':' + target : '')
  }
  if (a === 'merchant-check' || a.startsWith('stars:ticket:') || a.startsWith('spin:merchant:')) {
    clearTimeout(pending)
    return merchantAction(a)
  }
  let termsAccepted
  const stars = a.startsWith('stars:')
  if (stars && Date.now() < state.starsPromo?.deadline) {
    clearTimeout(pending)
    termsAccepted = await confirmPurchase(a)
    if (!termsAccepted) return
  }
  if (a === 'refresh-shop' || (stars && (!termsAccepted || Date.now() >= state.starsPromo.deadline))) {
    const scroll = $('#content').scrollTop
    state = await request('state')
    await withLoader('area', locationAssets(state))
    redraw()
    shop(windowId)
    $('#content').scrollTop = scroll
    return
  }
  const prev = state
  const batch = a.startsWith('loot:') ? [...a.slice(5)].map(n => Number(n) - 1) : null
  const i = a.startsWith('slot')
    ? Number(a.slice(-1)) - 1
    : a === 'fight_weapon'
      ? state.slots.findIndex((id) => state.enemies[id])
      : -1
  const id = state.slots[i]
  const fight = !!state.enemies[id]
  const weapon = fight && state.bag.find(item => item.active)
  const shooting = weapon?.id === 'item_bow'
  const lastUse = weapon?.count === 1
  if (i >= 0 && !fight && state.slots.some((k) => state.enemies[k]))
    return notify(tr('Сначала победи врагов или уйди'))
  if (state.shops[id]) return openWindow(id)
  const walk = ['walk', 'run', 'collect_all'].includes(a)
  const moving = i >= 0 || walk || batch
  const gathering = !fight && (i >= 0 || a === 'collect_all' || batch)
  const selected = index => index === i || a === 'collect_all' || batch?.includes(index)
  let animationTime = lastUse ? 280 : moving ? 235 : 0
  if (moving) {
    $('#toast').hidden = true
    if (fight && !shooting) {
      const strike = el('div', '', 'strike')
      targets[i].append(strike)
      setTimeout(() => strike.remove(), 300)
    }
    if (!walk && !batch && stage) animationTime = stage.animate(i, fight, lastUse)
    const collectingCoins = state.slots.some((kind, index) => selected(index) && (kind === 'coin' || kind === 'chest'))
    if (!collectingCoins && !shooting) sound(fight ? 'fight' : gathering ? 'loot' : 'walk')
  }
  if (gathering) animationTime = 100
  const settle = a.startsWith('spin:') ? roll(sound, spinSound) : null
  let next
  try {
    if (weapon) drawWeapons(prev.bag, true, weapon)
    ;[next] = await Promise.all([request(a, { termsAccepted }), delay(animationTime)])
  } catch (error) {
    if (weapon) drawWeapons(prev.bag, true)
    if (shooting) stage?.cancelShot()
    throw error
  } finally {
    if (settle) await settle(next?.reels)
  }
  if (a.startsWith('cast:')) {
    clearTimeout(pending)
    document.body.classList.remove('waiting')
    if (a !== 'cast:escape') await showSpell(a, next)
  }
  if (next.invoice) {
    state = next
    const app = tg()
    if (!app?.openInvoice || !app.isVersionAtLeast('6.1')) return notify(tr('Обновите Telegram'))
    app.openInvoice(next.invoice, async (status) => {
      if (status === 'paid') {
        await delay(750)
        dispatch('play')
      }
    })
    return
  }
  const chapter = next.zone !== prev.zone && a !== 'cast:escape'
  const prepare = !next.end && a !== 'restart' && locationAssets(next, { chapter })
  if (gathering) {
    clearTimeout(pending)
    document.body.classList.remove('waiting')
    const taken = prev.slots.flatMap((kind, index) =>
      selected(index) && kind !== 'empty' && !prev.shops[kind] &&
      (next.step !== prev.step || next.slots[index] !== kind) ? [index] : [])
    await collectRewards(taken, prev, next)
  }
  const outcome = next.end ?? next
  const hurt = outcome.lives < prev.lives || outcome.armor < prev.armor
  const countered = next.countered ?? hurt
  let defeatEnemy = false
  if (fight) {
    clearTimeout(pending)
    document.body.classList.remove('waiting')
    if (shooting) {
      sound('shoot')
      if (stage) await delay(stage.release(countered && !prev.boss))
      else await flatShot(targets[i], countered && !prev.boss)
    }
    if (lastUse) {
      const bag = next.end ? [] : next.bag
      drawWeapons(bag, true)
      stage?.finishAttack(bag.find(item => item.active)?.id)
    }
    const bossSurvives = prev.boss && next.boss && !next.end
    if (bossSurvives && !quality.reducedMotion) {
      if (stage) await delay(stage.recoil())
      else await targets[i].animate([
        { transform: 'none' },
        { transform: 'translateY(-4%) scale(.92)' },
        { transform: 'none' },
      ], 400).finished
    }
    if (countered) {
      if (stage) await delay(stage.counter())
      else await targets[i].animate([
        { transform: 'none' },
        { transform: 'translateY(-10%) scale(0.92)', offset: 0.45 },
        { transform: 'translateY(18%) scale(1.24)' },
      ], 390).finished
    }
    defeatEnemy = !bossSurvives && !next.end
  }
  const finalCounter = fight && !!prev.boss && hurt && (defeatEnemy || !!next.end)
  const losses = a !== 'restart' && showLosses(prev, outcome, finalCounter ? 550 : undefined)
  if (fight && hurt && !next.end) sound('damage')
  if (next.end || (a !== 'restart' && outcome.lives < prev.lives)) {
    flashDamage()
    if (!next.end && tg()?.isVersionAtLeast?.('6.1')) tg().HapticFeedback?.impactOccurred('medium')
  }
  if (finalCounter) {
    const stats = document.querySelectorAll('.stat')
    stats[0].lastChild.textContent = outcome.lives
    stats[1].lastChild.textContent = outcome.armor
    if (next.end) await losses
  }
  if (defeatEnemy) {
    const contact = countered && stage?.finishingJab()
    if (contact) await delay(contact)
    defeat(id, hurt)
    await stage?.defeat()
  }
  state = next
  if (next.end || a === 'restart') {
    hints.reset()
    finishChapter?.()
    finished = { ...(next.end ?? prev), mission: prev.mission, checkpointCoins: prev.checkpointCoins ?? 0 }
    sound('end')
    return results(true)
  }
  if (fight && !hurt && !next.boss) sound('victory')
  if (a.startsWith('spin:')) {
    const jackpot = ['first', 'second', 'third'].every(key => next.reels[key] === 'seven')
    sound(!next.win ? 'noWin' : jackpot ? 'jackpot' : 'payout')
  } else if (a.startsWith('buy:') && next.coins < prev.coins) {
    sound('spend')
  } else if (next.coins > prev.coins && (!gathering || quality.reducedMotion)) {
    sound('collect')
  }
  if (next.step !== prev.step) $('#goal')?.remove()
  if (a === 'cast:escape') {
    await withLoader('area', prepare)
    await close()
    $('#toast').hidden = true
    let transition
    if (stage && !quality.reducedMotion) {
      try {
        const painting = await Promise.race([loadPainting(prev.zone), delay(150)])
        transition = stage.teleport(painting)
      } catch (error) {
        // The server already advanced the board. Never strand input on a failed capture.
        console.warn('Scene capture unavailable', error)
      }
    }
    document.body.classList.toggle('teleporting', !!transition)
    try {
      sound('walk')
      stage?.skipTravel()
      redraw(prev, true)
      await transition
    } finally {
      document.body.classList.remove('teleporting')
    }
    return
  }
  if (chapter) {
    clearTimeout(pending)
    document.body.classList.remove('waiting')
    await close()
    await finishLocation((next.checkpointCoins ?? 0) - (prev.checkpointCoins ?? 0), prepare)
  } else await withLoader('area', prepare)
  redraw(prev)
  if (chapter) return reveal(true)
  if (next.step !== prev.step) await reveal(false)
  if (a.startsWith('buy:') || a.startsWith('spin:')) {
    const scroll = $('#content').scrollTop
    if (windowId === 'magic_shop' && next.shops.magic_shop) {
      wallet(next.coins)
      for (const offer of next.shops.magic_shop) {
        const card = $('#content [data-act="buy:magic_shop:' + offer.id + '"]')
        card.disabled = next.coins < offer.price
      }
    } else shop(windowId)
    if (a.startsWith('spin:') && next.win) await payWinnings(next)
    if (a.startsWith('buy:')) {
      $('#content').scrollTop = scroll
      const item = next.shops[windowId].find((o) => o.id === a.split(':')[2])
      if (item) notify(item.goods.map(([k, n]) => names[k] + ' +' + n).join(' • '), 2300)
    }
    return
  }
  if (a.startsWith('equip:')) {
    const scroll = $('#content').scrollTop
    inventory()
    $('#content').scrollTop = scroll
    $('#content .equipped')?.focus({ preventScroll: true })
    return
  }
  await close()
  if (!finalCounter) notifyChanges(prev, next)
}
function notifyChanges(prev, next) {
  const changes = []
  for (const [k, n] of [
    ['lives', tr('Жизнь')],
    ['armor', tr('Броня')],
    ['coins', tr('Монеты')],
  ]) {
    const delta = next[k] - prev[k]
    if (delta) changes.push(n + ' ' + (delta > 0 ? '+' : '') + delta)
  }
  for (const key of scrollIds) {
    const delta = (next.scrolls?.[key] || 0) - (prev.scrolls?.[key] || 0)
    if (delta > 0) changes.push(names[key] + ' +' + delta)
  }
  for (const item of next.bag) {
    const before = prev.bag.find((old) => old.id === item.id)?.count || 0
    if (item.count > before) changes.push(names[item.id] + ' +' + (item.count - before))
  }
  if (changes.length) notify(changes.join('  •  '), 1450)
}
const languages = $('#languages')
let preference = 'auto'
function applyLanguage(value) {
  preference = value
  localizePage(value)
  names = itemNames()
  lands = chapters()
  gifts = rewards()
  for (const option of languages.querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(option.dataset.act === 'language:' + value))
  }
  languages.querySelector('small').textContent = value === 'auto'
    ? tr('По языку Telegram') + ' · ' + (language === 'ru' ? 'Русский' : 'English')
    : tr('Выбрано вручную')
  syncAudio()
}

let initialLanguage, loadScene

function translateView() {
  if (!$('#game').hidden) {
    drawControls(state)
    updateCounters(state, state)
    $('#resources').querySelectorAll('.stat').forEach((stat, i) => {
      stat.setAttribute('aria-label', i === 2 ? names.coin + ' ' + stat.lastChild.textContent : names[['live', 'armor'][i]])
    })
  }
  const chapter = $('#chapter.opening')
  if (chapter) {
    const zone = Number(chapter.dataset.zone)
    const [name, story] = lands[zone]
    const title = chapter.querySelector('h2')
    title.dataset.title = title.textContent = name
    chapter.querySelector('small').textContent = tr('Глава ') + (zone + 1)
    chapter.querySelector('p').textContent = story
    chapter.querySelector('button').textContent = tr('Далее')
  }
  if (!windowId) return
  if (windowId === 'story' || windowId === 'reunion') return dispatch('story:' + storyIndex)
  if (windowId === 'daily') return showDailyBonus()
  if (windowId === 'bonus') return showBonus()
  if (windowId === 'menu') return menu()
  if (windowId === 'slot_machine' && $('#content [data-act="returnCasino"]')) return dispatch('payouts')
  if (['magic_shop', 'shop', 'items_shop', 'slot_machine', 'merchant'].includes(windowId)) return shop(windowId)
  // Only re-open read-only views. Never repeat an action that changes the board.
  if (['map', 'top', 'friends', 'journal', 'help', 'bag', 'confirm', 'ticket-info', 'wealth-info'].includes(windowId)) dispatch(windowId)
}

async function saveLanguage(action) {
  if (languages.disabled || busy || action === 'language:' + preference) return
  languages.disabled = true
  const before = language
  try {
    const data = await request(action)
    if (action !== 'language:' + data.language) throw new Error('Language not saved')
    applyLanguage(data.language)
  } catch {
    languages.querySelector('small').textContent = tr('Не удалось сохранить язык. Попробуй ещё раз.')
    return
  } finally {
    languages.disabled = false
  }
  if (language !== before) translateView()
}

// While one pickup animates, group subsequent taps on this board in tap order.
let pickups, reconnect = false
async function dispatch(a) {
  if (loading && a !== 'dismiss') return
  if (a === 'debt') return showGoal()
  if (a === 'sound' || a === 'music') {
    if (a === 'music') toggleMusic()
    else sound('sound')
    return syncAudio()
  }
  if (a.startsWith('quality:')) return quality.setQuality(a.slice(8))
  if (a === 'settings') {
    showDialog($('#options'))
    $('#quality [aria-pressed=true]')?.focus()
    return
  }
  if (a.startsWith('language:')) return saveLanguage(a)
  if (a === 'dismiss') return close($('#options'))
  if (a === 'options') {
    if (busy || windowId || !$('#intro').hidden) return showDialog($('#options'))
    a = 'menu'
  }
  if (heldScroll === 'gold' && /^slot[1-5]$/.test(a)) a = 'read'
  const slot = /^slot[1-5]$/.test(a) ? a.at(-1) : null
  const kind = slot && state.slots[Number(slot) - 1]
  const pickup = kind && kind !== 'empty' && !state.shops[kind] && !state.slots.some(id => state.enemies[id])
  if (busy) {
    if (pickups?.board === state && (pickup || a === 'collect_all')) {
      // Finish the visual effects only. The original request owns the reward and step.
      pickups.skip = true
      for (const animation of pickups.animations) animation.finish()
      if (!pickups.all) {
        if (a === 'collect_all') pickups.takeRest = true
        else if (!pickups.sent.includes(slot)) pickups.slots.add(slot)
      }
    }
    return
  }
  if (pickup || a.startsWith('loot:') || a === 'collect_all') {
    pickups = {
      board: state, all: a === 'collect_all', sent: slot || a.slice(5), slots: new Set(),
      skip: false, animations: [],
    }
  }
  if (a === 'play' || a === 'sync') reconnect = false
  hints.dismiss()
  busy = true
  languages.disabled = true
  const pending = setTimeout(() => {
    if (!loading && !$('#chapter') && !$('.rolling') && windowId !== 'story') document.body.classList.add('waiting')
  }, 600)
  try {
    await initialLanguage
    await act(a, pending)
    // Keep automatic casting inside the same input lock and use the latest revision.
    if (heldScroll === 'gold' && !finished && canCast('gold') && state.slots.some(isTreasure)) {
      await act('read', pending)
    }
    if (pickups && pickups.board.step === state.step) {
      const remaining = [...pickups.slots].filter(n => state.slots[n - 1] !== 'empty')
      if (pickups.takeRest && state.slots.some(id => id !== 'empty' && !state.shops[id])) {
        queueMicrotask(() => dispatch('collect_all'))
      } else if (remaining.length) {
        const next = remaining.length === 1 ? 'slot' + remaining[0] : 'loot:' + remaining.join('')
        queueMicrotask(() => dispatch(next))
      }
    }
  } catch (e) {
    if (!$('#intro').hidden) music('intro')
    if (e.message === 'stale' || e.message === '409') {
      if (e.message === 'stale') {
        await withLoader('area', locationAssets(state))
        await close()
        redraw()
      } else await play().catch(() => home())
      notify(tr('Сохранение обновлено'))
    } else if (e instanceof ConnectionError && !(e.message === '502' && e.action.startsWith('stars:'))) {
      if (['top', 'journal', 'friends'].includes(e.action)) {
        notify(tr('Нет связи. Проверь сеть и попробуй ещё раз.'), 3700)
        return
      }
      // A lost response does not tell us whether the server applied the move.
      // Discard queued taps and read the board before allowing another action.
      if (!$('#game').hidden && e.action !== 'state' && navigator.onLine) {
        try {
          await play()
          notify(tr('Сохранение обновлено'))
          return
        } catch {
          // Recovery itself failed. Leave the title screen interactive.
        }
      }
      reconnect = !$('#game').hidden || a === 'play' || a === 'sync'
      if (reconnect) home()
      notify(tr('Нет связи. Проверь сеть и попробуй ещё раз.'), 3700)
    } else {
      const message = {
        401: tr('Открой игру заново через бота'),
        403: tr('Проверь имя пользователя в Telegram и владельца сохранения'),
        400: tr('Ход недоступен'),
        502: tr('Не удалось открыть счёт'),
      }[e.message]
      if (!message) console.error('Game action failed', e)
      notify(message || tr('Не удалось загрузить игру. Попробуй ещё раз.'), 3700)
      if (!message) home()
    }
  } finally {
    pickups = null
    busy = false
    languages.disabled = false
    clearTimeout(pending)
    document.body.classList.remove('waiting')
    attachLateScene()
    queueMicrotask(syncBoardCues)
  }
}
// Keep short taps visible even in WebViews that delay :active while scrolling.
let press
function releasePress(event) {
  if (!press || (event.pointerId != null && event.pointerId !== press.id)) return
  const { button, start } = press
  press = null
  const delay = event.type === 'pointerup' ? Math.max(0, 85 - (performance.now() - start)) : 0
  setTimeout(() => {
    if (press?.button !== button) button.classList.remove('pressed')
  }, delay)
}
// Only the winning import may install listeners, create a session or unlock the menu.
export function start(sceneLoader) {
  loadScene = sceneLoader
  window.addEventListener('online', () => {
    if (reconnect && !busy) dispatch('sync')
    else restoreGraphics()
  })
  document.addEventListener('visibilitychange', restoreGraphics)
  document.addEventListener('visibilitychange', syncBoardCues)
  quality.initQuality()
  initAudio()
  localizePage()
  agreement.onchange = () => { proceed.disabled = !agreement.checked }
  checkout.querySelector('form').addEventListener('submit', event => {
    event.preventDefault()
    close(checkout, event.submitter?.value)
  })
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('cancel', event => {
      event.preventDefault()
      close(dialog)
    })
  }
  syncAudio()
  // Settings and checkout can sit above another window and close via Escape.
  const dialogObserver = new MutationObserver(() => {
    setDialogOpen(!!$('#modal:not([hidden]), dialog[open]'))
    syncBoardCues()
  })
  for (const panel of document.querySelectorAll('#modal, dialog')) {
    dialogObserver.observe(panel, { attributeFilter: ['hidden', 'open'] })
  }
  $('#client-version').textContent = 'v' + $('meta[name="application-version"]').content
  $('#targets').append(...targets)
  for (let i = 0; i < 28; i++) {
    const dot = el('i')
    dot.style.cssText =
      'left:' +
      Math.random() * 100 +
      '%;top:' +
      (51 + Math.random() * 38) +
      '%;width:4px;height:4px;animation-delay:-' +
      Math.random() * 3 +
      's'
    $('.sparkles').append(dot)
  }
  // Load only the preference on the title screen, without starting a trip or accepting an invite.
  initialLanguage = request('language', { timeout: 2300 })
    .then(data => applyLanguage(data.language ?? 'auto'))
    .catch(() => applyLanguage('auto'))
    .finally(() => { languages.disabled = busy })

  document.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    const button = event.target.closest('button:enabled')
    if (!button) return
    if (button.closest('#game')) hints.dismiss()
    press?.button.classList.remove('pressed')
    press = { button, id: event.pointerId, start: performance.now() }
    button.classList.add('pressed')
  })
  for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, releasePress)
  for (const link of document.querySelectorAll('.novusis, #checkout a')) link.addEventListener('click', event => {
    const app = tg()
    if (!app?.openLink || !app.isVersionAtLeast?.('6.1')) return
    event.preventDefault()
    app.openLink(event.currentTarget.href)
  })
  // Browsers may require a gesture before the title music can start.
  $('#intro').addEventListener('click', (event) => {
    if (!event.target.closest('button')) wake()
  })
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (b?.dataset.act) dispatch(b.dataset.act)
  })
  function bindTelegram() {
    const app = tg()
    bindTelegramAudio(app)
    app.onEvent?.('deactivated', syncBoardCues)
    app.onEvent?.('activated', syncBoardCues)
  }
  if (tg()) bindTelegram()
  else window.addEventListener('telegram-ready', bindTelegram, { once: true })
  if (document.readyState === 'complete') wake()
  else window.addEventListener('load', () => {
    if (!$('#intro').hidden) wake()
  }, { once: true })

  const splash = $('#splash')
  const layers = [...document.querySelectorAll('#intro img, #loading img')].map(async img => {
    // Use the elements already downloading from the HTML, including their retry.
    if (!img.complete || !img.naturalWidth) await new Promise(resolve => img.addEventListener('load', resolve, { once: true }))
    await img.decode?.()
  })
  layers.push(initialLanguage, document.fonts?.load('16px Trip'))
  sprite('hint-glove.webp').catch(() => {})
  Promise.all([delay(1200), within(Promise.allSettled(layers), graphicsBudget).catch(() => {})]).then(() => {
    document.body.classList.add('cover-ready')
    $('main').inert = false
    setTimeout(() => splash.remove(), quality.reducedMotion ? 0 : 450)
  })
}

// A cached pre-bootstrap page can still request this file via its original module tag.
if (document.querySelector('script[type="module"][src^="client.js"]')) {
  start(() => import('./scene.js?v=96'))
}
