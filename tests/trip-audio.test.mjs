import assert from 'node:assert/strict'
import test from 'node:test'

test('Slow Move stays in Desert Lands, Purple Hills and Underwater Palaces across trips', async () => {
  globalThis.document = { body: { classList: { toggle() {} } }, addEventListener() {} }
  globalThis.window = { addEventListener() {} }
  let track
  globalThis.Audio = class {
    constructor() { track = this }
    pause() { this.paused = true }
    async play() { this.paused = false }
  }
  const { music } = await import('../web/webroot/trip/audio.js')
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
      music('battle', zone)
      assert.equal(track.src, slow)
      music('boss', zone)
      assert.match(track.src, /main-boss\.m4a$/)
    }
    music('intro')
    assert.match(track.src, /main_menu\.m4a$/)
  }
})
