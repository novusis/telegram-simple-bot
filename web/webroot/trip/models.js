import * as T from './vendor/three.module.min.js'

// Build each rigid piece once, baking transforms and vertex colors into a single draw call.
const bud = new T.SphereGeometry(0.5, 6, 4)
const ball = new T.SphereGeometry(0.5, 16, 11)
const block = new T.BoxGeometry()
const gem = new T.IcosahedronGeometry(0.5, 0)
const barrel = new T.CylinderGeometry(0.5, 0.5, 1, 24)
const cone = new T.ConeGeometry(0.5, 1, 12)
const gold = 0xffac14, sun = 0xffec72, bone = 0xffedc3, bark = 0x78371c, mint = 0x20ecc5
const sides = [-1, 1]
const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.09 })
const cache = new Map()
let parts
function add(shape, color, x, y, z, w, h = w, d = w, rx = 0, ry = 0, rz = 0) {
  const geo = shape.index ? shape.toNonIndexed() : shape.clone()
  geo.scale(w, h, d)
  geo.applyMatrix4(new T.Matrix4().makeRotationFromEuler(new T.Euler(rx, ry, rz)))
  geo.translate(x, y, z)
  const c = new T.Color(color)
  for (const key of ['position', 'normal']) {
    const arr = geo.attributes[key].array
    for (let i = 0; i < arr.length; i++) parts[key].push(arr[i])
  }
  for (let i = 0; i < geo.attributes.position.count; i++) parts.color.push(c.r, c.g, c.b)
}
function sculpt(points, color, axis, squash = 1) {
  const centers = points.map(([x, y, z]) => new T.Vector3(x, y, z))
  const positions = [],
    indices = []
  const segments = 12
  let normal = new T.Vector3(...axis)
  for (let i = 0; i < points.length; i++) {
    const tangent = centers[Math.min(i + 1, points.length - 1)]
      .clone()
      .sub(centers[Math.max(i - 1, 0)])
      .normalize()
    const cross = new T.Vector3().crossVectors(tangent, normal).normalize()
    normal.crossVectors(cross, tangent)
    const radius = points[i][3]
    for (let j = 0; j < segments; j++) {
      const angle = (j * 2 * Math.PI) / segments
      const v = centers[i]
        .clone()
        .addScaledVector(normal, radius * Math.cos(angle))
        .addScaledVector(cross, radius * squash * Math.sin(angle))
      positions.push(v.x, v.y, v.z)
      if (i) {
        const a = (i - 1) * segments + j,
          b = (i - 1) * segments + ((j + 1) % segments)
        indices.push(a, b, a + segments, b, b + segments, a + segments)
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  add(geo, color, 0, 0, 0, 1)
}

function bracer() {
  sculpt(
    [
      [0, -6, 0, 0.32],
      [0, -1.6, 0, 0.314],
      [0, -1.36, 0, 0.308],
      [0, -1.31, 0, 0.323],
      [0, -1.24, 0, 0.29],
      [0, -1.12, 0, 0.309],
      [0, -0.88, 0, 0.283],
      [0, -0.8, 0, 0.262],
      [0, -0.72, 0, 0.289],
      [0, -0.67, 0, 0.26],
      [0, -0.55, 0, 0.214],
      [0, -0.49, 0, 0.235],
      [0, -0.1, 0, 0.18],
    ],
    0x14635a,
    [1, 0, 0],
  )
  sculpt(
    [
      [0, -0.57, 0, 0.24],
      [0, -0.51, 0, 0.253],
      [0, -0.2, 0, 0.21],
      [0, -0.04, 0, 0.196],
      [0, 0, 0, 0.154],
    ],
    bark,
    [1, 0, 0],
  )
  for (const y of [-1.01, -0.89]) {
    add(barrel, 0x40222b, 0, y, 0, 0.606, 0.098, 0.606)
    add(barrel, 0xa76133, 0, y, 0, 0.61, 0.064, 0.61)
  }
  for (const [y, d] of [
    [-0.49, 0.513],
    [-0.16, 0.437],
    [-0.065, 0.421],
  ]) {
    add(barrel, 0x401d21, 0, y, 0, d, 0.078, d)
    add(barrel, gold, 0, y + 0.024, 0, d + 0.01, 0.024, d + 0.01)
  }
  add(ball, gold, 0, -0.31, 0.225, 0.192, 0.223, 0.059, -0.1)
  add(gem, mint, 0, -0.31, 0.26, 0.144, 0.183, 0.07)
  for (const s of sides) add(bud, gold, s * 0.139, -0.31, 0.183, 0.043)
}
// Clipped corners with a shallow bevel keep the road readable at grazing angles.
function paving(cut) {
  const profile = new T.Shape([
    [-0.46 + cut, -0.45], [0.38, -0.45], [0.46, -0.37], [0.46, 0.45 - cut],
    [0.46 - cut, 0.45], [-0.39, 0.45], [-0.46, 0.38], [-0.46, -0.45 + cut],
  ].map(([x, y]) => new T.Vector2(x, y)))
  const stone = new T.ExtrudeGeometry(profile, {
    depth: 0.12, bevelSegments: 1, bevelSize: 0.035, bevelThickness: 0.028,
  })
  stone.rotateX(-Math.PI / 2)
  stone.center()
  return stone
}

function trail() {
  const stones = [paving(0.054), paving(0.095), paving(0.147)]
  add(block, 0x574336, 0, -0.562, -5.0, 8, 0.26, 20)
  for (let i = 0; i < 22; i++) {
    for (let j = -3; j <= 3; j++) {
      const n = Math.abs(Math.sin((i % 8) * 127 + j * 27))
      add(
        stones[Math.floor(n * 2.99)],
        [0xcaa981, 0xe4c29c, 0xd3af8c][((i % 8) + j + 3) % 3],
        j * 1.08 + 0.317 * (i % 2),
        -0.38 - n * 0.031,
        4 - i * 0.94,
        1.074,
        1,
        0.955,
        0,
        n * 0.029,
      )
      if (n > 0.79) {
        const x = j * 1.08 + 0.317 * (i % 2) - 0.341
        const z = 4.278 - i * 0.94
        add(gem, 0xb99673, x, -0.293 - n * 0.031, z, 0.139, 0.012, 0.076)
        add(gem, 0xebcaa8, x + 0.127, -0.293 - n * 0.031, z - 0.063, 0.074, 0.013, 0.055)
      }
    }
    for (const s of sides) {
      const x = s * (2.7 + Math.sin(i % 8) * 0.44),
        z = 4 - i * 0.94
      add(gem, 0x6c8539, x, -0.32, z, 2.1, 0.67, 1.8)
      for (let j = 0; j < 7; j++) {
        const r = Math.sin((i % 8) * 17 + j)
        add(
          cone,
          j % 2 ? 0x90be33 : 0x41863d,
          x + r * 0.48,
          0.03,
          z + j * 0.089,
          0.18,
          0.43 + r * 0.25,
          0.17,
          0,
          0,
          r * 0.62,
        )
        if (j % 3 === 0) {
          const px = x + r * 0.48, pz = z + j * 0.089
          for (let k = 0; k < 5; k++) {
            const a = k * Math.PI * 0.4
            add(bud, j === 0 ? 0xff8834 : bone, px + 0.071 * Math.cos(a), 0.16 + 0.071 * Math.sin(a), pz, 0.093)
          }
          add(bud, sun, px, 0.16, pz + 0.027, 0.102)
        }
      }
    }
  }
}
export function model(id) {
  if (!cache.has(id)) {
    parts = { position: [], normal: [], color: [] }
    if (id === 'trail') trail()
    else if (id === 'bracer') bracer()
    else throw new Error('Unknown geometry ' + id)
    const geo = new T.BufferGeometry()
    for (const name in parts) geo.setAttribute(name, new T.Float32BufferAttribute(parts[name], 3))
    cache.set(id, geo)
    parts = null
  }
  return new T.Mesh(cache.get(id), material)
}
