import { language, tr } from './i18n.js?v=11'
const symbols = ['grape', 'seven', 'lemon', 'bar']
const captions = () => ({ grape: tr('Виноград'), seven: tr('Семёрка'), lemon: tr('Лимон'), bar: 'BAR' })
const art = (id) => '<svg aria-hidden="true"><use href="#' + id + '"/></svg>'
function node(tag, cls, text) {
  const n = document.createElement(tag)
  n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}
function price(amount, stars) {
  const p = node('span', stars ? 'price stars' : 'price', amount)
  p.insertAdjacentHTML('beforeend', art(stars ? 'star' : 'coin'))
  return p
}
function offerCard(shop, item, names) {
  const card = node('button', 'offer')
  card.dataset.act = (item.stars ? 'stars:' : 'buy:') + shop + ':' + item.id
  const goods = node('span', 'goods')
  for (const [id, count] of item.goods) {
    const single = item.goods.length === 1
    const itemArt = node('span', 'product')
    itemArt.innerHTML = art(id)
    if (!single) itemArt.append(node('b', 'quantity', '×' + count))
    goods.append(itemArt)
    if (single) {
      const desc = node('span', 'product-name', names[id])
      desc.append(node('span', 'amount', id.startsWith('item_') ? tr('Заряды × ') + count : '× ' + count))
      goods.append(desc)
    }
  }
  card.ariaLabel =
    item.goods.map(([id, n]) => names[id] + ' × ' + n).join(', ') +
    tr(', цена ') +
    item.price +
    (item.stars ? ' Stars' : tr(' монет'))
  card.append(goods, price(item.price, item.stars))
  return card
}
export function merchandise(id, state, names) {
  const rows = []
  const multiplier = state.starsPromo?.multiplier
  if (multiplier > 1 && state.shops[id].some(item => item.stars)) {
    const banner = node('aside', 'stars-promo')
    const copy = node('div', '', tr('При покупке за Stars'))
    copy.prepend(node('strong', '', tr('Награды ×') + multiplier))
    const timer = node('div', 'promo-time', tr('До конца акции'))
    timer.append(node('b', 'promo-clock'))
    banner.append(copy, timer)
    rows.push(banner)
  }
  for (const stars of [false, true]) {
    const offers = state.shops[id].filter((o) => o.stars === stars)
    if (!offers.length) continue
    rows.push(node('div', 'shelf', stars ? 'Telegram Stars' : tr('За монеты')))
    for (const item of offers) {
      const card = offerCard(id, item, names)
      if (stars && multiplier > 1) {
        card.append(node('span', 'promo-badge', `+${(multiplier - 1) * 100}%`))
        card.ariaLabel += tr(', акция ×') + multiplier
      }
      card.disabled = !stars && state.coins < item.price
      rows.push(card)
    }
  }
  return rows
}
export function wallet(coins) {
  const label = document.querySelector('#label')
  label.innerHTML = art('coin')
  label.append(node('span', 'balance', coins))
  label.ariaLabel = tr('Монеты: ') + coins
}

function reelFace(id) {
  const face = node('span', 'face')
  face.innerHTML = art(id)
  face.ariaLabel = captions()[id]
  return face
}
function faces(r) {
  return r ? [r.first, r.second, r.third] : symbols.slice(0, 3)
}
let selected
export function casino(state, sound) {
  const machine = node('div', 'cabinet')
  const marquee = node('div', 'marquee')
  marquee.innerHTML = art('star') + '<b>777</b>' + art('star')
  const reels = node('div', 'reels')
  for (const id of faces(state.reels)) {
    const drum = node('div', 'drum')
    drum.append(reelFace(id))
    reels.append(drum)
  }
  const status = node('div', 'readout')
  status.setAttribute('role', 'status')
  if (state.reels) {
    if (state.win) {
      status.append(tr('Выигрыш'), node('span', 'win-amount', '+' + state.win))
      status.insertAdjacentHTML('beforeend', art('coin'))
      machine.classList.add('winner')
    } else status.textContent = tr('Без выигрыша')
  } else status.textContent = tr('Выбери ставку')
  machine.append(marquee, reels, status)
  const bets = node('div', 'bets')
  const spin = node('button', 'primary spin')
  const choose = (value) => {
    selected = value
    for (const b of bets.children) b.setAttribute('aria-pressed', String(Number(b.value) === selected))
    spin.dataset.act = 'spin:' + selected
    spin.disabled = state.coins < selected
    spin.innerHTML = spin.disabled ? tr('Мало монет') : art('rotate') + tr('Крутить за ') + selected + art('coin')
  }
  for (const amount of state.bets) {
    const b = node('button', 'bet')
    b.value = amount
    b.ariaLabel = tr('Ставка ') + amount + tr(' монет')
    b.append(price(amount, false))
    b.disabled = state.coins < amount
    b.onclick = (e) => {
      e.stopPropagation()
      if (machine.classList.contains('rolling')) return
      choose(amount)
      sound('bet')
    }
    bets.append(b)
  }
  choose(state.bets.includes(selected) && selected <= state.coins ? selected : Math.min(...state.bets))
  return [machine, bets, spin]
}

// The server supplies the final faces. Intermediate symbols are decorative.
export function roll(sound, spinSound) {
  const cabinet = document.querySelector('.cabinet')
  cabinet.classList.remove('winner')
  cabinet.classList.add('rolling')
  cabinet.querySelector('.readout').textContent = tr('Вращение…')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const drums = [...cabinet.querySelectorAll('.drum')]
  const controls = [...document.querySelectorAll('#modal button:enabled')]
  controls.forEach((b) => (b.disabled = true))
  const strips = drums.map((drum, i) => {
    const strip = node('div', 'strip')
    strip.append(drum.firstElementChild)
    for (let j = 0; j < 4; j++) strip.append(reelFace(symbols[(i + j) % 4]))
    strip.append(strip.firstElementChild.cloneNode(true))
    drum.append(strip)
    return strip
  })
  const stopSound = spinSound()
  return async (result) => {
    const timers = []
    try {
      if (!result) {
        cabinet.querySelector('.readout').textContent = tr('Ставка не подтверждена')
        return
      }
      const final = faces(result)
      await Promise.all(
        strips.map(
          (strip, i) =>
            new Promise((resolve) => {
              timers.push(
                setTimeout(
                  () => {
                    const face = reelFace(final[i])
                    face.classList.add('landed')
                    drums[i].replaceChildren(face)
                    resolve()
                    sound('stop' + i)
                  },
                  reduced ? 80 : 540 + 310 * i,
                ),
              )
            }),
        ),
      )
    } finally {
      stopSound()
      timers.forEach(clearTimeout)
      cabinet.classList.remove('rolling')
      controls.forEach((b) => (b.disabled = false))
      strips.forEach((strip, i) => {
        if (strip.isConnected) drums[i].replaceChildren(strip.firstElementChild)
      })
    }
  }
}

export function payouts(state) {
  const panel = node('div', 'payouts')
  const table = node('table', 'prizes')
  table.ariaLabel = tr('Выплаты в монетах по ставкам')
  const header = table.createTHead().insertRow()
  header.append(node('th', '', tr('Ставка')))
  for (const amount of state.bets) {
    const cell = node('th', amount === selected ? 'chosen' : '')
    cell.append(price(amount, false))
    header.append(cell)
  }
  const body = table.createTBody()
  // Older preview servers omit the payout schedule.
  const rates = state.payouts ?? { seven: 10, bar: 3, grape: 2, lemon: 1.5 }
  for (const [id, rate] of Object.entries(rates)) {
    const row = body.insertRow()
    const label = node('th', '')
    label.scope = 'row'
    label.ariaLabel = captions()[id] + tr(' × 3, множитель ') + rate
    label.innerHTML = '<span>' + art(id).repeat(3) + '<b>×' + rate.toLocaleString(language) + '</b></span>'
    row.append(label)
    for (const amount of state.bets)
      row.append(node('td', amount === selected ? 'chosen' : '', Math.ceil(amount * rate)))
  }
  const example = node('div', 'wild')
  example.innerHTML = art('seven').repeat(2) + art('lemon') + '<span>=</span>' + art('lemon').repeat(3)
  example.ariaLabel = tr('Две семёрки и лимон дают выплату за три лимона')
  panel.append(
    table,
    node('p', '', tr('Семёрка заменяет любой символ.')),
    example,
    node('small', '', tr('Ставка списывается отдельно')),
  )
  return panel
}
