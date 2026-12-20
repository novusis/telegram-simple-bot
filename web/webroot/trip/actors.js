import * as T from './vendor/three.module.min.js'
import { GLTFLoader, clone } from './vendor/rigs.js'

import { graphic } from './graphics.js'

const files = {
  enemy: 'cast/skeleton',
  enemy_devil: 'cast/demon',
  enemy_ghost_boss: 'cast/ghost',
  enemy_crocodile: 'cast/crocodile',
  enemy_wizard: 'cast/wizard',
  fox: 'cast/fox',
  guard: 'cast/guard',
  princess: 'cast/princess',
  chest: 'chest',
  shop: 'buildings/shop',
  items_shop: 'buildings/items_shop',
  slot_machine: 'buildings/slot_machine',
  item_shot_sword: 'cutlass',
}
const supported = new Set([
  ...Object.keys(files), 'glove', 'item_bow', 'item_woodcutters_ax', 'item_smarty_hat',
  'coin', 'armor', 'live', 'energy',
  'lamp', 'obelisk', 'crystal', 'fungus',
])
const loader = new GLTFLoader()
const paint = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.67, metalness: 0.04 })

async function load(url) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(new Request(url, { signal: controller.signal, cache: attempt ? 'reload' : 'default' }))
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return await loader.parseAsync(await response.arrayBuffer(), '')
    } catch (error) {
      if (attempt >= 2) throw error
    } finally {
      clearTimeout(timer)
    }
    await new Promise(resolve => setTimeout(resolve, 650 * 3 ** attempt))
  }
}

export function createActors(ready, resolve = graphic) {
  const assets = new Map()
  const pending = new Map()
  function request(id) {
    if (!supported.has(id)) return
    if (!assets.has(id) && !pending.has(id)) {
      const file = files[id] || id
      const url = resolve('rigs/' + file + '.glb')
      const task = load(url).then(asset => {
        asset.scene.traverse(node => {
          if (!node.isMesh) return
          const cast = file.startsWith('cast/')
          if (cast) node.frustumCulled = false
          const mat = node.material
          if (!mat.map) {
            if (!cast && node.geometry.hasAttribute('color')) node.material = paint
            return
          }
          // Keep Unity's painted atlases legible under the blue nighttime light.
          mat.emissiveMap = mat.map
          if (cast) mat.emissive.setRGB(.41, .38, .41)
          else {
            mat.emissive.setRGB(.22, .22, .24)
            mat.color.setScalar(.92)
          }
          mat.map.anisotropy = cast ? 2 : 4
        })
        assets.set(id, asset)
        ready(id)
      }).catch(error => console.warn('Model unavailable', id, error))
        .finally(() => pending.delete(id))
      pending.set(id, task)
    }
    return assets.get(id)
  }
  function animated(id) {
    const asset = request(id)
    const root = clone(asset.scene)
    const mixer = new T.AnimationMixer(root)
    const clip = asset.animations[0]
    const action = mixer.clipAction(clip).play()
    return { root, mixer, action, duration: clip.duration }
  }
  return {
    request,
    preload(ids) {
      for (const id of ids) request(id)
      return [...new Set(ids)].map(id => pending.get(id)).filter(Boolean)
    },
    character(id) {
      const asset = request(id)
      const root = clone(asset.scene)
      const mixer = new T.AnimationMixer(root)
      const actions = new Map(asset.animations.map(clip => [clip.name, mixer.clipAction(clip)]))
      let active
      return {
        root,
        pose(time, name = 'Idle', progress = 0) {
          const action = actions.get(name)
          if (active !== action) {
            active?.stop()
            active = action
            active.paused = true
            active.setLoop(T.LoopOnce, 1)
            active.clampWhenFinished = true
            active.play()
          }
          const length = action.getClip().duration
          action.time = name === 'Idle' ? (time + .5) % length : T.MathUtils.clamp(progress, 0, 1) * length
          mixer.update(0)
        },
      }
    },
    glove() {
      const { root, mixer, action, duration } = animated('glove')
      action.paused = true
      return {
        root,
        pose(grip) {
          action.time = duration * grip
          mixer.update(0)
        },
      }
    },
    bow() {
      const { root, mixer, action, duration } = animated('item_bow')
      const arrow = root.getObjectByName('Arrow')
      action.paused = true
      return {
        root, arrow,
        draw(amount) {
          arrow.position.set(0, 0, 0)
          action.time = duration * amount
          mixer.update(0)
        },
      }
    },
    prop(id, held = false) {
      const scene = request(id).scene
      const root = id === 'item_bow' ? clone(scene) : scene.clone()
      if (held) return root
      const group = new T.Group()
      if (id === 'item_shot_sword') root.position.y = -0.5
      if (id === 'item_woodcutters_ax') root.position.y = -0.16
      group.add(root)
      return group
    },
  }
}
