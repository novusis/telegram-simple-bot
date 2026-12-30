import { reducedMotion } from './quality.js?v=2'
import { language, tr } from './i18n.js?v=22'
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
  const reduced = reducedMotion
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

// Sectors start at 12 o'clock, clockwise.
const sectorAngle = 72
function prizeLabel([id, count], names) {
  return names[id] + ' ×' + count
}

function ticketOffer(id, cost, compact) {
  const buy = node('button', compact ? 'wheel-buy' : 'primary wheel-action')
  buy.dataset.act = 'stars:ticket:' + id
  buy.innerHTML = art('ticket')
  if (!compact) buy.append(tr('Купить билет'))
  buy.append(price(cost, true))
  buy.ariaLabel = buy.title = tr('Купить билет') + tr(', цена ') + cost + ' Telegram Stars'
  buy.setAttribute('aria-describedby', 'wheel-status')
  return buy
}

export function merchantWheel({ merchant, demo, tickets }, names) {
  const { sectors, winner, price: cost, id, pending, broken } = merchant
  const wheel = node('div', broken ? 'prize-wheel broken' : 'prize-wheel')
  const rotor = node('div', broken ? 'wheel-rotor' : 'wheel-rotor idle')
  const angle = -sectorAngle * (winner ?? merchant.start ?? 0)
  rotor.style.setProperty('--start', angle + 'deg')
  rotor.setAttribute('role', 'list')
  sectors.forEach(([item, count], index) => {
    const sector = node('div', 'wheel-sector')
    sector.style.setProperty('--angle', index * sectorAngle + 'deg')
    sector.setAttribute('role', 'listitem')
    sector.ariaLabel = prizeLabel(sectors[index], names)
    const prize = node('div', 'wheel-prize')
    if (item === 'armageddon') prize.append(node('i', 'parchment armageddon'))
    else prize.innerHTML = art(item.startsWith('item_') ? item : 'wheel-' + item)
    prize.append(node('b', '', '×' + count))
    sector.append(prize)
    if (broken && winner === index) sector.classList.add('won')
    rotor.append(sector)
  })
  wheel.append(rotor)
  wheel.insertAdjacentHTML('beforeend', art('wheel-pointer'))
  wheel.append(node('span', 'wheel-glint'))

  const balance = node('div', 'wheel-tickets')
  balance.hidden = !tickets
  balance.setAttribute('role', 'status')
  balance.setAttribute('aria-label', tr('Билеты'))
  balance.innerHTML = art('ticket')
  balance.append(node('b', '', tickets))

  const status = node('div', 'wheel-status')
  status.setAttribute('role', 'status')
  status.id = 'wheel-status'
  let action = node('button', 'primary wheel-action')
  action.setAttribute('aria-describedby', 'wheel-status')
  if (broken || (!pending && !tickets && !cost)) {
    status.textContent = broken ? tr('Колесо сломано') : tr('Билеты можно найти в пути или получить с босса.')
    action.dataset.act = 'close'
    action.textContent = tr('Вернуться')
  } else if (pending) {
    status.textContent = tr('Ждём подтверждения оплаты')
    action.dataset.act = 'merchant-check'
    action.textContent = tr('Проверить оплату')
  } else if (tickets > 0) {
    action.dataset.act = 'spin:merchant:' + id
    action.innerHTML = art('rotate') + tr('Крутить за ') + '1' + art('ticket')
    action.ariaLabel = tr('Крутить за 1 билет')
    if (cost) {
      const row = node('div', cost >= 1000000 ? 'wheel-actions stacked' : 'wheel-actions')
      row.append(action, ticketOffer(id, cost, true))
      action = row
    }
  } else action = ticketOffer(id, cost, false)
  if (cost && !broken && !pending && (!tickets || winner == null))
    status.textContent = demo ? tr('В демо звёзды не спишутся.') : tr('Следующий билет в этом походе в 10 раз дороже.')
  if (winner != null && !pending)
    status.prepend(node('strong', '', tr('Выигрыш') + ' · ' + prizeLabel(sectors[winner], names)))
  return [wheel, action, status, balance]
}

export async function turnWheel(winner, sound) {
  const rotor = document.querySelector('.wheel-rotor')
  if (rotor.parentElement.classList.contains('broken')) return
  if (reducedMotion) {
    rotor.classList.remove('idle')
    rotor.style.transform = 'rotate(' + (-sectorAngle * winner) + 'deg)'
    return
  }
  // Pick up exactly where the idle animation is, including between two pins.
  const matrix = new DOMMatrixReadOnly(getComputedStyle(rotor).transform)
  const origin = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
  rotor.classList.remove('idle')
  rotor.style.transform = 'rotate(' + origin + 'deg)'
  const pointer = rotor.nextElementSibling
  const target = 5 * 360 - sectorAngle * winner
  // A divider pin pushes the pointer past the boundary before slipping free.
  const release = sectorAngle / 2 + 6
  const travel = target - (sectorAngle - release)
  const duration = 3.6 + Math.random() * .55
  const start = performance.now()
  let clicks = Math.floor((origin + sectorAngle - release) / sectorAngle)
  document.querySelector('.wheel-status').textContent = tr('Вращение…')
  sound('spin')
  await new Promise(resolve => {
    function frame(now) {
      const t = Math.max(0, (now - start) / 1000)
      const settle = Math.max(0, t - duration)
      const progress = Math.min(1, t / duration)
      const distance = origin + (travel - origin) * (progress * (2 - progress))
      // Slow at each pin, then recover speed as the spring unloads.
      const phase = (distance - release) * 2 * Math.PI / sectorAngle
      let angle = distance - 3.4 * progress * Math.sin(phase)
      if (t >= duration) {
        // Damped return to the winning sector, starting at rest at the last pin.
        const spring = Math.exp(-6 * settle) * (Math.cos(12 * settle) + .5 * Math.sin(12 * settle))
        angle = target - (target - travel) * spring
      }
      const passed = Math.floor((angle + sectorAngle - release) / sectorAngle)
      const nextPin = passed * sectorAngle + release
      const push = Math.max(0, 1 - (nextPin - angle) / 12)
      let tilt = -28 * push
      if (passed > clicks) {
        clicks = passed
        if (!document.hidden) sound('wheel-click')
      }
      const lastPin = nextPin - sectorAngle
      if (lastPin > origin) {
        const age = Math.max(0, t - duration * (1 - Math.sqrt((travel - lastPin) / (travel - origin))))
        const rebound = -28 * Math.exp(-19 * age) * Math.cos(49 * age)
        tilt = push > 0 ? Math.min(tilt, rebound) : rebound
      }
      const done = settle >= 1
      rotor.style.transform = 'rotate(' + (done ? target : angle) + 'deg)'
      pointer.style.transform = 'rotate(' + (done ? 0 : tilt) + 'deg)'
      if (done || !rotor.isConnected) resolve()
      else requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}

// Only play the fault once, after the prize has reached the player. Reopening a
// broken wheel shows the same stopped rotor and loose pointer without the burst.
export async function breakWheel() {
  const wheel = document.querySelector('.prize-wheel')
  if (!wheel || wheel.classList.contains('broken')) return
  wheel.classList.add('broken')
  const spin = document.querySelector('.wheel-action')
  spin.disabled = true
  spin.ariaLabel = spin.textContent = tr('Колесо сломано')
  if (reducedMotion) return

  const size = wheel.offsetWidth
  const burst = node('div', 'wheel-burst')
  wheel.prepend(burst)
  const effects = []
  for (const side of [-1, 1]) {
    // Both sources sit just inside the rim. Embers arc down as smoke rises.
    for (let i = 0; i < 16; i++) {
      const smoke = i < 5
      const particle = node('i', smoke ? 'wheel-smoke' : 'wheel-spark')
      particle.style.left = (50 + side * 35) + '%'
      burst.append(particle)
      const x = side * (.06 + Math.random() * .11) * size
      const y = -(.09 + Math.random() * .13) * size
      const frames = smoke ? [
        { transform: 'scale(.3)', opacity: 0 },
        { transform: `translate(${x * .55}px, ${y * .6}px) scale(.94)`, opacity: .95, offset: .42 },
        { transform: `translate(${x}px, ${y * 1.45}px) scale(1.6)`, opacity: 0 },
      ] : [0, .25, .5, .75, 1].map(t => ({
        transform: `translate(${x * t}px, ${4 * y * t * (1 - t) + size * .12 * t * t}px)`,
        opacity: Math.min(1, 2 * (1 - t)),
      }))
      effects.push(particle.animate(frames, {
        delay: smoke ? 90 + i * 95 : Math.random() * 260,
        duration: smoke ? 950 : 380 + Math.random() * 250,
        fill: 'both',
      }).finished)
    }
  }
  await Promise.all(effects)
  burst.remove()
}
