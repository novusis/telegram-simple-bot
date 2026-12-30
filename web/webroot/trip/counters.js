import { tr } from './i18n.js?v=22'
import * as quality from './quality.js?v=2'

function update(id, count, before, title) {
  const button = document.getElementById(id)
  button.hidden = count == null
  if (button.hidden) return
  const value = button.querySelector('b')
  if (value.textContent !== String(count)) value.textContent = count
  button.title = title + ' · ' + count
  button.setAttribute('aria-label', button.title)
  if (count && count !== before && !quality.reducedMotion) {
    button.animate([{ scale: 1.24, filter: 'brightness(1.8)' }, { scale: 1, filter: 'brightness(1)' }], 540)
  }
}

export function updateCounters(board, prev) {
  // A zero balance still opens the instructions for finding a first ticket.
  update('ticket-count', board.tickets, prev?.tickets, tr('Билеты'))
  update('gold-turns', board.doubleGold || null, prev?.doubleGold, tr('Богатство') + ' · ' + tr('Осталось ходов'))
}

export function counterHint(id, board) {
  const tickets = id === 'ticket-info'
  const illustration = document.createElement('div')
  illustration.className = 'counter-art'
  illustration.setAttribute('aria-hidden', 'true')
  illustration.innerHTML = tickets
    ? '<div class="fair-wheel"><svg><use href="#wheel-pointer" /></svg></div>'
    : '<svg><use href="#wheel-coin" /></svg>'.repeat(3)
  const description = document.createElement('p')
  description.textContent = tickets
    ? tr('Один билет даёт одно вращение колеса у Торговца. Билеты можно найти в пути, получить за победу над боссом или купить за звёзды.')
    : tr('Свиток удваивает монеты на дороге и в сундуках на пять ходов.')
  return [
    tickets ? tr('Билеты') + ' · ' + board.tickets : tr('Осталось ходов') + ' · ' + board.doubleGold,
    tickets ? tr('Ярмарка - Бродячий Цирк') : tr('Свиток богатства'),
    illustration,
    description,
  ]
}
