import assert from 'node:assert/strict'
import test from 'node:test'
import { createHints, hintAction } from '../web/webroot/trip/hints.js'

const start = {
  zone: 0, step: 4, lives: 1, slots: ['enemy', 'coin', 'shop', 'empty'],
  enemies: { enemy: {}, enemy_wizard: { boss: true }, enemy_rat: {} },
}
const firstChest = { ...start, step: 8, slots: ['enemy', 'chest'], scrolls: { freeze: 2, gold: 1 } }
const later = { ...start, zone: 2, step: 66, scrolls: { freeze: 2, armageddon: 1, gold: 1 } }

test('the first seven steps favour fleeing for one coin unless it would end the run', () => {
  assert.equal(hintAction(start), 'run')
  assert.equal(hintAction({ ...start, lives: 0 }), 'fight_weapon')
  for (const prize of ['coin', 'chest', 'live', 'armor', 'gold', 'item_bow', 'ticket']) {
    assert.equal(hintAction({ ...start, step: 7, slots: ['enemy_rat', 'coin', prize] }), 'fight_weapon')
  }
  assert.equal(hintAction({ ...start, step: 8 }), undefined)
  assert.equal(hintAction({ ...start, zone: 1 }), undefined)
  assert.equal(hintAction({ ...start, slots: ['shop', 'merchant', 'empty'] }), undefined)
})

test('Freeze hints continue after step seven but stop at the end of the first chapter', () => {
  assert.equal(hintAction({ ...start, scrolls: { freeze: 1 } }), 'quick:freeze')
  assert.equal(hintAction({ ...firstChest, scrolls: { freeze: 0 } }), undefined)
  assert.equal(hintAction({ ...firstChest, step: 28, slots: ['enemy', 'coin'] }), 'quick:freeze')
  assert.equal(hintAction({ ...firstChest, step: 29, slots: ['enemy'], boss: { remaining: 1 } }), undefined)
  assert.equal(hintAction({ ...later, zone: 1, step: 31 }), undefined)
  assert.equal(hintAction(later), undefined)
})

test('a guarded chest favours Freeze in the first chapter and Gold in later chapters', () => {
  assert.equal(hintAction(firstChest), 'quick:freeze')
  assert.equal(hintAction({ ...firstChest, slots: ['chest'] }), 'quick:gold')
  assert.equal(hintAction({ ...firstChest, zone: 1, step: 31 }), 'quick:gold')
  assert.equal(hintAction({ ...later, slots: ['enemy_wizard', 'chest'] }), 'quick:gold')
  assert.equal(hintAction({ ...later, slots: ['chest'] }), 'quick:gold')
  assert.equal(hintAction({ ...later, slots: ['chest'], doubleGold: 1 }), undefined)
  assert.equal(hintAction({ ...later, slots: ['enemy', 'chest'], doubleGold: 1 }), undefined)
  assert.equal(hintAction({ ...later, slots: ['coin', 'coin'] }), undefined)
})

test('Armageddon needs three enemies guarding more than a loose coin', () => {
  const three = ['enemy', 'enemy_wizard', 'enemy']
  for (const prize of ['coin', 'empty', 'merchant', 'magic_shop', 'slot_machine', 'items_shop']) {
    assert.equal(hintAction({ ...later, slots: [...three, prize] }), undefined)
  }
  for (const prize of ['live', 'armor', 'chest', 'freeze', 'item_shot_sword', 'ticket']) {
    assert.equal(hintAction({ ...later, slots: [...three, prize] }), 'quick:armageddon')
  }
  assert.equal(hintAction({ ...later, slots: ['enemy', 'enemy', 'armor'] }), undefined)
  assert.equal(hintAction({ ...later, slots: [...three, 'chest'], scrolls: { gold: 1 } }), 'quick:gold')
})

function session(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = []
  const render = action => {
    events.push(action)
    return reverse => events.push(reverse ? 'reverse' : 'gone')
  }
  return { hints: createHints(render), render, events, tick: ms => t.mock.timers.tick(ms) }
}

test('a cancelled delay consumes no hint, and repeated syncs never restart it', t => {
  const { hints, events, tick } = session(t)
  hints.offer(start)
  tick(750)
  hints.dismiss()
  tick(2000)
  hints.offer(start)
  tick(999)
  hints.offer(start)
  assert.deepEqual(events, [])
  tick(1)
  assert.deepEqual(events, ['run'])
  tick(1999)
  assert.deepEqual(events, ['run'])
  tick(1)
  hints.offer(start)
  tick(2000)
  assert.deepEqual(events, ['run', 'gone'])
})

test('input before one second cancels the spell cue without starting a reverse animation', t => {
  const { hints, events, tick } = session(t)
  hints.offer(firstChest)
  tick(999)
  hints.dismiss()
  tick(3000)
  assert.deepEqual(events, [])
})

test('a spell waits one second, reverses once on input and allows a new cue after the cast', t => {
  const { hints, events, tick } = session(t)
  hints.offer(firstChest)
  tick(999)
  assert.deepEqual(events, [])
  tick(1)
  assert.deepEqual(events, ['quick:freeze'])
  tick(80)
  hints.dismiss()
  hints.dismiss()
  hints.offer(firstChest)
  assert.deepEqual(events, ['quick:freeze', 'reverse'])
  hints.offer({ ...firstChest, slots: ['chest'] })
  tick(999)
  assert.deepEqual(events, ['quick:freeze', 'reverse'])
  tick(1)
  tick(1999)
  assert.deepEqual(events, ['quick:freeze', 'reverse', 'quick:gold'])
  tick(1)
  assert.deepEqual(events, ['quick:freeze', 'reverse', 'quick:gold', 'gone'])
})

test('an unavailable control does not consume the hint, and a fresh run can reuse the same step', t => {
  const { render, events, tick } = session(t)
  let ready = false
  const hints = createHints(action => ready ? render(action) : undefined)
  hints.offer(firstChest)
  tick(1000)
  assert.deepEqual(events, [])
  ready = true
  hints.offer(firstChest)
  tick(1000)
  tick(2000)
  hints.reset()
  hints.offer(firstChest)
  tick(1000)
  assert.deepEqual(events, ['quick:freeze', 'gone', 'quick:freeze'])
})

test('collect all is remembered only after the glove appears, even across reloads', t => {
  const saved = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value),
  } })
  const { hints, render, events, tick } = session(t)
  const board = { ...start, step: 1, slots: ['coin', 'live'] }
  hints.offer(board)
  tick(999)
  hints.dismiss()
  assert.equal(saved.size, 0)
  hints.offer(board)
  tick(1000)
  assert.deepEqual(events, ['collect_all'])
  hints.dismiss()
  createHints(render).offer({ ...board, step: 2 })
  tick(2000)
  assert.deepEqual(events, ['collect_all', 'reverse'])
})
