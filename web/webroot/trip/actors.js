import * as T from './vendor/three.module.min.js'
import { GLTFLoader, clone } from './vendor/rigs.js'

const files = {
  enemy: 'captain',
  item_shot_sword: 'cutlass',
}
const supported = new Set([
  'glove', 'enemy', 'enemy_crocodile', 'enemy_devil', 'enemy_ghost_boss',
  'item_shot_sword', 'item_bow', 'item_woodcutters_ax', 'item_smarty_hat',
  'coin', 'armor', 'live', 'energy', 'shop', 'items_shop', 'slot_machine',
  'lamp', 'obelisk', 'crystal', 'fungus',
])
const loader = new GLTFLoader()
const paint = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.67, metalness: 0.04 })

// Only request models used by this board. A slow or missing file leaves its procedural stand-in visible.
export function createActors(ready) {
  const assets = new Map()
  const pending = new Map()
  function request(id) {
    if (!supported.has(id)) return
    if (!assets.has(id)) {
      assets.set(id, null)
      const file = files[id] || id
      const url = new URL('./rigs/' + file + '.glb?v=2', import.meta.url)
      const task = loader.loadAsync(url.href).then(asset => {
        asset.scene.traverse(node => {
          if (node.isMesh) node.material = paint
        })
        assets.set(id, asset)
        ready(id)
      }).catch(error => console.warn('Using procedural model', id, error))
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
    enemy(id) {
      const { root, mixer } = animated(id)
      const pivot = root.getObjectByName('Root')
      const arm = root.getObjectByName('Blade') || root.getObjectByName('Right')
      const rest = arm.quaternion.clone()
      return {
        root,
        pose(t, hit, windup, lunge) {
          arm.quaternion.copy(rest)
          mixer.setTime(t)
          arm.rotateX(-1.1 * windup + 0.72 * lunge)
          arm.rotateZ(0.55 * windup - 0.48 * lunge)
          pivot.rotation.x = -0.48 * hit - 0.24 * windup + 0.38 * lunge
          pivot.rotation.z = 0.22 * hit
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
