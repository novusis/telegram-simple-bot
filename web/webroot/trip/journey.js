import * as T from './vendor/three.module.min.js'
import { model } from './models.js?v=14'

// One period of the cobbles is eight rows. Moving the trail instead of
// accumulating camera coordinates keeps depth precision stable on long runs.
const stride = 8 * 0.94
const styles = [
  ['lamp', 0xffce55],
  ['obelisk', 0x62ffb2],
  ['crystal', 0xadf5ff],
  ['obelisk', 0xffb32d],
  ['lamp', 0x8affff],
  ['fungus', 0x51ffec],
  ['obelisk', 0xff8d32],
  ['lamp', 0xffee94],
  ['crystal', 0xff88ed],
  ['fungus', 0xffed68],
  ['obelisk', 0xffd442],
  ['fungus', 0xa6fff7],
  ['crystal', 0x43ebff],
  ['lamp', 0x97caff],
  ['fungus', 0xc2ff67],
  ['crystal', 0xff5824],
  ['obelisk', 0xfffaba],
]
const clamp = (x) => Math.max(0, Math.min(1, x))
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
function glowMap() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const ctx = c.getContext('2d'),
    glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  glow.addColorStop(0, '#fff')
  glow.addColorStop(0.24, '#ffffff80')
  glow.addColorStop(1, '#ffffff00')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, 64, 64)
  return new T.CanvasTexture(c)
}
export const glow = glowMap()
const glowMaterial = (color) =>
  new T.SpriteMaterial({
    map: glow,
    color,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })

export function roadside(scene, ground) {
  const road = new T.Group()
  road.add(ground)
  scene.add(road)
  const props = []
  const lampLight = glowMaterial(0xffdb68)
  const trail = ground.geometry.getAttribute('color')

  for (const side of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      const figure = model('lamp'),
        aura = new T.Sprite(lampLight)
      scene.add(figure, aura)
      props.push({ figure, aura, side, j })
    }
  }
  // Sunlit centre and soft pools of shade at the edges, baked per vertex.
  const vertices = ground.geometry.getAttribute('position')
  for (let i = 0; i < trail.count; i++) {
    const x = vertices.getX(i),
      z = vertices.getZ(i)
    const value = 0.96 - 0.34 * smooth((Math.abs(x) - 0.65) / 1.75) + 0.07 * Math.sin(x * 3 + z * 2)
    for (let k = 0; k < 3; k++) trail.array[3 * i + k] *= value
  }
  trail.needsUpdate = true
  let theme = -1, actors
  function refresh(id) {
    if (theme < 0 || styles[theme][0] !== id) return
    const geometry = actors?.request(id)?.scene.children[0].geometry ?? model(id).geometry
    for (const p of props) p.figure.geometry = geometry
  }
  function connect(library) {
    actors = library
    if (theme >= 0) refresh(styles[theme][0])
  }
  function setZone(zone) {
    if (zone === theme) return
    theme = zone
    const [name, color] = styles[zone]
    lampLight.color.set(color)
    refresh(name)
  }
  function update(t, offset, aspect) {
    road.position.z = offset % stride
    for (const { figure, aura, side, j } of props) {
      const z = -4.12 - (j - 1) * stride + offset
      const x = side * Math.min(3.2, aspect * 4.7)
      const fade = smooth((z + 11.6) / 3.9)
      figure.position.set(x, -0.28, z)
      figure.rotation.y = -side * 0.32
      figure.visible = aura.visible = z < 5 && fade > 0
      const size = fade * (0.84 + 0.08 * side)
      figure.scale.setScalar(size)
      aura.position.set(x, -0.28 + size * (styles[theme][0] === 'lamp' ? 1.93 : 1.27), z + 0.22)
      aura.scale.setScalar(size * (1.3 + 0.14 * Math.sin(t * 5 + j * 2 + side)))
    }
  }
  return { setZone, update, connect, refresh, landmark: zone => styles[zone][0] }
}

export function journey(seconds, chapter, step) {
  const p = clamp(seconds / (chapter ? 2.85 : 0.82))
  const lift = chapter ? 1 - smooth((p - 0.61) / 0.39) : Math.sin(Math.PI * p) ** 2
  const forward = chapter ? 1 - (1 - p) ** 1.45 : smooth(p)
  const beat = forward * Math.PI * (chapter ? 6 : 3)
  return {
    lift,
    offset: stride * forward,
    bob: lift * Math.sin(beat),
    sway: lift * Math.sin(beat * 0.5),
    approach: stride * (forward - 1),
    fade: smooth((p - (chapter ? 0.68 : 0.43)) / (chapter ? 0.28 : 0.42)),
    direction: step % 2 ? 1 : -1,
  }
}
