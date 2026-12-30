import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.matchMedia = () => ({ matches: false })
globalThis.document = {
  createElement: () => ({
    children: [], dataset: {}, style: { setProperty() {} },
    setAttribute() {}, insertAdjacentHTML() {},
    append(...items) { this.children.push(...items) },
    prepend(...items) { this.children.unshift(...items) },
    get classList() {
      return { add: name => { this.className += ' ' + name } }
    },
  }),
}
const { merchantWheel } = await import('../web/webroot/trip/shops.js')

function render(tickets, overrides = {}) {
  const sectors = [['coin', 35], ['armor', 45], ['live', 7], ['ticket', 1], ['armageddon', 15]]
  const merchant = { id: 'current', price: 10, sectors, winner: null, broken: false, ...overrides }
  const [wheel, action, status, balance] = merchantWheel({ merchant, tickets }, { ticket: 'Ticket' })
  const [primary, buy] = action.className === 'wheel-actions' ? action.children : [action]
  return { action: primary.dataset.act, extra: buy?.dataset.act, rotor: wheel.children[0], status, balance }
}

test('the wheel shows only positive ticket balances without disclosing break odds', () => {
  for (const tickets of [0, 1, 12]) {
    for (const state of [{}, { winner: 3 }, { pending: true }, { broken: true, winner: 0 }]) {
      const { balance, status } = render(tickets, state)
      assert.equal(balance.className, 'wheel-tickets')
      assert.equal(balance.hidden, tickets === 0)
      assert.match(balance.innerHTML, /href="#ticket"/)
      assert.equal(balance.children[0].textContent, tickets)
      assert.doesNotMatch(status.textContent ?? '', /%|chance|шанс/i)
    }
  }
})

test('a ticket purchase and a ticket spin are separate actions, even after a prize', () => {
  assert.equal(render(0).action, 'stars:ticket:current')
  assert.equal(render(0, { pending: true }).action, 'merchant-check')
  assert.equal(render(1).action, 'spin:merchant:current')
  const again = render(2, { winner: 3 })
  assert.equal(again.action, 'spin:merchant:current')
  assert.equal(again.extra, 'stars:ticket:current')
  assert.match(again.rotor.className, /\bidle\b/)
  assert.match(again.status.children[0].textContent, /Ticket ×1/)
  assert.equal(render(0, { winner: 2 }).action, 'stars:ticket:current')
  assert.equal(render(0, { price: null }).action, 'close')
  assert.equal(render(1, { price: null }).action, 'spin:merchant:current')
})

test('a broken wheel retains the prize and never offers a spin or a purchase', () => {
  for (const tickets of [0, 2]) {
    const { action, rotor } = render(tickets, { broken: true, winner: 0 })
    assert.equal(action, 'close')
    assert.doesNotMatch(rotor.className, /\bidle\b/)
    assert.match(rotor.children[0].className, /\bwon\b/)
  }
})

test('the board shows ticket and wealth counters only while their balances are positive', async t => {
  const { updateCounters, counterHint } = await import('../web/webroot/trip/counters.js')
  const ticket = document.createElement('button'), wealth = document.createElement('button')
  for (const button of [ticket, wealth]) {
    button.querySelector = () => button.value
    button.value = {}
    button.animate = () => {}
  }
  document.getElementById = id => ({ 'ticket-count': ticket, 'gold-turns': wealth })[id]
  t.after(() => { delete document.getElementById })
  const empty = { tickets: 0, doubleGold: 0 }
  updateCounters(empty)
  assert.equal(ticket.hidden, true)
  assert.equal(wealth.hidden, true)
  const active = { tickets: 1, doubleGold: 3 }
  updateCounters(active, empty)
  assert.equal(ticket.hidden, false)
  assert.equal(ticket.value.textContent, 1)
  assert.equal(counterHint('ticket-info', active)[1], 'Fair - Travelling Circus')
  assert.equal(wealth.hidden, false)
  assert.equal(wealth.value.textContent, 3)
  assert.equal(counterHint('wealth-info', active)[1], 'Scroll of Wealth')
  updateCounters(empty, active)
  assert.equal(ticket.hidden, true)
  assert.equal(wealth.hidden, true)
})
