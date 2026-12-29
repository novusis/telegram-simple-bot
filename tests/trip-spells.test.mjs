import assert from 'node:assert/strict'
import test from 'node:test'
import { castEffect, frozenBoard } from '../web/webroot/trip/spells.js'

test('the outgoing board keeps both frozen enemies without changing the saved turn', () => {
  const board = {
    step: 88, slots: ['empty', 'empty', 'enemy_rat', 'empty'],
    frozen: { 1: 'enemy' }, ahead: { 4: 'enemy_wizard' },
  }
  const outgoing = frozenBoard(board, 2)
  assert.deepEqual(outgoing.slots, Array(4).fill('empty'))
  assert.deepEqual(outgoing.frozen, { 1: 'enemy', 2: 'enemy_rat' })
  assert.equal(outgoing.step, board.step)
  assert.deepEqual(outgoing.ahead, board.ahead)
  assert.equal(board.slots[2], 'enemy_rat')
  assert.deepEqual(board.frozen, { 1: 'enemy' })
})

test('even a late impact frame leaves time to show ice before travel', async () => {
  const context = new Proxy({}, { get: () => () => ({ addColorStop() {} }) })
  const canvas = {
    setAttribute() {}, getContext: () => context,
    remove() { this.isConnected = false },
  }
  const game = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
    append(node) { node.isConnected = true },
  }
  let frame
  globalThis.document = { createElement: () => canvas }
  globalThis.devicePixelRatio = 1
  globalThis.requestAnimationFrame = callback => { frame = callback }
  const events = []
  const effect = castEffect(game, 'freeze', [game], id => events.push(id))
  effect.landed.then(() => events.push('ice'))
  effect.finished.then(() => events.push('travel'))

  // The first frame arrives after the nominal duration of the entire spell.
  const late = performance.now() + 2000
  frame(late)
  await Promise.resolve()
  assert.deepEqual(events, ['unlock', 'ice'])
  assert.ok(canvas.isConnected)
  frame(late + 300)
  await Promise.resolve()
  assert.deepEqual(events, ['unlock', 'ice'])
  frame(late + 800)
  await Promise.resolve()
  assert.deepEqual(events, ['unlock', 'ice', 'travel'])
  assert.equal(canvas.isConnected, false)
})
