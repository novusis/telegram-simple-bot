import * as T from './vendor/three.module.min.js'

// Build each rigid piece once, baking transforms and vertex colors into a single draw call.
const bud = new T.SphereGeometry(0.5, 6, 4)
const ball = new T.SphereGeometry(0.5, 16, 11)
const block = new T.BoxGeometry()
const gem = new T.IcosahedronGeometry(0.5, 0)
const cone = new T.ConeGeometry(0.5, 1, 12)
const sun = 0xffec72, bone = 0xffedc3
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
  const segments = 24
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

// Project fine leather grain in bind space so it follows each finger.
const leather = new T.MeshStandardMaterial({ vertexColors: true, roughness: .68 })
export function dressArm(mesh) {
  if (!mesh.isMesh) return
  if (!leather.map) {
    const data = new Uint8Array(128 * 128 * 4)
    for (let i = 0; i < data.length; i += 4) {
      data[i] = data[i+1] = data[i+2] = 136 + Math.random() * 119
      data[i+3] = 255
    }
    const grain = new T.DataTexture(data, 128, 128)
    grain.wrapS = grain.wrapT = T.RepeatWrapping
    grain.generateMipmaps = true
    grain.minFilter = T.LinearMipmapLinearFilter
    grain.magFilter = T.LinearFilter
    grain.needsUpdate = true
    leather.map = grain
    leather.color.setScalar(1.3)
  }
  const geo = mesh.geometry
  if (!geo.hasAttribute('uv')) {
    const p = geo.attributes.position
    const uv = new T.BufferAttribute(new Float32Array(p.count * 2), 2)
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, p.getX(i) + .72 * p.getZ(i), p.getY(i) - .57 * p.getZ(i))
    }
    geo.setAttribute('uv', uv)
  }
  mesh.material = leather
}

function bracer() {
  // The fox's rolled linen shirt, orange forearm and flared leather cuff.
  const profile = (rings, color) => sculpt(rings.map(([y, r]) => [0, y, 0, r]), color, [1, 0, 0])
  profile([[-6, .32], [-1.22, .31], [-1, .27], [-.83, .25]], 0xd79958)
  profile([[-1.11, .29], [-1.07, .33], [-.99, .34], [-.9, .32], [-.86, .29]], 0xffe1a3)
  profile([[-.94, .29], [-.89, .32], [-.79, .32], [-.73, .29], [-.72, .22]], 0xffedc6)
  profile([[-.89, .246], [-.72, .235], [-.53, .209], [-.31, .172], [-.13, .161]], 0xe76918)
  for (let i = 0; i < 13; i++) {
    const a = i * 2 * Math.PI / 13
    const x = Math.sin(a), z = Math.cos(a)
    const y = -.55 + .035 * Math.sin(i * 4)
    sculpt([
      [.15*x, y+.18, .15*z, .018], [.166*x, y, .166*z, .055],
      [.203*x, y-.114, .203*z, .039], [.252*x, y-.19, .252*z, .002],
    ], i % 3 === 0 ? 0xf47a1c : 0xe76918, [z, 0, -x], .66)
  }
  profile([[-.44, .20], [-.43, .251], [-.4, .257], [-.28, .244],
    [-.16, .232], [-.095, .191], [.015, .178], [.075, .145]], 0x623023)
  profile([[-.454, .238], [-.446, .258], [-.431, .261], [-.424, .254]], 0xbc7135)
  profile([[-.427, .25], [-.421, .266], [-.37, .261], [-.363, .25]], 0x85432d)
  profile([[-.371, .258], [-.36, .26], [-.349, .249]], 0x391b19)
  profile([[-.166, .234], [-.149, .244], [-.091, .235], [-.069, .19]], 0x38191a)
  profile([[-.146, .244], [-.137, .25], [-.102, .245], [-.09, .235]], 0x82402a)
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12
    add(ball, 0xc38551, .25*Math.sin(a), -.336, .25*Math.cos(a), .038, .011, .012, 0, a)
  }
  for (let i = 0; i < 8; i++) {
    const a = (i + .5) * Math.PI / 4
    const x = Math.sin(a), z = Math.cos(a)
    add(ball, 0x411d16, .239*x, -.235, .239*z, .103, .103, .031, 0, a)
    add(ball, 0xe19839, .248*x, -.235, .248*z, .081, .081, .042, 0, a)
    add(ball, 0xffdf86, .266*x, -.224, .266*z, .036, .025, .009, 0, a)
  }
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
