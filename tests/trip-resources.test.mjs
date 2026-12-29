import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { graphic } from '../web/webroot/trip/graphics.js'
import { loadResource } from '../web/webroot/trip/resources.js'

const version = '0123456789abcdef'
const url = graphic('lands.jpg', version)
const decode = async bytes => new TextDecoder().decode(bytes)
const stuck = new Promise(() => {})

function network(t, ...replies) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  t.mock.method(globalThis, 'fetch', async request => {
    requests.push(request)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  })
  return requests
}

async function tick(t, ms) {
  await setImmediate()
  t.mock.timers.tick(ms)
}

function storage(t, caches) {
  globalThis.caches = caches
  t.after(() => { delete globalThis.caches })
}

function interrupted() {
  let sent = false
  const body = new ReadableStream({
    pull(controller) {
      if (sent) return controller.error(new Error('Disconnected'))
      controller.enqueue(new TextEncoder().encode('abc'))
      sent = true
    },
  })
  return new Response(body, { headers: { 'Content-Length': 6 } })
}

for (const [mode, tail] of [
  ['the range is verified', new Response('def', { status: 206, headers: { 'Content-Range': 'bytes 3-5/6' } })],
  ['CORS hides Content-Range', new Response('def', { status: 206, headers: { 'Content-Length': 3 } })],
  ['server ignores Range', new Response('abcdef')],
]) {
  test('resumes a broken stream when ' + mode, async t => {
    const requests = network(t, interrupted(), tail)
    const result = loadResource(url, decode)
    await tick(t, 350)
    assert.equal(await result, 'abcdef')
    assert.equal(requests.length, 2)
    assert.equal(requests[1].headers.get('Range'), 'bytes=3-')
  })
}

for (const [mode, failure] of [
  ['wrong offset', new Response('bcd', { status: 206, headers: { 'Content-Range': 'bytes 1-3/6' } })],
  ['unverifiable range', new Response('bad', { status: 206 })],
  ['CORS rejects Range', new TypeError('Failed to fetch')],
]) {
  test('restarts the complete request after ' + mode, async t => {
    const requests = network(t, interrupted(), failure, new Response('abcdef'))
    const result = loadResource(url, decode)
    await tick(t, 350)
    await tick(t, 1000)
    assert.equal(await result, 'abcdef')
    assert.deepEqual(requests.map(r => r.headers.get('Range')), [null, 'bytes=3-', null])
  })
}

test('keeps only decoded releases and replaces an invalid entry before offline reuse', async t => {
  const requests = network(t, new Response('invalid'), new Response('valid'))
  const old = 'trip-graphics-fedcba9876543210'
  const removed = [], writes = []
  const entries = new Map([[url, new Response('invalid')]])
  storage(t, {
    keys: async () => [old, 'another-app', 'trip-graphics-preview', 'trip-graphics-' + version],
    delete: async name => removed.push(name),
    open: async () => ({
      match: async key => entries.get(key)?.clone(),
      delete: async key => entries.delete(key),
      put: async (key, response) => {
        writes.push(key)
        entries.set(key, response)
      },
    }),
  })
  const validate = async bytes => {
    const text = await decode(bytes)
    if (text !== 'valid') throw new Error('Damaged')
    return text
  }
  const result = loadResource(url, validate)
  await tick(t, 350)
  assert.equal(await result, 'valid')
  assert.equal(await loadResource(url, validate), 'valid')
  assert.deepEqual(removed, [old])
  assert.deepEqual(writes, [url])
  assert.equal(requests.length, 2)
})

test('a blocked cache and stalled headers or body cannot block retries', async t => {
  storage(t, { open: () => stuck })
  const body = new Response(new ReadableStream())
  const requests = network(t, stuck, body, new Response('ok'))
  const result = loadResource(url, decode)
  for (const ms of [250, 8000, 350, 8000, 1000]) await tick(t, ms)
  assert.equal(await result, 'ok')
  assert.equal(requests.length, 3)
  assert.ok(requests[0].signal.aborted && requests[1].signal.aborted)
})

test('a slow stream can last longer than the idle timeout and a failed cache write is optional', async t => {
  storage(t, { open: async () => ({
    match: async () => null,
    put() { throw new Error('No storage') },
  }) })
  let stream
  const requests = network(t, new Response(new ReadableStream({ start(c) { stream = c } })))
  const result = loadResource(url, decode)
  for (const chunk of ['ab', 'cd', 'ef']) {
    await tick(t, 6000)
    stream.enqueue(new TextEncoder().encode(chunk))
  }
  stream.close()
  assert.equal(await result, 'abcdef')
  assert.equal(requests.length, 1)
})

test('unversioned local rigs always restart and skip persistent storage', async t => {
  let opens = 0
  storage(t, { open: async () => { opens++ } })
  const requests = network(t, interrupted(), new Response('changed'))
  const result = loadResource('http://localhost/trip/rigs/cast/merchant.glb', decode)
  await tick(t, 350)
  assert.equal(await result, 'changed')
  assert.equal(requests[1].headers.get('Range'), null)
  assert.equal(opens, 0)
})

test('no extra downloads for a stalled decoder or missing file', async t => {
  const requests = network(t, new Response('bytes'), new Response(null, { status: 404 }))
  const result = assert.rejects(loadResource(url, () => stuck), /timed out/)
  await tick(t, 12000)
  await result
  await assert.rejects(loadResource(url, decode), /404/)
  assert.equal(requests.length, 2)
})

test('stops after three transient errors', async t => {
  const requests = network(t, ...Array.from({ length: 3 }, () => new Response(null, { status: 503 })))
  const result = assert.rejects(loadResource(url, decode), /503/)
  await tick(t, 350)
  await tick(t, 1000)
  await result
  assert.equal(requests.length, 3)
})

test('a disconnect pauses a partial download until the online event', async t => {
  const requests = network(t, interrupted(), new Response('def', { status: 206, headers: { 'Content-Length': 3 } }))
  globalThis.window = new EventTarget()
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
  t.after(() => {
    delete navigator.onLine
    delete globalThis.window
  })
  const result = loadResource(url, decode)
  await tick(t, 5000)
  assert.equal(requests.length, 1)
  window.dispatchEvent(new Event('online'))
  assert.equal(await result, 'abcdef')
  assert.equal(requests[1].headers.get('Range'), 'bytes=3-')
})
