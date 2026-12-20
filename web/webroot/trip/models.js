import * as T from './vendor/three.module.min.js'

// Build each rigid piece once, baking transforms and vertex colors into a single draw call.
const bud = new T.SphereGeometry(0.5, 6, 4)
const ball = new T.SphereGeometry(0.5, 16, 11)
const block = new T.BoxGeometry()
const gem = new T.IcosahedronGeometry(0.5, 0)
const barrel = new T.CylinderGeometry(0.5, 0.5, 1, 24)
const cone = new T.ConeGeometry(0.5, 1, 12)
const hoop = new T.TorusGeometry(0.45, 0.05, 8, 28)
const gold = 0xffac14,
  sun = 0xffec72,
  blue = 0x227fe4,
  ink = 0x251b32,
  bone = 0xffedc3
const bark = 0x78371c,
  leather = 0xa24a21,
  red = 0xef2136,
  mint = 0x20ecc5,
  steel = 0xb2d6ef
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
function shape(points, depth = 0.13) {
  const path = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)))
  return new T.ExtrudeGeometry(path, { depth, bevelSegments: 3, bevelSize: 0.035, bevelThickness: 0.04 })
}
const heart = new T.Shape()
heart.moveTo(0, -0.41)
heart.bezierCurveTo(-0.94, 0.23, -0.3, 0.68, 0, 0.28)
heart.bezierCurveTo(0.3, 0.68, 0.94, 0.23, 0, -0.41)
const heartGeo = new T.ExtrudeGeometry(heart, {
  depth: 0.09,
  bevelSize: 0.095,
  bevelThickness: 0.11,
  bevelSegments: 5,
})
const shield = shape([
  [-0.46, 0.33],
  [0, 0.48],
  [0.46, 0.33],
  [0.38, -0.16],
  [0, -0.53],
  [-0.38, -0.16],
])
const blade = shape(
  [
    [-0.105, 0.08],
    [-0.105, 0.76],
    [0, 0.97],
    [0.105, 0.76],
    [0.105, 0.08],
  ],
  0.06,
)
const axe = shape(
  [
    [-0.06, 0.44],
    [0.12, 0.45],
    [0.23, 0.4],
    [0.36, 0.29],
    [0.43, 0.39],
    [0.465, 0.52],
    [0.46, 0.65],
    [0.41, 0.79],
    [0.22, 0.69],
    [-0.06, 0.65],
  ],
  0.09,
)
const crown = shape(
  [
    [-0.5, 0],
    [-0.5, 0.12],
    [-0.42, 0.25],
    [-0.25, 0.34],
    [0, 0.37],
    [0.25, 0.34],
    [0.42, 0.25],
    [0.5, 0.12],
    [0.5, 0],
  ],
  0.32,
)
const star = shape(
  Array.from({ length: 10 }, (_, i) => {
    const angle = (i * Math.PI) / 5,
      r = i % 2 ? 0.24 : 0.5
    return [r * Math.sin(angle), r * Math.cos(angle)]
  }),
  0.12,
)
const seven = shape(
  [
    [-0.32, 0.44],
    [0.32, 0.44],
    [0.32, 0.3],
    [0.04, -0.44],
    [-0.19, -0.44],
    [0.1, 0.24],
    [-0.32, 0.24],
  ],
  0.06,
)
const sides = [-1, 1]
function bow(held) {
  // The grip is the origin so the same bow fits both the fist and the loot view.
  add(barrel, 0x421b2b, 0, 0, 0, 0.144, 0.43, 0.144)
  for (let i = -2; i <= 2; i++) add(barrel, leather, 0, i * 0.069, 0, 0.15, 0.05, 0.15, 0, 0, -0.14)
  const rest = held ? 0.285 : 0.09
  const nock = [-0.65, rest, 0.082, 0.012]
  for (const s of sides) {
    const limb = [
      [0, 0.15 * s, 0, 0.085],
      [0.012, 0.26 * s, 0, 0.082],
      [-0.014, 0.36 * s, 0, 0.068],
      [-0.09, 0.46 * s, 0, 0.062],
      [-0.2, 0.555 * s, 0, 0.052],
      [-0.345, 0.615 * s, 0, 0.042],
      [-0.42, 0.675 * s, 0, 0.038],
      [-0.44, 0.75 * s, 0, 0.032],
      [-0.423, 0.816 * s, 0, 0.004],
    ]
    sculpt(limb, 0x9d421c, [0, 0, 1])
    sculpt(
      limb.map(([x, y, z, r]) => [x, y, z + r * 0.85, r * 0.24]),
      gold,
      [0, 0, 1],
    )
    add(barrel, gold, 0, s * 0.195, 0, 0.19, 0.064, 0.19)
    add(barrel, 0x166577, 0, s * 0.26, 0, 0.173, 0.07, 0.173)
    add(gem, mint, 0, s * 0.26, 0.085, 0.078, 0.092, 0.04)
    add(ball, gold, -0.44, s * 0.748, 0, 0.091, 0.112, 0.089)
    sculpt([[-0.44, s * 0.748, 0, 0.012], nock], bone, [0, 0, 1])
  }
  if (!held) arrow(rest)
}
function arrow(rest) {
  for (const s of sides) {
    add(ball, red, -0.542, rest + s * 0.037, 0.082, 0.238, 0.067, 0.042, 0, 0, -s * 0.29)
  }
  add(barrel, 0xffcd61, -0.048, rest, 0.082, 0.043, 1.24, 0.043, 0, 0, -Math.PI / 2)
  add(barrel, ink, 0.489, rest, 0.082, 0.07, 0.091, 0.07, 0, 0, -Math.PI / 2)
  add(cone, steel, 0.623, rest, 0.082, 0.202, 0.243, 0.115, 0, 0, -Math.PI / 2)
}
function weapon(id) {
  if (id === 'item_bow' || id === 'item_bow_held') return bow(id === 'item_bow_held')
  add(barrel, bark, 0, -0.16, 0, 0.15, 0.46, 0.15)
  add(ball, gold, 0, -0.38, 0, 0.22)
  for (let i = 0; i < 4; i++) add(barrel, leather, 0, -0.28 + i * 0.08, 0, 0.16, 0.046, 0.16)
  if (id === 'item_woodcutters_ax') {
    add(barrel, leather, 0, 0.45, 0, 0.154, 0.55, 0.154)
    add(axe, 0xcaf6ff, 0, 0, -0.045, 1)
    add(axe, 0x305589, 0, 0.078, -0.063, 0.79, 0.86, 1.4)
    add(block, 0x253553, 0, 0.55, 0, 0.21, 0.24, 0.245)
    for (const y of [0.405, 0.695]) add(barrel, gold, 0, y, 0, 0.285, 0.06, 0.285)
    for (const z of sides) {
      add(ball, gold, 0, 0.55, z * 0.123, 0.16, 0.16, 0.048)
      add(gem, mint, 0, 0.55, z * 0.15, 0.113, 0.13, 0.064)
    }
    for (let i = 0; i < 3; i++) add(barrel, 0x572038, 0, 0.22 + i * 0.054, 0, 0.168, 0.036, 0.168)
  } else {
    add(blade, steel, 0, 0, -0.03, 1)
    add(block, gold, 0, 0.07, 0, 0.61, 0.12, 0.17)
    add(gem, mint, 0, 0.08, 0.1, 0.2)
  }
}
function monster(id) {
  const skull = id === 'enemy',
    ghost = id === 'enemy_ghost_boss',
    croc = id === 'enemy_crocodile'
  const skin = skull ? bone : ghost ? 0x7aeaff : croc ? 0x6cbd28 : 0xef3426
  add(ball, ghost ? 0x4abfee : skull ? 0x453350 : skin, 0, 0.32, 0, 0.62, 0.69, 0.48)
  add(ball, skin, 0, 0.82, 0, 1.07, 0.89, 0.83)
  if (skull) {
    add(ball, red, 0, 1.12, -0.02, 1.04, 0.44, 0.83)
    add(ball, 0x99132b, 0, 1, 0.02, 1.1, 0.16, 0.86)
    add(ball, red, 0.51, 1.09, 0, 0.29)
    add(ball, red, 0.66, 0.99, -0.1, 0.34, 0.18, 0.13, 0, 0, -0.7)
    for (let j = 0; j < 3; j++) add(ball, bone, 0, 0.22 + 0.105 * j, 0.04, 0.51, 0.065, 0.54)
    add(cone, ink, 0, 0.61, 0.391, 0.115, 0.14, 0.08)
    add(ball, bone, 0, 0.51, 0.19, 0.62, 0.23, 0.42)
  }
  if (croc) add(ball, skin, 0, 0.59, 0.34, 1, 0.44, 0.74)
  for (const s of sides) {
    if (!skull && !ghost && !croc) add(cone, bone, s * 0.4, 1.22, 0, 0.29, 0.49, 0.27, 0, 0, -0.49 * s)
    add(ball, ink, s * 0.214, 0.824, 0.36, 0.356, 0.345, 0.146)
    add(ball, ghost ? mint : gold, s * 0.2, 0.81, 0.429, 0.12, 0.149, 0.056)
    add(ball, 0xffffff, s * 0.18, 0.855, 0.456, 0.046)
    add(ball, skull ? bone : ink, s * 0.216, 0.986, 0.39, 0.42, 0.12, 0.145, 0, 0, s * 0.31)
    if (!ghost) add(ball, bark, s * 0.2, 0.075, 0.06, 0.35, 0.21, 0.49)
    add(ball, skin, s * 0.38, 0.36, 0.1, 0.245, 0.38, 0.25, 0, 0, s * 0.65)
    add(ball, skin, s * 0.48, 0.25, 0.18, 0.28)
    if (croc) add(ball, ink, s * 0.19, 0.66, 0.66, 0.08)
    for (let i = 0; i < 2; i++) {
      add(cone, bone, s * (0.063 + 0.14 * i), 0.485, croc ? 0.634 : 0.39, 0.119, 0.177, 0.086, Math.PI)
    }
  }
}
function landmark(id) {
  if (id === 'lamp') {
    add(barrel, bark, 0, 0.83, 0, 0.144, 1.66, 0.144)
    add(barrel, 0x343554, 0, 0.25, 0, 0.32, 0.5, 0.32)
    for (const y of [0.48, 1.59, 2.23]) add(barrel, gold, 0, y, 0, 0.32, 0.085, 0.32)
    add(barrel, ink, 0, 1.65, 0, 0.56, 0.125, 0.56)
    add(barrel, 0xffdb69, 0, 1.94, 0, 0.4, 0.55, 0.4)
    for (const s of sides)
      for (const d of sides) add(block, 0x442640, s * 0.157, 1.94, d * 0.157, 0.04, 0.55, 0.04)
    add(cone, 0x246d78, 0, 2.36, 0, 0.73, 0.43, 0.73)
    add(gem, gold, 0, 2.62, 0, 0.17, 0.24, 0.17)
  } else if (id === 'obelisk') {
    add(block, 0x413b57, 0, 0.79, 0, 0.55, 1.58, 0.55)
    for (const y of [0.2, 1.56]) add(block, 0xc7873f, 0, y, 0, 0.72, 0.17, 0.72)
    add(cone, 0xffca4b, 0, 1.83, 0, 0.69, 0.45, 0.69)
    add(gem, mint, 0, 1.16, 0.28, 0.42, 0.72, 0.14)
  } else if (id === 'fungus') {
    for (const s of [-1, 0, 1]) {
      const h = s === 0 ? 1.4 : 0.7
      add(barrel, 0x92aade, s * 0.39, h / 2, 0, 0.19, h, 0.19, 0, 0, -s * 0.24)
      add(ball, 0x16bfb5, s * 0.47, h, 0, h * 0.96, h * 0.49, h * 0.96)
      add(ball, 0xb6fff5, s * 0.47, h - 0.12, 0.01, h * 0.91, 0.094, h * 0.91)
    }
  } else {
    for (const s of [-1, 0, 1]) {
      const h = s === 0 ? 2.22 : 1.16
      add(gem, 0x66cafa, s * 0.31, h * 0.39, 0, 0.66, h, 0.55, 0, 0.4, -s * 0.45)
      add(gem, 0xf2fbff, s * 0.34, h * 0.45, 0.13, 0.27, h * 0.69, 0.34, 0, 0.4, -s * 0.45)
    }
  }
}

// Sweep tapered rings along each joint chain. The finished hand is baked once.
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

function fist(gripping) {
  const skin = 0xe5955d,
    glove = 0x69321e
  // The handle passes through the local Y axis. The wrist joins behind it.
  sculpt(
    [
      [0.04, -0.1, 0.28, 0.145],
      [0.045, -0.07, 0.21, 0.185],
      [0.045, -0.015, 0.145, 0.223],
      [0.08, 0.01, 0.075, 0.235],
      [0.115, 0.015, -0.055, 0.219],
      [0.12, 0.01, -0.117, 0.146],
      [0.12, 0, -0.145, 0.002],
    ],
    glove,
    [0, 1, 0],
    0.77,
  )
  for (let i = 0; i < 4; i++) {
    const y = 0.176 - i * 0.115
    const r = [0.065, 0.068, 0.062, 0.054][i]
    const end = gripping ? -0.135 : -0.089
    const z = i === 3 ? 0.033 : 0
    sculpt(
      [
        [0.127, y, 0.07, 0.002],
        [0.16, y, 0.049, r * 0.8],
        [0.183, y, -0.045, r * 1.07],
        [0.147, y, -0.12 + z, r * 1.12],
        [0.092, y, -0.155 + z, r],
      ],
      0x8b4628,
      [0, 1, 0],
      1.12,
    )
    sculpt(
      [
        [0.117, y, -0.148 + z, r],
        [0.046, y, -0.161 + z, r * 0.94],
        [-0.042, y, -0.155 + z, r * 1.03],
        [end + 0.01, y, -0.12 + z, r * 0.93],
        [end - 0.021, y, -0.063 + z, r * 0.96],
        [end, y, 0.017 + z, r * 0.85],
        [end + 0.025, y, 0.048 + z, r * 0.66],
        [end + 0.043, y, 0.061 + z, 0.002],
      ],
      skin,
      [0, 1, 0],
      1.15,
    )
  }
  sculpt(
    [
      [0.027, -0.051, 0.205, 0.077],
      [-0.065, 0.008, 0.177, 0.103],
      [-0.128, 0.107, 0.13, 0.092],
      [-0.175, 0.159, 0.06, 0.079],
    ],
    leather,
    [0, 1, 0],
  )
  sculpt(
    [
      [-0.165, 0.15, 0.084, 0.078],
      [-0.198, 0.154, 0.018, 0.077],
      [-0.215, 0.125, -0.03, 0.071],
      [-0.223, 0.061, -0.066, 0.065],
      [-0.22, 0.008, -0.084, 0.057],
      [-0.21, -0.025, -0.09, 0.003],
    ],
    0xf1aa73,
    [1, 0, 0],
  )
  add(ball, 0xffc59e, -0.267, 0.045, -0.049, 0.027, 0.084, 0.067, 0.45, -0.48)
  // Reinforced seams on the back of the glove.
  for (const y of [-0.088, 0.022, 0.13]) add(ball, 0x9b5229, 0.208, y, 0.067, 0.047, 0.034, 0.21, 0, -0.29)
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

function make(id) {
  if (id === 'arrow') return arrow(0.285)
  if (id === 'hand' || id === 'grip') return fist(id === 'grip')
  if (id === 'bracer') return bracer()
  if (['lamp', 'obelisk', 'fungus', 'crystal'].includes(id)) return landmark(id)
  if (id.startsWith('enemy')) return monster(id)
  if (id.startsWith('item_')) return weapon(id)
  if (id === 'live') {
    add(heartGeo, red, 0, 0, 0, 0.92)
    add(ball, 0xffb2a3, -0.25, 0.24, 0.19, 0.21, 0.094, 0.035, 0, 0, 0.42)
  } else if (id === 'chest') {
    // Open oak chest, brass bands, lock and stacks of coins.
    add(block, bark, 0, -0.14, 0, 1.24, 0.62, 0.79)
    for (let i = 0; i < 3; i++)
      add(block, leather, 0, -0.34 + i * 0.18, 0.4, 1.21, 0.16, 0.025)
    add(block, bark, 0, 0.39, -0.46, 1.26, 0.64, 0.17, -0.32)
    add(block, 0x632338, 0, 0.4, -0.37, 1.09, 0.46, 0.035, -0.32)
    add(block, gold, 0, 0.7, -0.56, 1.31, 0.08, 0.22, -0.32)
    for (const side of sides) {
      add(block, gold, side * 0.46, -0.14, 0, 0.125, 0.65, 0.86)
      add(block, gold, side * 0.46, 0.39, -0.46, 0.125, 0.66, 0.23, -0.32)
      for (const y of [-0.41, 0.12]) {
        add(block, gold, 0, y, 0, 1.31, 0.08, 0.85)
        add(ball, sun, side * 0.46, y, 0.435, 0.062)
      }
    }
    add(block, sun, 0, 0.025, 0.45, 0.28, 0.28, 0.08)
    add(ball, ink, 0, 0.06, 0.5, 0.105, 0.105, 0.03)
    add(block, ink, 0, -0.004, 0.5, 0.044, 0.11, 0.029)
    for (let i = -2; i <= 2; i++) {
      for (let j = 0; j < 4 - Math.abs(i); j++)
        add(barrel, j % 2 ? sun : gold, i * 0.217, 0.19 + j * 0.061, -0.1, 0.24, 0.065, 0.24)
      add(barrel, i % 2 ? gold : sun, i * 0.22, 0.22, 0.18, 0.26, 0.065, 0.26, 0.6, 0, i * 0.28)
    }
  } else if (id === 'coin') {
    add(barrel, gold, 0, 0, 0, 1.04, 0.2, 1.04, Math.PI / 2)
    add(hoop, sun, 0, 0, 0.103, 1.02)
    add(ball, 0xff8a04, 0, 0, 0.09, 0.79, 0.79, 0.065)
    add(gem, sun, 0, 0, 0.146, 0.6, 0.78, 0.14)
  } else if (id === 'armor') {
    add(shield, 0xc4e7ff, 0, 0, -0.07, 1)
    add(shield, blue, 0, 0, 0.05, 0.81)
  } else if (id === 'shop' || id === 'items_shop') {
    add(block, leather, 0, 0.23, 0, 1.12, 0.51, 0.69)
    for (const s of sides) add(barrel, bark, s * 0.46, 0.61, 0, 0.09, 0.9, 0.09)
    for (let i = -3; i <= 3; i++) {
      const color = i % 2 ? (id === 'shop' ? red : blue) : bone
      add(block, color, i * 0.18, 1, 0, 0.182, 0.16, 0.94, 0.25)
      add(ball, color, i * 0.18, 0.87, 0.45, 0.2, 0.28, 0.14)
    }
    add(block, gold, 0, 0.49, 0, 1.22, 0.073, 0.82)
    for (const s of sides) {
      add(block, bark, s * 0.492, 0.234, 0.35, 0.071, 0.46, 0.055)
      add(ball, gold, s * 0.492, 0.325, 0.38, 0.064)
    }
    add(block, bark, 0, 0.066, 0.347, 1.16, 0.093, 0.071)
    if (id === 'shop') {
      for (let i = -1; i <= 1; i++) add(ball, i ? red : 0x75c52b, i * 0.28, 0.623, 0.17, 0.27)
      add(heartGeo, red, 0, 0.26, 0.393, 0.33)
    } else {
      add(shield, gold, 0, 0.347, 0.362, 0.58)
      add(shield, blue, 0, 0.347, 0.428, 0.444)
      add(gem, mint, 0, 0.347, 0.523, 0.223, 0.26, 0.13)
    }
  } else if (id === 'slot_machine') {
    const wine = 0x850d3b
    // Tilt the entire front towards the player's elevated viewpoint.
    add(block, wine, 0, 0.46, 0, 1.08, 0.88, 0.55)
    add(block, red, 0, 0.47, 0.03, 1.04, 0.85, 0.56)
    add(block, gold, 0, 0.1, 0, 1.15, 0.115, 0.73)
    add(block, ink, 0, 0.045, 0, 1.1, 0.08, 0.68)
    add(crown, gold, 0, 0.875, -0.27, 1, 1, 1.65)
    add(crown, wine, 0, 0.885, 0.2, 0.88, 0.83, 0.42)
    add(crown, red, 0, 0.89, 0.3, 0.78, 0.72, 0.25)
    add(star, gold, 0, 1.055, 0.416, 0.313)
    add(star, sun, 0, 1.065, 0.47, 0.221)
    add(block, gold, 0, 0.858, 0.025, 1.14, 0.078, 0.695)
    add(block, ink, 0, 0.585, 0.317, 1.02, 0.465, 0.08)
    for (let i = -1; i <= 1; i++) {
      const x = i * 0.303
      add(barrel, bone, x, 0.585, 0.309, 0.405, 0.279, 0.405, 0, 0, Math.PI / 2)
      add(seven, wine, x, 0.57, 0.516, 0.304)
      add(seven, red, x, 0.583, 0.538, 0.257)
    }
    for (const side of sides) {
      add(star, sun, side * 0.28, 1.02, 0.416, 0.135)
      add(block, gold, side * 0.508, 0.58, 0.337, 0.08, 0.47, 0.1)
      for (let j = 0; j < 4; j++) add(bud, 0xfffac1, side * 0.508, 0.414 + j * 0.11, 0.4, 0.075)
      add(ball, sun, side * 0.448, 0.255, 0.331, 0.098)
    }
    add(block, ink, 0, 0.25, 0.316, 0.68, 0.124, 0.06)
    add(block, gold, 0, 0.171, 0.421, 0.77, 0.061, 0.265)
    for (let i = -1; i <= 1; i++)
      add(barrel, sun, 0.163 * i, 0.217, 0.44, 0.157, 0.038, 0.157, 0, 0, i * 0.16)
    add(barrel, gold, 0.588, 0.38, 0, 0.181, 0.152, 0.181, 0, 0, Math.PI / 2)
    add(barrel, steel, 0.665, 0.69, 0, 0.069, 0.644, 0.069)
    add(ball, red, 0.665, 1.01, 0, 0.239)
    add(ball, bone, 0.627, 1.061, 0.091, 0.052)
  } else if (id === 'trail') {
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
}
export function model(id) {
  if (!cache.has(id)) {
    parts = { position: [], normal: [], color: [] }
    make(id)
    const geo = new T.BufferGeometry()
    for (const name in parts) geo.setAttribute(name, new T.Float32BufferAttribute(parts[name], 3))
    cache.set(id, geo)
    parts = null
  }
  return new T.Mesh(cache.get(id), material)
}
