import * as T from './vendor/three.module.min.js'
import { GLTFLoader, clone } from './vendor/rigs.js'

import { graphic } from './graphics.js?v=6'
import { loadResource } from './resources.js?v=1'

const files = {
  merchant: 'cast/merchant',
  enemy: 'cast/skeleton',
  enemy_rat: 'cast/ratbandit',
  enemy_dragon: 'cast/dragon',
  enemy_devil: 'cast/demon',
  enemy_ghost_boss: 'cast/ghost',
  enemy_crocodile: 'cast/crocodile',
  enemy_wizard: 'cast/wizard',
  fox: 'cast/fox',
  guard: 'cast/guard',
  princess: 'cast/princess',
  chest: 'chest',
  magic_shop: 'buildings/magic_shop',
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

// The wizard has a single open paw bone. Curl the fingers around the shaft
// in bind space and let the staff drive the grip throughout every clip.
function gripStaff({ scene, animations }) {
  // Move the grip 6 cm toward the wrist in hand space, leaving the bind pose intact.
  const staffBone = scene.getObjectByName('Weapon')
  if (!staffBone) return
  staffBone.position.setLength(staffBone.position.length() - .06)

  // Keep the forward tilt and turn the tip counterclockwise as seen from +Z.
  const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), T.MathUtils.degToRad(6))
  tilt.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), T.MathUtils.degToRad(7)))
  const rotation = new T.Quaternion()
  for (const clip of animations) {
    const track = clip.tracks.find(t => t.name === 'Weapon.quaternion')
    if (!track) continue
    for (let i = 0; i < track.values.length; i += 4) {
      rotation.fromArray(track.values, i).multiply(tilt).toArray(track.values, i)
    }
  }

  const seen = new Set()
  scene.traverse(mesh => {
    if (!mesh.isSkinnedMesh) return
    const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes
    // Both material primitives share the same vertex buffers.
    if (seen.has(position)) return
    seen.add(position)
    const { bones, boneInverses } = mesh.skeleton
    const hand = bones.findIndex(b => b.name === 'Hand-1')
    const staff = bones.findIndex(b => b.name === 'Weapon')
    if (hand < 0 || staff < 0) return
    const center = new T.Vector3().setFromMatrixPosition(boneInverses[staff]).negate()
    const v = new T.Vector3()
    const n = new T.Vector3()
    for (let i = 0; i < position.count; i++) {
      if (skinIndex.getX(i) !== hand && skinIndex.getY(i) !== hand) continue
      v.fromBufferAttribute(position, i).sub(center)
      // In this mesh the fingers extend along -X and the thumb sits on the +Z side.
      const thumb = T.MathUtils.smoothstep(v.z, .065, .115) * T.MathUtils.smoothstep(v.x, .005, .06)
      const blend = Math.max(thumb, T.MathUtils.smoothstep(-v.x, -.12, -.045))
      if (!blend) continue
      // Rotate +Z up. The fingers wrap from behind the shaft, the thumb crosses its front.
      const angle = Math.max(0, 1.2 - v.x * 19 - v.z * 1.4)
      const radius = .073 + v.y * .4
      const sin = Math.sin(angle), cos = Math.cos(angle)
      const curled = new T.Vector3(Math.max(0, v.x) - radius * sin, v.z * .78 - .045, -radius * cos)
      curled.lerp(new T.Vector3(v.x * 1.3 - .098, v.z - .084, -.78 * v.y + .011), thumb)
      v.lerp(curled, blend)
      v.add(center)
      position.setXYZ(i, v.x, v.y, v.z)
      n.fromBufferAttribute(normal, i)
      const facing = new T.Vector3(n.x * cos - n.y * sin, n.z, -n.x * sin - n.y * cos)
      facing.lerp(new T.Vector3(n.x, n.z, -n.y), thumb)
      n.lerp(facing, blend).normalize()
      normal.setXYZ(i, n.x, n.y, n.z)
      // Feather the grip into the original wrist weights at the cuff.
      skinIndex.setXYZW(i, staff, skinIndex.getX(i), skinIndex.getY(i), skinIndex.getZ(i))
      skinWeight.setXYZW(i, blend, (1 - blend) * skinWeight.getX(i),
        (1 - blend) * skinWeight.getY(i), (1 - blend) * (skinWeight.getZ(i) + skinWeight.getW(i)))
    }
  })
}

function parseModel(bytes) {
  // Reject truncated GLBs even if the response had no Content-Length.
  const header = new DataView(bytes)
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(8, true) !== bytes.byteLength) {
    throw new Error('Invalid GLB')
  }
  return loader.parseAsync(bytes, '')
}

export function createActors(ready, resolve = graphic) {
  const assets = new Map()
  const pending = new Map()
  const failed = new Map()
  const queue = []
  let active = 0
  async function load(url) {
    // Limit simultaneous downloads and texture decodes on mobile.
    if (active >= 4) await new Promise(resolve => queue.push(resolve))
    else active++
    try {
      return await loadResource(url, parseModel)
    } finally {
      if (queue.length) queue.shift()()
      else active--
    }
  }
  function request(id) {
    if (!supported.has(id) || failed.get(id) > Date.now()) return
    if (!assets.has(id) && !pending.has(id)) {
      const file = files[id] || id
      const url = resolve('rigs/' + file + '.glb')
      const task = load(url).then(asset => {
        if (id === 'enemy_wizard') gripStaff(asset)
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
      }).catch(error => {
        assets.delete(id)
        failed.set(id, Date.now() + 30000)
        console.warn('Model unavailable', id, error)
      }).finally(() => pending.delete(id))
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
    retryFailed() { failed.clear() },
    ready(ids) {
      return ids.every(id => !supported.has(id) || assets.has(id))
    },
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
      const { scene, animations } = request('glove')
      const root = clone(scene)
      const mixer = new T.AnimationMixer(root)
      function sample(clip) {
        const action = mixer.clipAction(clip).setLoop(T.LoopOnce, 1)
        action.clampWhenFinished = true
        action.paused = true
        return action
      }
      const grip = sample(animations.find(c => c.name === 'Grip') ?? animations[0]).play()
      const forearm = root.getObjectByName('Forearm')
      const wrist = root.getObjectByName('Wrist')
      const moves = new Map(animations.filter(c => !c.name.startsWith('Idle') && c.name !== 'Grip')
        .map(c => [c.name, sample(c)]))
      // The empty fist curls past the shaft grip. The guard uses a flat knife hand.
      // Bind axes are shared by the mirrored instances of the Unity rig.
      if (forearm) {
        function combatPose(name, curl, thumb) {
          const tracks = []
          function joint(bone, pitch, yaw, roll = 0) {
            const angles = [pitch, yaw, roll].map(T.MathUtils.degToRad)
            const q = new T.Quaternion().setFromEuler(new T.Euler(...angles, 'YXZ'))
            tracks.push(new T.QuaternionKeyframeTrack(bone.name + '.quaternion', [0], q.toArray()))
          }
          for (const base of wrist.children) {
            if (base.name.startsWith('Finger')) {
              const middle = base.children[0]
              joint(base, 0, curl[0])
              joint(middle, 0, curl[1])
              joint(middle.children[0], 0, curl[2])
            } else if (base.name.startsWith('Thumb')) {
              joint(base, thumb[0], thumb[1], thumb[2])
              joint(base.children[0], thumb[3], -6)
            }
          }
          moves.set(name, sample(new T.AnimationClip(name, 1, tracks)))
        }
        combatPose('Fist', [79, 87, 42], [-48, 20, -12, -44])
        combatPose('Guard', [4, 6, 3], [-18, -4, -6, -22])
      }
      const guard = moves.get('Guard')?.play()
      let move
      const idles = animations.filter(c => c.name.startsWith('Idle')).map(sample)
      let queue = [], idle, start
      return {
        root,
        forearm, wrist,
        pose(time, closure, blend, name, progress, guardWeight = 0) {
          // Old graphics bundles contain only Grip.
          if (!idles.length) blend = 1
          else if (!idle || time >= start + idle.getClip().duration) {
            if (!queue.length) queue = [...idles]
            const choices = queue.filter(a => a !== idle)
            const next = choices[Math.floor(Math.random() * choices.length)] ?? queue[0]
            queue.splice(queue.indexOf(next), 1)
            idle?.stop()
            idle = next.play()
            start = time
          }
          guard?.setEffectiveWeight(guardWeight)
          const remaining = 1 - guardWeight
          if (idle) {
            idle.time = time - start
            idle.setEffectiveWeight((1 - blend) * remaining)
          }
          const next = moves.get(name)
          if (move !== next) {
            move?.stop()
            move = next
            move?.play()
          }
          if (move) {
            move.time = move.getClip().duration * T.MathUtils.clamp(progress, 0, 1)
            move.setEffectiveWeight(blend * remaining)
          }
          grip.time = grip.getClip().duration * T.MathUtils.clamp(closure, 0, 1)
          grip.setEffectiveWeight(move ? 0 : blend)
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
