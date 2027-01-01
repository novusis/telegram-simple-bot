import assert from 'node:assert/strict'
import test from 'node:test'

function setupAudio() {
  globalThis.document = { body: { classList: { toggle() {} } }, addEventListener() {} }
  globalThis.window = { addEventListener() {} }
  globalThis.Audio = class {
    constructor() { window.track = this }
    paused = true
    pause() { this.paused = true }
    async play() { this.paused = false }
  }
}

test('Slow Move stays in Desert Lands, Purple Hills and Underwater Palaces across trips', async () => {
  setupAudio()
  const { music } = await import('../web/webroot/trip/audio.js')
  const { track } = window
  const slow = 'https://storage.googleapis.com/treasure-trip/media/slow-move-treasure-trip.mp3'
  for (let trip = 0; trip < 2; trip++) {
    const route = []
    for (let zone = 0; zone < 17; zone++) {
      music('travel', zone)
      assert.notEqual(track.src, route.at(-1))
      assert.equal(track.src === slow, [3, 8, 12].includes(zone))
      route.push(track.src)
    }
    for (const zone of [3, 8, 12]) {
      music('travel', zone)
      const travelVolume = track.volume
      music('battle', zone)
      assert.equal(track.src, slow)
      assert.equal(track.volume, travelVolume)
      music('boss', zone)
      assert.match(track.src, /main-boss\.m4a$/)
      assert.equal(track.volume, travelVolume)
    }
    music('intro')
    assert.match(track.src, /main_menu\.m4a$/)
  }
})

test('combat keeps music steady while dialogs and story rewards still lower it', async t => {
  setupAudio()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} }
  let effects = 0
  window.AudioContext = globalThis.AudioContext = class {
    state = 'running'
    sampleRate = 1
    createBuffer() { return { getChannelData: () => new Float32Array(1) } }
    createGain() { return { gain: param, connect() {} } }
    createOscillator() {
      return { frequency: param, connect: node => node, start() { effects++ }, stop() {} }
    }
  }
  const { music, setDialogOpen, defeat, sound, toggleMusic } = await import('../web/webroot/trip/audio.js?volume')
  const { track } = window
  music('intro')
  const title = track.volume
  setDialogOpen(true)
  setDialogOpen(true)
  assert.equal(track.volume, title * .75)
  music('boss', 0)
  const quiet = track.volume
  toggleMusic()
  toggleMusic()
  assert.equal(track.volume, quiet)
  setDialogOpen(false)
  const normal = track.volume
  assert.equal(quiet, normal * .75)

  for (const id of ['fight', 'shoot', 'damage', 'victory']) {
    const before = effects
    sound(id)
    assert.ok(effects > before, id)
    assert.equal(track.volume, normal, id)
  }
  const before = effects
  defeat('enemy_rat')
  assert.ok(effects > before)
  assert.equal(track.volume, normal)
  setDialogOpen(true)
  sound('victory')
  assert.equal(track.volume, quiet)
  sound('story-victory')
  assert.ok(track.volume < quiet)
  t.mock.timers.tick(700)
  assert.equal(track.volume, quiet)
  setDialogOpen(false)
  assert.equal(track.volume, normal)
})
