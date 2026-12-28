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

// Bake mottled stone grain once. The texture travels with the mesh and
// repeats exactly twice per stride, including the last frame of each step.
function stoneGrain() {
  const size = 256
  const pixels = new Uint8ClampedArray(size * size)
  const values = new Float32Array(size * size).fill(.84)
  for (const period of [32, 16, 8, 4, 2, 1]) {
    const cells = size / period
    const noise = Float32Array.from({ length: cells ** 2 }, () => Math.random() - .5)
    const sample = (x, y) => noise[(y % cells) * cells + x % cells]
    for (let i = 0; i < values.length; i++) {
      const u = (i % size) / period, v = Math.floor(i / size) / period
      const x = Math.floor(u), y = Math.floor(v)
      const a = T.MathUtils.lerp(sample(x, y), sample(x + 1, y), u - x)
      const b = T.MathUtils.lerp(sample(x, y + 1), sample(x + 1, y + 1), u - x)
      values[i] += .17 * T.MathUtils.lerp(a, b, v - y)
    }
  }
  for (let i = 0; i < values.length; i++) pixels[i] = values[i] * 255
  const texture = new T.DataTexture(new Uint8Array(pixels.buffer), size, size, T.RedFormat)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.generateMipmaps = texture.needsUpdate = true
  return texture
}

export function roadside(scene, ground, sandGeometry) {
  const road = new T.Group()
  road.add(ground)
  scene.add(road)
  // Distances along the road are arc lengths. Anchor the front row at
  // its original height and put the far row at the top of the cylinder.
  const crest = -2.32, baseRadius = 7.6, bank = .055
  const cylinder = new T.Vector2()
  function setBend(bend) {
    const radius = baseRadius / (1 + .06 * bend)
    cylinder.set(radius, -radius * Math.cos((1 - crest) / radius))
  }
  setBend(0)
  function place(position, distance, floor) {
    const { x: radius, y: centerY } = cylinder
    const arc = distance - crest
    const angle = arc / radius
    const edge = bank * smooth(-arc / 2) * Math.min(position.x ** 2, 12)
    position.y = floor + centerY + radius * Math.cos(angle) - edge
    position.z = crest + radius * Math.sin(angle)
    return angle
  }
  const mist = { value: new T.Color() }
  const grain = stoneGrain()
  const grainStrength = { value: 1 }
  ground.material.onBeforeCompile = shader => {
    shader.uniforms.grainStrength = grainStrength
    shader.uniforms.grain = { value: grain }
    shader.uniforms.mist = mist
    const varyings = 'varying vec2 trailUV; varying float haze;\n'
    shader.uniforms.cylinder = { value: cylinder }
    shader.vertexShader = 'uniform vec2 cylinder;\n' + varyings + shader.vertexShader.replace(
      '#include <beginnormal_vertex>',
      `#include <beginnormal_vertex>
      float arc = position.z + modelMatrix[3].z - (${crest});
      float angle = arc / cylinder.x;
      vec2 radial = vec2(cos(angle), sin(angle));
      objectNormal.yz = mat2(radial, vec2(-radial.y, radial.x)) * objectNormal.yz;`,
    ).replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      trailUV = position.xz / ${stride / 2};
      haze = smoothstep(0.0, 3.0, -arc);
      transformed.yz = vec2(cylinder.y, ${crest} - modelMatrix[3].z) + cylinder.x * radial;
      transformed.y += position.y - ${bank} * smoothstep(0.0, 2.0, -arc) * min(position.x * position.x, 12.0);`,
    )
    shader.fragmentShader = varyings + `
      uniform vec3 mist;
      uniform sampler2D grain;
      uniform float grainStrength;
    ` + shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `outgoingLight *= mix(1.0, texture2D(grain, trailUV).r * 1.16, grainStrength);
      outgoingLight = mix(outgoingLight, mist, 0.27 * haze * haze);
      #include <opaque_fragment>`,
    )
  }
  const props = []
  const paving = ground.geometry

  for (const side of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      const figure = new T.Group(),
        aura = new T.Sprite(glowMaterial(0xffffff))
      scene.add(figure, aura)
      props.push({ figure, aura, side, j, variants: new Map() })
    }
  }
  // Sunlit centre and soft pools of shade at the edges, baked per vertex.
  const trail = paving.getAttribute('color')
  const vertices = paving.getAttribute('position')
  for (let i = 0; i < trail.count; i++) {
    const x = vertices.getX(i),
      z = vertices.getZ(i)
    const value = 0.96 - 0.34 * smooth((Math.abs(x) - 0.65) / 1.75) + 0.07 * Math.sin(x * 3 + z * 4 * Math.PI / stride)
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
    grainStrength.value = zone === 3 ? .42 : 1
    ground.geometry = zone === 3 ? sandGeometry() : paving
    mist.value.set(0xdceeff).lerp(ground.material.color, .45)
    for (const prop of props) {
      prop.aura.material.color.set(styles[zone][3])
      prop.row = null
    }
  }
  // Offset the two patterns so only one verge can be empty at a time.
  const pattern = [1, 0, 2, 0, 1, null, 0, 2]
  function update(t, offset, aspect, bend = 0) {
    setBend(bend)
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
      figure.position.x = x
      place(figure.position, z, -.28)
      figure.rotation.y = -side * 0.32 + (row % 3 - 1) * .18
      const size = .84 + .06 * side + .04 * (row % 3 - 1)
      figure.scale.setScalar(size)
      // The central crystal tip spans y = 1.369 … 1.852 in art/collection.py.
      const jewel = prop.id === 'obelisk'
      if (jewel) figure.localToWorld(aura.position.set(0, 1.687, .17))
      else if (crystal) figure.localToWorld(aura.position.set(0, 1.56, .15))
      else aura.position.set(x, figure.position.y + size * (prop.id === 'lamp' ? 1.93 : 1.27), figure.position.z + .22)
      const diameter = crystal ? .72 : jewel ? .92 : 1.3
      aura.scale.setScalar(size * (diameter + 0.14 * Math.sin(t * 5 + j * 2 + side)))
    }
  }
  return { setZone, crest, place, update, connect, refresh, landmarks }
}

// Let the painting expand ahead of the camera so it always covers the horizon.
export function departure(seconds) {
  const stepTime = .4, stepDistance = 2.4, riseTime = 1.63
  const step = smooth(seconds / stepTime)
  const elapsed = Math.min(seconds - stepTime, riseTime)
  // Ease into a steady pace so the road keeps moving as the camera rises.
  const speed = (stride - stepDistance) / riseTime
  const distance = step * (stepDistance + speed * elapsed)
  return {
    offset: distance,
    approach: distance,
    bob: Math.sin(step * Math.PI * 2),
    rise: smooth(elapsed / riseTime),
    zoom: smooth(elapsed / 1.25),
    fade: 1,
  }
}

// Hold the vista until the player leaves. The descent is independent of
// reading time, including taps made before the camera has finished rising.
export function journey(seconds, chapter, step, exit = 0) {
  const p = clamp(seconds / (chapter ? 3.65 : 0.94))
  const descent = smooth(exit)
  const lift = chapter ? (.84 + .16 * smooth(p * 3)) * (1 - descent) : 0
  const forward = smooth(p)
  const beat = forward * Math.PI * (chapter ? 6 : 3)
  // One gentle pulse per stride, with zero velocity at both endpoints.
  const bend = chapter ? 0 : Math.sin(Math.PI * p) ** 2
  const motion = chapter ? lift * .58 : .45 * bend
  return {
    lift,
    bend,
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
