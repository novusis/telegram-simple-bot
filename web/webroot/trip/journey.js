import * as T from './vendor/three.module.min.js'

// One period of the cobbles is eight rows. Moving the trail instead of
// accumulating camera coordinates keeps depth precision stable on long runs.
export const stride = 8 * 0.94
const styles = [
  ['lamp', 'fungus', 'crystal', 0xffce55],
  ['obelisk', 'lamp', 'fungus', 0x62ffb2],
  ['crystal', 'obelisk', 'lamp', 0xadf5ff],
  ['obelisk', 'crystal', 'lamp', 0xffb32d],
  ['lamp', 'crystal', 'obelisk', 0x8affff],
  ['fungus', 'lamp', 'crystal', 0x51ffec],
  ['obelisk', 'crystal', 'fungus', 0xff8d32],
  ['lamp', 'fungus', 'obelisk', 0xffee94],
  ['crystal', 'fungus', 'lamp', 0xff88ed],
  ['fungus', 'obelisk', 'lamp', 0xffed68],
  ['obelisk', 'lamp', 'crystal', 0xffd442],
  ['fungus', 'obelisk', 'crystal', 0xa6fff7],
  ['crystal', 'obelisk', 'fungus', 0x43ebff],
  ['lamp', 'crystal', 'fungus', 0x97caff],
  ['fungus', 'crystal', 'obelisk', 0xc2ff67],
  ['crystal', 'obelisk', 'lamp', 0xff5824],
  ['obelisk', 'lamp', 'crystal', 0xfffaba],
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
  const trail = ground.geometry.getAttribute('color')

  for (const side of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      const figure = new T.Group(),
        aura = new T.Sprite(glowMaterial(0xffffff))
      scene.add(figure, aura)
      props.push({ figure, aura, side, j, variants: new Map() })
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
  const landmarks = zone => styles[zone].slice(0, 3)
  function populate(prop) {
    const { id, figure, variants } = prop
    if (!id || !actors?.request(id)) return
    // GLBs share materials with other instances. Cache independent opacity per slot.
    if (!variants.has(id)) {
      const root = actors.prop(id)
      const materials = []
      root.traverse(mesh => {
        if (!mesh.isMesh) return
        mesh.material = mesh.material.clone()
        mesh.material.transparent = true
        materials.push(mesh.material)
      })
      variants.set(id, { root, materials })
    }
    const variant = variants.get(id)
    figure.add(variant.root)
    prop.materials = variant.materials
    prop.entered = null
  }
  function refresh(id) {
    for (const prop of props) if (prop.id === id) populate(prop)
  }
  function connect(library) {
    actors = library
    props.forEach(populate)
  }
  function setZone(zone) {
    if (zone === theme) return
    theme = zone
    for (const prop of props) {
      prop.aura.material.color.set(styles[zone][3])
      prop.row = null
    }
  }
  // Offset the two patterns so only one verge can be empty at a time.
  const pattern = [1, 0, 2, 0, 1, null, 0, 2]
  function update(t, offset, aspect, curvature) {
    const first = Math.floor(offset / stride)
    road.position.z = offset - first * stride
    for (const prop of props) {
      const { figure, aura, side, j } = prop
      // Recycle the closest row behind the horizon, preserving the others across steps.
      const row = first + (j - first % 3 + 3) % 3
      if (prop.row !== row) {
        prop.row = row
        const index = pattern[(row + theme + (side > 0 ? 3 : 0)) % pattern.length]
        prop.id = index == null ? null : styles[theme][index]
        figure.clear()
        prop.materials = null
        populate(prop)
      }
      const z = -4.05 - (row - 1) * stride + offset
      const visible = prop.materials && z < 5 && z > -7.6
      figure.visible = aura.visible = !!visible
      if (!visible) continue
      // Finish the dissolve even if an early Continue stops the camera mid-stride.
      prop.entered ??= t
      const fade = smooth((t - prop.entered) / .32)
      for (const material of prop.materials) material.opacity = fade
      const crystal = prop.id === 'crystal'
      aura.material.opacity = fade * (crystal ? .74 : 1)
      aura.renderOrder = crystal ? 1 : 0
      const x = side * Math.min(3.2, aspect * 4.35)
      const y = -0.28 - curvature * x * x
      figure.position.set(x, y, z)
      figure.rotation.y = -side * 0.32 + (row % 3 - 1) * .18
      const size = .84 + .06 * side + .04 * (row % 3 - 1)
      figure.scale.setScalar(size)
      // The central crystal tip spans y = 1.369 … 1.852 in art/collection.py.
      const jewel = prop.id === 'obelisk'
      if (jewel) figure.localToWorld(aura.position.set(0, 1.687, .17))
      else if (crystal) figure.localToWorld(aura.position.set(0, 1.56, .15))
      else aura.position.set(x, y + size * (prop.id === 'lamp' ? 1.93 : 1.27), z + 0.22)
      const diameter = crystal ? .72 : jewel ? .92 : 1.3
      aura.scale.setScalar(size * (diameter + 0.14 * Math.sin(t * 5 + j * 2 + side)))
    }
  }
  return { setZone, update, connect, refresh, landmarks }
}

// Let the painting expand ahead of the camera so it always covers the horizon.
export function departure(seconds) {
  const stepTime = .4
  const forward = smooth(seconds / stepTime)
  const zoom = smooth((seconds - stepTime) / 1.25)
  return {
    offset: 2.4 * forward,
    approach: 2.4 * forward,
    bob: Math.sin(forward * Math.PI * 2),
    rise: smooth((seconds - stepTime) / 1.63),
    zoom,
    fade: 1,
  }
}

// Hold the vista until the player leaves. The descent is independent of
// reading time, including taps made before the camera has finished rising.
export function journey(seconds, chapter, step, exit = 0) {
  const p = clamp(seconds / (chapter ? 3.65 : 0.94))
  const descent = smooth(exit)
  const lift = chapter ? (.84 + .16 * smooth(p * 3)) * (1 - descent) : Math.sin(Math.PI * p) ** 2
  const forward = smooth(p)
  const beat = forward * Math.PI * (chapter ? 6 : 3)
  const motion = chapter ? lift * .58 : lift
  return {
    lift,
    arch: chapter ? 0 : lift,
    zoom: chapter ? 1 - descent : 0,
    // Land on a complete row even when the player skips the chapter early.
    offset: stride * (forward + (1 - forward) * descent),
    bob: motion * Math.sin(beat),
    sway: motion * Math.sin(beat * 0.5),
    approach: chapter ? -.85 * (1 - descent) : stride * (forward - 1),
    fade: chapter ? smooth((exit - .44) / .56) : smooth((p - .43) / .42),
    direction: step % 2 ? 1 : -1,
  }
}
