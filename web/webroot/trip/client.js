// Import audio only here. Different URL versions create independent music players.
import { sound, spinSound, bindTelegramAudio, wake, footsteps, music, defeat, musicEnabled, toggleMusic } from './audio.js?v=9'
import { casino, merchandise, payouts, roll, wallet } from './shops.js?v=9'

const $ = (selector) => document.querySelector(selector)
const names = {
  coin: 'Монета',
  live: 'Сердце',
  armor: 'Щит',
  energy: 'Энергия',
  enemy: 'Скелет',
  enemy_devil: 'Демон',
  enemy_ghost_boss: 'Призрак',
  enemy_crocodile: 'Крокодил',
  shop: 'Лавка',
  items_shop: 'Оружейная',
  slot_machine: 'Казино',
  item_woodcutters_ax: 'Топор',
  item_shot_sword: 'Короткий меч',
  item_bow: 'Лук',
  item_smarty_hat: 'Шляпа',
  empty: 'Пусто',
}
const lands = [
  ['Родная деревня', 'На старой карте проступил путь к сокровищам.'],
  ['Забытый город', 'Под плющом на арке высечен знак горного озера.'],
  ['Горный оазис', 'В водопаде блеснул осколок золотой пирамиды.'],
  ['Земли песков', 'За пирамидой лестница уходит прямо в облака.'],
  ['Туманные острова', 'Последний подвесной мост ведёт в топь.'],
  ['Древние болота', 'Синие огни указывают вход в подземелье.'],
  ['Лабиринт Мармука', 'Доверься сквозняку. Он приведёт к выходу.'],
  ['Ветры силы', 'Крылья мельниц крутятся в сторону заката.'],
  ['Лиловые холмы', 'За полями лаванды слышен шёпот деревьев.'],
  ['Священные рощи', 'Между корней спрятан ключ от сокровищницы.'],
  ['Золотые сокровища', 'Среди золота лежит карта затонувшего дворца.'],
  ['Мглистые топи', 'Деревянный настил обрывается у самой воды.'],
  ['Подводные дворцы', 'Жемчужная тропа ведёт обратно к свету.'],
  ['Серебряные луга', 'Белые цветы растут вдоль следов великана.'],
  ['Затерянная долина', 'В пасти каменного зверя пылает огонь.'],
  ['Огненный город', 'За лавой виднеется последняя вершина.'],
  ['На вершине', 'Ты нашёл храм над облаками. Как далеко ты зайдёшь?'],
]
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
  prefix: 'prefix',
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
const targets = Array.from({ length: 4 }, (_, i) => {
  const b = button('', 'slot' + (i + 1))
  $('#targets').append(b)
  return b
})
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
let state,
  stage,
  busy = false,
  timer,
  windowId = '',
  finished,
  finishChapter
const tg = () => window.Telegram?.WebApp
const raw = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function notify(text, ms = 1900) {
  clearTimeout(timer)
  $('#toast').hidden = false
  $('#toast').textContent = text
  timer = setTimeout(() => ($('#toast').hidden = true), ms)
}
function close() {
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
function modal(id, label, title, ...content) {
  $('#toast').hidden = true
  windowId = id
  if ($('#chapter')) $('#chapter').inert = true
  $('article').dataset.view = id
  $('#label').removeAttribute('aria-label')
  $('#label').textContent = label
  $('#modal h2').textContent = title
  $('#content').replaceChildren(...content)
  $('#modal').hidden = false
  $('article').scrollTop = 0
}
async function request(action) {
  const res = await fetch('play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': tg()?.initData || raw || '' },
    body: JSON.stringify({ action, revision: state?.revision }),
    signal: AbortSignal.timeout?.(12000),
  })
  if (!res.ok) throw new Error(String(res.status))
  return res.json()
}
function panorama(node, zone) {
  node.style.backgroundImage = 'url(' + (zone < 9 ? 'lands' : 'lands2') + '.jpg)'
  node.style.backgroundPosition = [1, 50, 99][zone % 3] + '% ' + [1, 50, 99][Math.floor((zone % 9) / 3)] + '%'
}
function map() {
  const cards = lands.map(([title], index) => {
    const from = index * state.interval || 1
    const playable = state.demo || from <= state.best
    const card = playable ? button(title, 'preview:' + index, 'line preview') : line(title, 'Шаг ' + from)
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
    'Открыто ' + Math.min(lands.length, 1 + Math.floor(state.best / state.interval)) + ' из ' + lands.length,
    'Карта мира',
    el(
      'p',
      state.demo
        ? 'Нажми на главу для просмотра заставки. В демо доступны все 17.'
        : 'Нажми на открытую главу, чтобы повторить заставку.',
    ),
    ...cards,
    button('Дальше', 'resume'),
  )
  const article = $('article')
  article.scrollTop = Math.max(0, $('.here').offsetTop - article.clientHeight / 2)
}
function reward(id, i) {
  const from = targets[i].getBoundingClientRect()
  const target = ['live', 'armor', 'coin'].indexOf(id)
  const to = (
    target < 0 ? $('[data-act=bag]') : document.querySelectorAll('.stat')[target]
  ).getBoundingClientRect()
  const x = from.left + from.width / 2,
    y = from.top + from.height * 0.4
  const dx = to.x + to.width / 2 - x,
    dy = to.y + to.height / 2 - y
  const chip = el('div', '', 'reward')
  chip.innerHTML = target < 0 ? icon('bag') : icon(id)
  chip.style.left = x + 'px'
  chip.style.top = y + 'px'
  document.body.append(chip)
  const motion = chip.animate(
    [
      { transform: 'scale(.3)' },
      { transform: 'translate(0,-35px) scale(1.55)', offset: 0.3 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.75)' },
    ],
    { duration: 490, easing: 'ease-in' },
  )
  motion.onfinish = () => {
    chip.remove()
    toPulse(target)
  }
}
function toPulse(target) {
  const dest = target < 0 ? $('[data-act=bag]') : document.querySelectorAll('.stat')[target]
  dest.animate([{ scale: 1 }, { scale: 1.17 }, { scale: 1 }], 200)
}
function redraw(prev) {
  $('#game').hidden = false
  $('#intro').hidden = true
  const s = state
  const enemy = s.slots.find((id) => s.enemies[id])
  music(enemy ? 'battle' : 'travel')
  const loot = s.slots.some((id) => id !== 'empty' && !s.shops[id])
  const weapon = s.bag.find((item) => item.active)
  panorama($('#land'), s.zone)
  $('#step').textContent = 'Путь • ' + s.step
  $('#zone').textContent = lands[s.zone][0]
  $('.track i').style.width = (s.zone === 16 ? 100 : (100 * (s.step % s.interval)) / s.interval) + '%'
  $('#resources').innerHTML = [
    ['live', s.lives],
    ['armor', s.armor],
    ['coin', s.coins],
  ]
    .map(([k, v]) => '<div class="stat" aria-label="' + names[k] + '">' + icon(k) + v + '</div>')
    .join('')
  targets.forEach((b, i) => {
    const id = s.slots[i],
      danger = s.enemies[id]
    b.className = danger ? 'danger' : id === 'empty' ? 'empty' : ''
    b.disabled = id === 'empty'
    b.replaceChildren()
    if (id !== 'empty') b.append(el('span', names[id] + (danger ? '  −' + danger.damage : '')))
    else b.setAttribute('aria-label', 'Пусто')
    if (id !== 'empty') b.removeAttribute('aria-label')
  })
  $('#main').dataset.act = enemy ? 'fight_weapon' : loot ? 'collect_all' : 'walk'
  $('#main').classList.toggle('fight', !!enemy)
  $('#main').textContent = enemy ? 'Атаковать' : loot ? 'Взять всё' : 'Идти дальше'
  $('#main').insertAdjacentHTML('afterbegin', icon(enemy ? 'item_shot_sword' : loot ? 'chest' : 'forward'))
  $('#alt').hidden = !enemy
  $('#tip').classList.toggle('armed', Boolean(weapon))
  $('#tip').textContent = enemy
    ? weapon
      ? names[weapon.id] + ' × ' + weapon.count + '  •  Шанс ' + Math.round(weapon.chance * 100) + '%'
      : 'Кулаки  •  Уход стоит одно сердце'
    : s.step < 4
      ? 'Нажми на добычу или забери всё'
      : loot
        ? 'Путь свободен. Собери добычу'
        : 'Зайди в лавку или иди дальше'
  stage?.sync(s, prev)
  $('#game').classList.toggle('flat', !stage)
}
function gearCard(item, canEquip) {
  const fists = item.id === 'fists'
  const title = fists ? 'Кулаки' : names[item.id]
  const card = el(canEquip ? 'button' : 'div', '', 'gear')
  card.classList.toggle('equipped', item.active)
  if (canEquip) {
    card.dataset.act = 'equip:' + item.id
    card.setAttribute('aria-pressed', String(item.active))
  }
  const image = el('span', '', 'product')
  image.innerHTML = icon(item.id)
  const info = el('span', title, 'gear-name')
  if (!fists) info.append(el('span', 'Заряды × ' + item.count, 'amount'))
  card.append(image, info)
  if (!fists) {
    const chance = Math.round(item.chance * 100)
    const odds = el('span', 'Шанс атаки', 'odds')
    const bar = el('span', '', 'odds-bar')
    bar.style.setProperty('--chance', chance + '%')
    odds.append(el('strong', chance + '%'), bar)
    card.append(odds)
  } else card.append(el('span', 'Без оружия', 'amount'))
  if (item.active) {
    const badge = el('span', '', 'gear-check')
    badge.innerHTML = icon('equipped')
    badge.ariaLabel = 'Выбрано'
    image.append(badge)
  }
  return card
}
function inventory() {
  const canEquip = state.bag.length > 0 && state.slots.some((id) => state.enemies[id])
  const list = el('div', '', 'loadout')
  const fists = { id: 'fists', active: !state.bag.some((item) => item.active) }
  for (const item of [...state.bag, fists]) list.append(gearCard(item, canEquip))
  const stats = el('div', '', 'bag-stats')
  for (const [id, name, value] of [
    ['bolt', 'Энергия', state.energy],
    ['trophy', 'Победы', state.kills],
  ]) {
    const stat = el('div', name)
    stat.insertAdjacentHTML('afterbegin', icon(id))
    stat.append(el('strong', value))
    stats.append(stat)
  }
  const note = state.bag.length
    ? 'Шанс атаки — вероятность победить без урона. Один удар оружием тратит один заряд.'
    : 'Оружия пока нет. Ищи его в добыче или в оружейной.'
  modal(
    'bag',
    '',
    'Рюкзак',
    el('div', canEquip ? 'Выбери оружие' : 'Снаряжение', 'shelf'),
    list,
    el('p', note, 'bag-note'),
    el('div', 'Статистика похода', 'shelf'),
    stats,
    button('Вернуться', 'close', 'primary'),
  )
}
function shop(id) {
  if (!state.shops[id]) return close()
  const slots = id === 'slot_machine'
  const rows = slots ? [...casino(state, sound), button('Таблица выплат', 'payouts')] : [el('div', '', 'awning')]
  rows.push(...merchandise(id, state, names), button('Дальше', 'resume'))
  modal(id, '', slots ? 'Казино' : names[id], ...rows)
  wallet(state.coins)
}
function soundControl() {
  const b = button('Эффекты', 'sound')
  b.insertAdjacentHTML('afterbegin', icon('speaker'))
  return b
}
function syncAudio() {
  const on = !document.body.classList.contains('muted')
  for (const b of document.querySelectorAll('[data-act=music]')) {
    b.setAttribute('aria-pressed', String(musicEnabled))
    b.title = musicEnabled ? 'Выключить музыку' : 'Включить музыку'
    if (!b.querySelector('svg')) b.textContent = musicEnabled ? 'Музыка вкл.' : 'Музыка выкл.'
  }
  for (const b of document.querySelectorAll('[data-act=sound]')) {
    b.setAttribute('aria-pressed', String(on))
    b.title = on ? 'Выключить эффекты' : 'Включить эффекты'
    b.querySelector('use').setAttribute('href', on ? '#speaker' : '#silent')
  }
}
syncAudio()
function menu() {
  modal(
    'menu',
    state.demo ? 'Локальное демо' : 'Treasure Trip',
    state.name,
    button('Продолжить', 'resume', 'primary'),
    group(button('Рекорды', 'top'), button('Правила', 'help')),
    group(soundControl(), button('Музыка', 'music')),
    group(button('Карта', 'map'), button('Журнал', 'journal')),
    group(button('Обращение', 'prefix'), button('Друзья', 'friends')),
    button('Начать заново', 'confirm'),
    button('На главный экран', 'home'),
  )
  syncAudio()
}
function results() {
  music('end')
  const camp = el('div', '', 'camp')
  panorama(camp, 17)
  camp.append(el('strong', lands[finished.zone][0]))
  modal(
    'end',
    'Путешествие окончено',
    'Путь • ' + finished.step,
    camp,
    line('Побед', finished.kills),
    line('Монеты', finished.coins),
    line('Личный рекорд', state.best),
    button('Ещё раз', 'play', 'primary'),
    button('Рекорды', 'top'),
  )
}
function flash(color) {
  $('#fx').animate(
    [
      { background: color, opacity: 0.55 },
      { background: color, opacity: 0 },
    ],
    350,
  )
}
async function play(opening = false) {
  finishChapter?.()
  finished = null
  close()
  const stageReady = stage
    ? null
    : import('./scene.js?v=14')
        .then((m) => {
          stage = m.createStage($('#world'), targets)
        })
        .catch(() => notify('Режим без 3D'))
  ;[state] = await Promise.all([request('state'), stageReady])
  redraw()
  if (opening) return reveal(true, state.zone, showBonus)
  showBonus()
}
function showBonus() {
  if (state.bonus)
    modal('bonus', 'Друзья', 'Подарок', button('Забрать ' + state.bonus + ' монет', 'bonus', 'primary'))
}
async function reveal(chapter, zone = state.zone, onContinue) {
  const { step } = state
  const [name, story] = lands[zone]
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const stepDuration = reduced ? 240 : 820
  document.body.classList.remove('waiting')
  $('#toast').hidden = true
  const screen = el('div', '', 'passage')
  screen.id = 'chapter'

  const panel = el('div', '', 'caption')
  if (chapter) {
    music('travel')
    screen.classList.add('opening')
    const medallion = el('div', '', 'compass')
    medallion.append(el('i'))
    panel.append(medallion, el('small', 'Глава ' + (zone + 1)), el('h2', name), el('p', story))
    screen.append(button('Далее', 'continue', 'primary'))
  } else {
    panel.append(el('strong', 'Шаг ' + step))
  }
  screen.append(panel)
  $('main').append(screen)
  $('#game').inert = true
  $('#game').classList.add('travelling')
  let stop
  function settle() {
    screen.remove()
    $('#game').inert = false
    $('#game').classList.remove('travelling')
    stop?.()
    stage?.settle()
    if (chapter) music(state.slots.some((id) => state.enemies[id]) ? 'battle' : 'travel')
  }
  try {
    if (!reduced) stage?.travel(chapter, step)
    stop = footsteps(chapter, reduced)
    if (chapter) {
      // Waiting for “Далее” must leave the menu free to handle actions.
      if (!$('#options').open) screen.querySelector('button').focus({ preventScroll: true })
      finishChapter = (proceed) => {
        finishChapter = null
        settle()
        if (proceed) onContinue?.()
      }
      return
    }
    screen.style.setProperty('--duration', stepDuration + 'ms')
    await delay(stepDuration)
  } finally {
    if (!finishChapter) settle()
  }
}
async function act(a) {
  if (a === 'play') music('travel')
  else wake()
  if (!/^(play$|buy:|spin:|slot[1-4]$|fight_weapon$|walk$|collect_all$|run$)/.test(a)) sound(a)
  if (a.startsWith('preview:')) {
    const zone = Number(a.slice(8))
    const scroll = $('article').scrollTop
    close()
    finishChapter?.()
    panorama($('#land'), zone)
    stage?.setTheme(zone)
    return reveal(true, zone, () => {
      panorama($('#land'), state.zone)
      stage?.setTheme(state.zone)
      map()
      $('article').scrollTop = scroll
    })
  }
  switch (a) {
    case 'play':
      return play(true)
    case 'continue':
      return finishChapter?.(true)
    case 'resume':
    case 'close':
      return close()
    case 'home':
      return home()
    case 'menu':
      return menu()
    case 'bag':
      return inventory()
    case 'help':
      return modal(
        'help',
        'Памятка',
        'Как играть',
        el(
          'p',
          'Собирай добычу на четырёх площадках. Раз в ' + state.interval + ' шагов открывается новая земля.',
        ),
        el(
          'p',
          'Нажми на врага, чтобы выбрать цель. Щит поглощает часть урона. Оружие даёт шанс победить без потерь. Сменить его можно в рюкзаке во время боя.',
        ),
        el(
          'p',
          'Уход стоит одно сердце. При нуле ещё можно выжить. Ниже нуля поход заканчивается. Рекорд — самый дальний шаг.',
        ),
        button('Назад', 'menu'),
      )
    case 'map':
      return map()
    case 'friends': {
      const { friends, invite } = await request('friends')
      const share = button('Пригласить друга', 'share', 'primary')
      share.onclick = () => tg()?.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(invite))
      return modal(
        'friends',
        'В поход вместе',
        'Друзья',
        el('p', 'В начале похода активные друзья приносят монеты.'),
        ...(invite ? [share] : [el('p', 'Приглашения доступны в Telegram')]),
        ...friends.map((name, i) => line(name, i + 1)),
        button('Назад', 'menu'),
      )
    }
    case 'share':
      return
    case 'journal': {
      const { logs, step } = await request('journal')
      return modal(
        'journal',
        'Шаг ' + step,
        'Журнал',
        ...(logs.length
          ? logs.map(([id, count, why]) =>
              line((names[id] || id) + (why ? ' · ' + why : ''), (count > 0 ? '+' : '') + count),
            )
          : [el('p', 'На этом поле ещё нет событий')]),
        button('Назад', 'menu'),
      )
    }
    case 'prefix':
      return modal(
        'prefix',
        'Имя',
        'Обращение',
        group(...state.prefixes.map((p) => button(p || 'Без', 'prefix:' + p))),
      )
    case 'payouts':
      modal('slot_machine', '', 'Выплаты', payouts(state), button('К автомату', 'returnCasino', 'primary'))
      return wallet(state.coins)
    case 'returnCasino':
      return shop('slot_machine')
    case 'confirm':
      return modal(
        'confirm',
        'Новый поход',
        'Начать заново?',
        el('p', 'Вещи и монеты текущего похода будут потеряны. Рекорд сохранится.'),
        button('Заново', 'restart', 'primary'),
        button('Отмена', 'close'),
      )
    case 'end':
      return results()
    case 'top': {
      const data = await request('top')
      modal(
        'top',
        data.demo ? 'Демо • на устройстве' : 'Топ путешественников',
        'Рекорды',
        line('Мой путь', data.best),
        ...data.top.map(([n, v], i) => line(i + 1 + '. ' + n, v)),
        button('Назад', finished ? 'end' : 'close'),
      )
      return
    }
  }
  if (a.startsWith('equip:') && $('#content .equipped')?.dataset.act === a) return
  const prev = state
  const i = a.startsWith('slot')
    ? Number(a.slice(-1)) - 1
    : a === 'fight_weapon'
      ? state.slots.findIndex((id) => state.enemies[id])
      : -1
  const id = state.slots[i]
  if (state.shops[id]) return shop(id)
  const fight = !!state.enemies[id]
  if (i >= 0 && !fight && state.slots.some((k) => state.enemies[k]))
    return notify('Сначала победи врагов или уйди')
  const walk = ['walk', 'run', 'collect_all'].includes(a)
  const moving = i >= 0 || walk
  if (moving) {
    if (!fight)
      state.slots.forEach((kind, index) => {
        if ((index === i || a === 'collect_all') && kind !== 'empty' && !state.shops[kind])
          reward(kind, index)
      })
    else {
      const strike = el('div', '', 'strike')
      targets[i].append(strike)
      setTimeout(() => strike.remove(), 300)
    }
    if (!walk) stage?.animate(i, fight)
    const collectingCoins = id === 'coin' || (a === 'collect_all' && state.slots.includes('coin'))
    if (!collectingCoins) sound(fight ? 'fight' : a === 'collect_all' || i >= 0 ? 'loot' : 'walk')
  }
  const settle = a.startsWith('spin:') ? roll(sound, spinSound) : null
  let next
  try {
    ;[next] = await Promise.all([request(a), delay(moving ? 235 : 0)])
  } finally {
    if (settle) await settle(next?.reels)
  }
  state = next
  if (next.invoice) {
    const app = tg()
    if (!app?.openInvoice || !app.isVersionAtLeast('6.1')) return notify('Обновите Telegram')
    app.openInvoice(next.invoice, async (status) => {
      if (status === 'paid') {
        await delay(750)
        dispatch('play')
      }
    })
    return
  }
  if (fight && (next.end ?? next).kills > prev.kills) defeat(id)
  if (next.end) {
    finished = next.end
    flash('#ff152b')
    sound('end')
    return results()
  }
  if (fight) {
    const hurt = next.lives < prev.lives || next.armor < prev.armor
    sound(hurt ? 'damage' : 'victory')
  }
  if (a.startsWith('spin:')) {
    const jackpot = ['first', 'second', 'third'].every(key => next.reels[key] === 'seven')
    sound(!next.win ? 'noWin' : jackpot ? 'jackpot' : 'payout')
  } else if (a.startsWith('buy:') && next.coins < prev.coins) {
    sound('spend')
  } else if (a !== 'restart' && next.coins > prev.coins) {
    sound('collect')
  }
  if (a === 'restart') finishChapter?.()
  if (a !== 'restart' && next.lives < prev.lives) {
    flash('#df1635')
    if (tg()?.isVersionAtLeast?.('6.1')) tg().HapticFeedback?.impactOccurred('medium')
  }
  redraw(prev)
  const chapter = next.zone !== prev.zone || a === 'restart'
  if (chapter) {
    close()
    return reveal(true, next.zone, a === 'restart' ? showBonus : undefined)
  }
  if (next.step !== prev.step) await reveal(false)
  if (a.startsWith('buy:') || a.startsWith('spin:')) {
    const scroll = $('article').scrollTop
    shop(windowId)
    if (a.startsWith('buy:')) {
      $('article').scrollTop = scroll
      const item = next.shops[windowId].find((o) => o.id === a.split(':')[2])
      if (item) notify(item.goods.map(([k, n]) => names[k] + ' +' + n).join(' • '), 2300)
    }
    return
  }
  if (a.startsWith('equip:')) {
    const scroll = $('article').scrollTop
    inventory()
    $('article').scrollTop = scroll
    $('#content .equipped')?.focus({ preventScroll: true })
    return
  }
  close()
  notifyChanges(prev, next)
}
function notifyChanges(prev, next) {
  const changes = []
  for (const [k, n] of [
    ['lives', 'Жизнь'],
    ['armor', 'Броня'],
    ['coins', 'Монеты'],
    ['kills', 'Победы'],
  ]) {
    const delta = next[k] - prev[k]
    if (delta) changes.push(n + ' ' + (delta > 0 ? '+' : '') + delta)
  }
  for (const item of next.bag) {
    const before = prev.bag.find((old) => old.id === item.id)?.count || 0
    if (item.count > before) changes.push(names[item.id] + ' +' + (item.count - before))
  }
  if (changes.length) notify(changes.join('  •  '), 2500)
}
async function dispatch(a) {
  if (a === 'sound' || a === 'music') {
    if (a === 'music') toggleMusic()
    else sound('sound')
    return syncAudio()
  }
  if (a === 'dismiss') return $('#options').close()
  if (a === 'options') {
    if (busy || windowId || !$('#intro').hidden) return $('#options').showModal()
    a = 'menu'
  }
  if (busy) return
  busy = true
  const pending = setTimeout(() => {
    if (!$('#chapter') && !$('.rolling')) document.body.classList.add('waiting')
  }, 600)
  try {
    await act(a)
  } catch (e) {
    if (!$('#intro').hidden) music('intro')
    if (e.message === '409') {
      await play().catch(() => home())
      notify('Сохранение обновлено')
    } else {
      const message = {
        401: 'Открой игру заново через бота',
        403: 'Проверь имя пользователя в Telegram и владельца сохранения',
        400: 'Ход недоступен',
        502: 'Не удалось открыть счёт',
      }[e.message]
      notify(message || 'Нет связи. Открой игру заново для синхронизации', 3700)
      if (!message) home()
    }
  } finally {
    busy = false
    clearTimeout(pending)
    document.body.classList.remove('waiting')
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
document.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0) return
  const button = event.target.closest('button:enabled')
  if (!button) return
  press?.button.classList.remove('pressed')
  press = { button, id: event.pointerId, start: performance.now() }
  button.classList.add('pressed')
})
for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, releasePress)
// Browsers may require a gesture before the title music can start.
$('#intro').addEventListener('click', (event) => {
  if (!event.target.closest('button')) wake()
})
document.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b) dispatch(b.dataset.act)
})
window.addEventListener('load', () => {
  bindTelegramAudio(tg())
  if (!$('#intro').hidden) wake()
  tg()?.ready()
  tg()?.expand()
})
