import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { preloadImage, preloadWindow } from '../web/webroot/trip/preload.js'

function images(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  globalThis.document = { baseURI: 'https://example.test/trip/' }
  globalThis.location = new URL(document.baseURI)
  t.mock.method(globalThis, 'fetch', async url => ({ ok: true, blob: async () => ({ url }) }))
  t.mock.method(URL, 'createObjectURL', blob => 'blob:' + blob.url)
  t.mock.method(URL, 'revokeObjectURL', () => {})
  globalThis.Image = class {
    set src(url) {
      if (!url) return
      this.url = new URL(url, document.baseURI).href
      requests.push(this)
    }
    get src() { return this.url }
    removeAttribute(name) { if (name === 'src') delete this.url }
    async decode() {}
  }
  t.after(() => {
    delete globalThis.location
    delete globalThis.document
    delete globalThis.Image
  })
  return requests
}

// Advance through a timeout or backoff without depending on its duration.
async function nextAttempt(t, requests, count) {
  await setImmediate()
  for (let i = 0; i < 2 && requests.length < count; i++) {
    t.mock.timers.runAll()
    await setImmediate()
  }
  assert.equal(requests.length, count)
  return requests.at(-1)
}

test('the wheel waits for decoding and shares one image across concurrent and later opens', async t => {
  const requests = images(t)
  const file = 'wheel.svg?v=2'
  let ready = false
  const first = preloadImage(file).then(image => { ready = true; return image })
  const second = preloadImage(document.baseURI + file)
  const wheel = await nextAttempt(t, requests, 1)
  assert.equal(wheel.src, 'blob:' + document.baseURI + file)
  const decoding = Promise.withResolvers()
  wheel.decode = () => decoding.promise
  wheel.onload()
  await setImmediate()
  assert.equal(ready, false)
  const third = preloadImage('./' + file)
  decoding.resolve()
  for (const open of [first, second, third]) assert.equal(await open, wheel)
  assert.equal(await preloadImage(file), wheel)
  assert.equal(requests.length, 1)

  const updated = preloadImage('wheel.svg?v=3')
  const next = await nextAttempt(t, requests, 2)
  next.onload()
  assert.equal(await updated, next)
  assert.notEqual(next, wheel)
})

for (const [file, failure] of [
  ['merchant.webp', 'network error'],
  ['wheel-light.svg', 'decode error'],
  ['wheel-glint.svg', 'stalled download'],
  ['scrolls.png', 'stalled decoder'],
]) {
  test('a ' + failure + ' gets one shared retry', async t => {
    const requests = images(t)
    const first = preloadImage(file)
    const second = preloadImage(file)
    const image = await nextAttempt(t, requests, 1)
    const late = Promise.withResolvers()
    if (failure === 'network error') image.onerror(new Error('Interrupted'))
    if (failure === 'decode error' || failure === 'stalled decoder') {
      image.decode = () => failure === 'decode error' ? Promise.reject(new Error('Damaged')) : late.promise
      image.onload()
    }
    const replacement = await nextAttempt(t, requests, 2)
    replacement.onload()
    assert.equal(await first, replacement)
    assert.equal(await second, replacement)
    late.resolve()
    await setImmediate()
    assert.equal(await preloadImage(file), replacement)
    assert.equal(requests.length, 2)
  })
}

test('two failed attempts reject all waiters and leave the next open free to try again', async t => {
  const requests = images(t)
  const file = 'gear.webp'
  const failed = Promise.all([assert.rejects(preloadImage(file)), assert.rejects(preloadImage(file))])
  for (const count of [1, 2]) {
    const image = await nextAttempt(t, requests, count)
    image.onerror(new Error('Offline'))
  }
  await failed
  assert.equal(requests.length, 2)
  const reopened = preloadImage(file)
  const image = await nextAttempt(t, requests, 3)
  image.onload()
  assert.equal(await reopened, image)
})

test('a merchant cannot open until the last prize and all four decorations have decoded', async t => {
  const requests = images(t)
  const css = new Map()
  document.baseURI = 'https://example.test/wheel/'
  document.documentElement = { style: {
    getPropertyValue: name => css.get(name),
    setProperty: (name, value) => css.set(name, value),
  } }
  const gear = {}
  document.querySelectorAll = () => [{ setAttribute: (name, url) => { gear[name] = url } }]
  const board = { merchant: { sectors: [['item_bow', 2], ['armageddon', 1]] } }
  const warm = preloadWindow('merchant', board)
  let opened = false
  const click = preloadWindow('merchant', board).then(() => { opened = true })
  await setImmediate()
  assert.equal(requests.length, 6)
  const last = requests.find(image => image.src.endsWith('/scrolls.png'))
  for (const image of requests) if (image !== last) image.onload()
  await setImmediate()
  assert.equal(opened, false)
  assert.match(gear.href, /gear.webp$/)
  assert.deepEqual([...css.keys()].sort(), ['--merchant', '--wheel', '--wheel-glint', '--wheel-light'])
  last.onload()
  await Promise.all([warm, click])
  assert.equal(opened, true)
  assert.match(css.get('--scrolls'), /scrolls.png/)
  await preloadWindow('merchant', board)
  await preloadWindow('bag', { scrolls: { armageddon: 1 } })
  await preloadWindow('magic_shop', {})
  assert.equal(requests.length, 6)
})

test('an unavailable wheel does not block the casino or start unrelated downloads', async t => {
  const requests = images(t)
  document.baseURI = 'https://example.test/offline/'
  await preloadWindow('slot_machine', {})
  assert.equal(requests.length, 0)
  const failed = assert.rejects(preloadWindow('merchant', { merchant: { sectors: [['coin', 10]] } }))
  await setImmediate()
  assert.equal(requests.length, 5)
  for (const image of requests) image.onerror()
  await nextAttempt(t, requests, 10)
  for (const image of requests.slice(5)) image.onerror()
  await failed
  await preloadWindow('slot_machine', {})
  assert.equal(requests.length, 10)
})
