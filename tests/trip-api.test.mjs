import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { postAction, ConnectionError } from '../web/webroot/trip/api.js'

function stub(t, ...replies) {
  const sent = []
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'play')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.headers['X-Telegram-Init-Data'], 'test')
    sent.push(JSON.parse(options.body))
    const reply = replies.shift()
    assert.ok(reply, 'Unexpected request')
    return typeof reply === 'function' ? reply(options.signal) : reply
  })
  return sent
}

const offline = () => { throw new TypeError('Network disconnected') }

test('recover a lost board response without re-entering the game', async t => {
  const sent = stub(t, offline, Response.json({ revision: 'current' }))
  const result = postAction({ action: 'state', enter: true }, 'test')
  await setImmediate()
  t.mock.timers.tick(450)
  assert.deepEqual((await result).data, { revision: 'current' })
  assert.deepEqual(sent, [{ action: 'state', enter: true }, { action: 'state' }])
})

test('one retry for a transient read failure, none for authentication', async t => {
  const sent = stub(t, new Response(null, { status: 503 }), offline, new Response(null, { status: 401 }))
  const result = assert.rejects(postAction({ action: 'top' }, 'test'), ConnectionError)
  await setImmediate()
  t.mock.timers.tick(450)
  await result
  await assert.rejects(postAction({ action: 'state' }, 'test'), /401/)
  assert.deepEqual(sent.map(x => x.action), ['top', 'top', 'state'])
})

test('time limit covers a stalled response body without AbortSignal.timeout', async t => {
  const sent = stub(t, signal => ({
    status: 200, ok: true,
    json: () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  }))
  const result = assert.rejects(postAction({ action: 'language' }, 'test', 2300), ConnectionError)
  await setImmediate()
  t.mock.timers.tick(2300)
  await result
  assert.equal(sent.length, 1)
})

test('never replay a move, a spin, a payment or a lost reply with broken JSON', async t => {
  const sent = stub(t, offline, new Response('{'), new Response(null, { status: 503 }), offline)
  for (const action of ['slot1', 'spin:2', 'stars:shop:coins', 'buy:shop:armor']) {
    const body = { action, revision: 'original' }
    await assert.rejects(postAction(body, 'test'), e => e instanceof ConnectionError && e.action === action)
    assert.deepEqual(sent.at(-1), body)
  }
  assert.equal(sent.length, 4)
})

test('a 409 board is returned to the existing revision check', async t => {
  const sent = stub(t, Response.json({ revision: 'next' }, { status: 409 }))
  const result = await postAction({ action: 'slot2', revision: 'old' }, 'test')
  assert.deepEqual(result, { data: { revision: 'next' }, stale: true })
  assert.equal(sent.length, 1)
})

test('even a WebView ignoring the abort signal cannot strand a move', async t => {
  let signal
  const sent = stub(t, s => {
    signal = s
    return new Promise(() => {})
  })
  const result = assert.rejects(postAction({ action: 'slot1' }, 'test'), ConnectionError)
  await setImmediate()
  t.mock.timers.tick(7000)
  await result
  assert.ok(signal.aborted)
  assert.equal(sent.length, 1)
})
