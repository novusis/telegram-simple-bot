import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3 } from '../web/webroot/trip/vendor/three.module.min.js'
import { graphic } from '../web/webroot/trip/graphics.js'
import { createActors } from '../web/webroot/trip/actors.js'

// Load the shipped rigs through the same Three.js loader as the Mini App.
globalThis.ProgressEvent ??= class extends Event {}
globalThis.self = globalThis
// Node has no image decoder. Verify embedded JPEG bytes before handing Three a bitmap stub.
globalThis.createImageBitmap = async blob => {
  assert.equal(blob.type, 'image/jpeg')
  assert.equal(new DataView(await blob.arrayBuffer()).getUint16(0), 0xffd8)
  return {width: 1024, height: 1024}
}
const index = await readFile(new URL('../web/webroot/trip/index.html', import.meta.url), 'utf8')
const version = index.match(/name="graphics-version" content="([a-f0-9]{16})"/)[1]
const resolve = path => graphic(path, version)
const actors = createActors(() => {}, resolve)
for (const id of ['enemy', 'enemy_ghost_boss', 'enemy_crocodile', 'enemy_devil', 'enemy_wizard', 'fox', 'guard', 'princess']) {
  test(id + ' loops smoothly and restores its idle pose after a strike', async () => {
    await Promise.all(actors.preload([id]))
    const actor = actors.character(id)
    let vertices = 0
    actor.root.traverse(node => {
      if (node.isSkinnedMesh && node.material.map?.image) vertices += node.geometry.attributes.position.count
    })
    assert.ok(vertices > 6000)
    function pose(t, clip = 'Idle', phase = 0) {
      actor.pose(t, clip, phase)
      const result = []
      actor.root.traverse(node => {
        if (node.isBone) result.push(...node.position, ...node.quaternion)
      })
      return result
    }
    const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]))
    const first = pose(0)
    const dt = 1 / 60
    const before = pose(2 - dt)
    const after = pose(2 + dt)
    assert.ok(distance(first, pose(2)) < 1e-6)
    const speed = distance(first, after)
    assert.ok(speed > 0.001)
    assert.ok(distance(before.map((x, i) => 2 * first[i] - x), after) < speed * 0.2)
    const idle = pose(0.37)
    if (id.startsWith('enemy')) {
      for (const clip of ['Attack', 'Dodge', 'Death']) {
        assert.ok(distance(idle, pose(0.37, clip, 0.5)) > 0.1)
        assert.deepEqual(pose(0.37), idle)
      }
    }
  })
}

for (const id of ['shop', 'items_shop', 'slot_machine']) {
  test(id + ' loads its textured medieval building at ground level', async () => {
    await Promise.all(actors.preload([id]))
    const model = actors.prop(id)
    const meshes = []
    model.traverse(node => { if (node.isMesh) meshes.push(node) })
    // The pavilion has separate materials for its roof, ivory dice and pips.
    assert.ok(meshes.some(m => m.material.map?.image && m.geometry.attributes.uv))
    if (id === 'slot_machine') {
      assert.ok(meshes.some(m => m.material.name === 'Enamelfff0c9'))
      assert.ok(meshes.some(m => m.material.name === 'Enamel2e1221'))
    }
    const { min, max } = new Box3().setFromObject(model)
    assert.ok(Math.abs(min.y) < .01)
    assert.ok(max.y > 1 && max.y <= 1.66)
    assert.ok(max.x - min.x <= 1.55)
  })
}

test('chests have independent closed lids, hinged behind the coin pile', async () => {
  await Promise.all(actors.preload(['chest']))
  const first = actors.prop('chest')
  const second = actors.prop('chest')
  const lid = first.getObjectByName('Lid')
  assert.ok(lid.position.z < -.38)
  assert.equal(Math.abs(lid.rotation.x), 0)
  const before = new Box3().setFromObject(lid)
  lid.rotation.x = -1.78
  const after = new Box3().setFromObject(lid)
  assert.ok(before.max.z > .35 && after.max.z < 0)
  assert.ok(after.max.y > before.max.y + .15)
  assert.equal(Math.abs(second.getObjectByName('Lid').rotation.x), 0)
})

test('a delayed model shares one request and retries a temporary failure', async () => {
  const original = globalThis.fetch
  let attempts = 0
  const loaded = []
  const library = createActors(id => loaded.push(id), resolve)
  try {
    globalThis.fetch = request => ++attempts === 1 ? Promise.resolve(new Response(null, { status: 503 })) : original(request)
    const slots = ['coin', 'empty', 'coin']
    assert.equal(library.ready(['empty']), true)
    assert.equal(library.ready(slots), false)
    const [first] = library.preload(slots)
    assert.equal(library.ready(slots), false)
    assert.equal(library.request('coin'), undefined)
    assert.equal(library.preload(['coin'])[0], first)
    await first
    assert.equal(attempts, 2)
    assert.deepEqual(loaded, ['coin'])
    assert.equal(library.ready(slots), true)
    assert.equal(library.ready([...slots, 'chest']), false)
    assert.ok(library.request('coin').scene)
  } finally {
    globalThis.fetch = original
  }
})
