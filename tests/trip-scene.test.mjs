import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

const modelName = request => decodeURIComponent(request.url).match(/\/(\w+)\.glb/)[1]

// An empty named scene is enough to check attachment through the real GLTF loader.
function model(name) {
  const data = JSON.stringify({
    asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name }],
  })
  const json = Buffer.from(data.padEnd(Math.ceil(data.length / 4) * 4))
  const header = new Uint32Array([0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a])
  return new Response(Buffer.concat([new Uint8Array(header.buffer), json]))
}

async function stageFixture(t, reducedMotion = false) {
  // Render the real Three.js scene graph without a GPU or a running server.
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) })
  const canvas = {
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 390, height: 844, top: 0, left: 0 }),
    offsetHeight: 844, hidden: true, content: 'test', style: { removeProperty() {} },
  }
  let frame, scene
  const observer = class { observe() {} }
  const globals = {
    document: { createElement: () => canvas, querySelector: () => canvas, addEventListener() {} },
    MutationObserver: observer, ResizeObserver: observer, devicePixelRatio: 1,
    requestAnimationFrame(callback) { frame = callback; return 1 },
  }
  Object.assign(globalThis, globals)
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key] })
  const renderer = {
    capabilities: { maxSamples: 0 }, setSize() {}, setPixelRatio() {}, setRenderTarget() {},
    getDrawingBufferSize: size => size.set(390, 844),
    render(root) { if (root.isScene) scene = root },
  }
  const targets = Array.from({ length: 5 }, () => ({ style: { setProperty() {} } }))
  const { createStage } = await import('../web/webroot/trip/scene.js')
  const stage = createStage(canvas, targets, { reducedMotion }, renderer)
  const start = performance.now()
  function draw(ms) {
    frame(start + ms)
    const clouds = []
    scene.traverseVisible(node => {
      if (node.isPoints && node.parent.isGroup) clouds.push(node)
    })
    return clouds
  }
  function visible(name) {
    const matches = []
    scene.traverseVisible(node => { if (node.name === name) matches.push(node) })
    return matches
  }
  return { stage, draw, visible, find: name => scene.getObjectByName(name) }
}

test('scenery opens independently and pending slots keep their particles across a boss approach', async t => {
  const { stage, draw, find } = await stageFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const boss = Promise.withResolvers(), reward = Promise.withResolvers()
  const pending = { dragon: boss.promise, coin: reward.promise, glove: new Promise(() => {}) }
  const requests = []
  t.mock.method(globalThis, 'fetch', async request => {
    const id = modelName(request)
    requests.push(id)
    await pending[id]
    return model(id)
  })

  const empty = Array(4).fill('empty')
  const before = {
    zone: 0, step: 28, bag: [], enemies: { enemy_dragon: {} }, slots: empty, ahead: { 4: 'enemy_dragon' },
  }
  const scenery = stage.preloadLocation(0)
  stage.preloadBoard(before)
  assert.equal(stage.locationReady(0), false)
  await Promise.all(scenery)
  assert.equal(stage.locationReady(0), true)
  stage.sync(before)
  const [cloud] = draw(0)
  assert.ok(cloud, 'boss preview should be visible while the dragon loads')

  const battle = { ...before, step: 29, ahead: null, slots: [...empty, 'enemy_dragon'], boss: { enemy: 'enemy_dragon' } }
  stage.preloadBoard(battle)
  stage.sync(battle, before)
  stage.travel(false, battle.step)
  assert.equal(draw(450)[0], cloud)
  stage.settle()
  assert.equal(draw(1000)[0], cloud)
  assert.equal(requests.filter(id => id === 'dragon').length, 1)

  const loot = { ...battle, slots: [...empty, 'coin'], boss: null }
  stage.preloadBoard(loot)
  stage.sync(loot, battle)
  assert.equal(draw(1100).length, 1)
  boss.resolve()
  await setImmediate()
  assert.equal(find('dragon'), undefined, 'a late boss must not replace the reward')
  assert.equal(draw(2000).length, 1)
  reward.resolve()
  await setImmediate()
  assert.ok(find('coin'))
  assert.equal(draw(3000).length, 1, 'burst starts with the first visible frame')
  assert.equal(draw(3500).length, 0)
})

test('picking up a pending item leaves its twin intact with reduced motion', async t => {
  const { stage, draw } = await stageFixture(t, true)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const coin = Promise.withResolvers()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async request => {
    if (!request.url.includes('coin.glb')) return new Promise(() => {})
    requests++
    await coin.promise
    return model('coin')
  })
  const board = { zone: 0, step: 1, slots: ['coin', 'coin'], enemies: {}, bag: [] }
  stage.preloadBoard(board)
  stage.sync(board)
  const [first, second] = draw(0)
  assert.ok(first && second)
  stage.take(0)
  assert.equal(draw(100).length, 1)
  coin.resolve()
  await setImmediate()
  assert.equal(requests, 1)
  assert.equal(first.parent.getObjectByName('coin'), undefined)
  assert.ok(second.parent.getObjectByName('coin'))
  assert.equal(draw(200).length, 0, 'no burst in reduced motion')
})

for (const reduced of [false, true]) {
  test('Wealth lights existing treasure on cast, reduced motion = ' + reduced, async t => {
    const { stage, draw, visible } = await stageFixture(t, reduced)
    t.mock.method(globalThis, 'fetch', async request => model(modelName(request)))
    const board = { zone: 0, step: 8, slots: ['coin', 'chest', 'live'], enemies: {}, bag: [], doubleGold: 0 }
    stage.sync(board)
    await setImmediate()
    draw(0)
    assert.equal(visible('live').length, 1)
    assert.equal(visible('Wealth').length, 0)

    const active = { ...board, doubleGold: 5 }
    stage.sync(active, board)
    draw(200)
    const lights = visible('Wealth')
    assert.equal(lights.length, 2)
    for (const id of ['coin', 'chest']) assert.ok(lights.some(light => light.parent.getObjectByName(id)))
    assert.equal(visible('WealthSeal').length, reduced ? 0 : 2)
    draw(1100)
    assert.equal(visible('WealthSeal').length, 0)
    assert.equal(visible('Wealth').length, 2)

    stage.take(0)
    draw(1300)
    assert.equal(visible('Wealth').length, 1)
    assert.ok(visible('Wealth')[0].parent.getObjectByName('chest'))
  })
}

test('Wealth covers restored and late loot without recasting and expires on the next unboosted step', async t => {
  const { stage, draw, visible } = await stageFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const chest = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async request => {
    const id = modelName(request)
    if (id === 'skeleton') return new Promise(() => {})
    if (id === 'chest') return chest.promise
    return model(id)
  })
  const battle = { zone: 0, step: 11, slots: ['coin', 'enemy'], enemies: { enemy: {} }, bag: [], doubleGold: 2 }
  stage.sync(battle)
  await setImmediate()
  draw(50)
  assert.equal(visible('Wealth').length, 1)
  assert.equal(visible('WealthSeal').length, 0)

  const loot = { ...battle, slots: ['coin', 'chest'] }
  stage.sync(loot, battle)
  draw(100)
  assert.equal(visible('Wealth').length, 1)
  chest.resolve(model('chest'))
  await setImmediate()
  draw(200)
  assert.equal(visible('Wealth').length, 2)
  assert.equal(visible('WealthSeal').length, 0)

  const last = { ...loot, step: 12, doubleGold: 1 }
  stage.sync(last, loot)
  stage.settle()
  draw(400)
  assert.equal(visible('Wealth').length, 2)
  assert.equal(visible('WealthSeal').length, 0)
  stage.sync({ ...last, step: 13, doubleGold: 0 }, last)
  stage.settle()
  draw(600)
  assert.equal(visible('coin').length, 1)
  assert.equal(visible('Wealth').length, 0)
})
