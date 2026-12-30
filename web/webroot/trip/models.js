import * as T from './vendor/three.module.min.js'

// Build each rigid piece once, baking transforms and vertex colors into a single draw call.
const bud = new T.SphereGeometry(0.5, 6, 4)
const ball = new T.SphereGeometry(0.5, 16, 11)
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
  for (const key of ['position', 'normal']) {
    const arr = geo.attributes[key].array
    for (let i = 0; i < arr.length; i++) parts[key].push(arr[i])
  }
  if (geo.attributes.color) {
    for (const value of geo.attributes.color.array) parts.color.push(value)
  } else {
    const c = new T.Color(color)
    for (let i = 0; i < geo.attributes.position.count; i++) parts.color.push(c.r, c.g, c.b)
  }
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

// Paint one tile at startup. Use bind-space coordinates so wear follows the joints.
function leatherGrain() {
  const canvas = document.createElement('canvas')
  const size = canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#aaa'
  ctx.fillRect(0, 0, size, size)
  let seed = 719
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  // Broad patches of dye, short dry brush strokes and hairline scratches.
  for (const [count, length, width, opacity] of [
    [800, 42, 14, .14], [3100, 13, 3, .22], [7500, 3, 1.6, .29], [75, 19, .75, .38],
  ]) {
    for (let i = 0; i < count; i++) {
      const x = random() * size, y = random() * size
      const dx = length * (.2 + random()), dy = dx * (random() - .65)
      ctx.fillStyle = random() < .46 ? '#391d13' : '#fff9ea'
      ctx.globalAlpha = opacity * (.4 + random())
      const h = width * (.25 + random())
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + dx * .32, y + dy * .32 - h * .5)
      ctx.lineTo(x + dx, y + dy)
      ctx.lineTo(x + dx * .64, y + dy * .64 + h * .5)
      ctx.fill()
    }
  }
  const grain = new T.CanvasTexture(canvas)
  grain.wrapS = grain.wrapT = T.RepeatWrapping
  return grain
}

const leather = new T.MeshStandardMaterial({ vertexColors: true, roughness: .59 })
leather.onBeforeCompile = shader => {
  // A warm key and a cool edge in camera space, isolated to the first-person rig.
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
    vec3 eye = normalize(vViewPosition);
    float grazing = 1.0 - clamp(dot(normal, eye), 0.0, 1.0);
    float amber = max(dot(normal, normalize(vec3(-.78, .86, -.28))), 0.0);
    float sky = max(dot(normal, normalize(vec3(.86, .52, -.37))), 0.0);
    float fold = smoothstep(-.54, .62, normal.y - .35*normal.x);
    outgoingLight *= mix(vec3(.38,.32,.42), vec3(1.24,1.02,.88), fold);
    outgoingLight += diffuseColor.rgb * vec3(1.8,.97,.25) * amber * amber;
    float edge = grazing*grazing;
    outgoingLight += edge * (vec3(1.0,.38,.07)*amber*amber + vec3(.18,.34,.88)*sky*sky);
    #include <opaque_fragment>
  `)
}

export function dressArm(mesh) {
  if (!mesh.isMesh) return
  if (mesh.material.map) {
    // Keep the painted Unity atlas and its UVs on the integrated glove.
    mesh.material.onBeforeCompile = leather.onBeforeCompile
    mesh.material.roughness = .65
    mesh.frustumCulled = false
    return
  }
  if (!leather.map) {
    leather.map = leatherGrain()
    leather.color.setScalar(1.65)
  }
  const geo = mesh.geometry
  if (!geo.hasAttribute('uv')) {
    const p = geo.attributes.position
    const uv = new T.BufferAttribute(new Float32Array(p.count * 2), 2)
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, (p.getX(i) + .72*p.getZ(i))*1.04, (p.getY(i) - .57*p.getZ(i))*1.04)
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
  profile([[-.89, .246], [-.72, .235], [-.53, .209], [-.43, .209], [-.31, .172], [-.13, .161]], 0xe76918)
  for (let i = 0; i < 13; i++) {
    const a = i * 2 * Math.PI / 13
    const x = Math.sin(a), z = Math.cos(a)
    const y = -.55 + .035 * Math.sin(i * 4)
    sculpt([
      [.15*x, y+.18, .15*z, .018], [.166*x, y, .166*z, .055],
      [.203*x, y-.114, .203*z, .039], [.252*x, y-.19, .252*z, .002],
    ], i % 3 === 0 ? 0xf47a1c : 0xe76918, [z, 0, -x], .66)
  }
  // Recessed liner and rolled, burnished edges.
  profile([[-.49, .168], [-.465, .258], [-.43, .258], [-.26, .239],
    [-.15, .225], [-.098, .209], [-.05, .193], [.055, .15]], 0x38191a)
  profile([[-.466,.25], [-.448,.263], [-.385,.257], [-.26,.24],
    [-.17,.234], [-.12,.242], [-.09,.221]], 0x733623)
  profile([[-.47,.254], [-.46,.269], [-.449,.269], [-.443,.262]], 0xb06432)
  profile([[-.188,.233], [-.172,.242], [-.157,.24]], 0x371616)
  profile([[-.159,.238], [-.15,.247], [-.104,.251], [-.082,.223]], 0x8d482a)
  profile([[-.108,.249], [-.103,.252], [-.097,.249]], 0xce8041)
  // Raised saddle stitches run through a dark groove.
  profile([[-.159,.244], [-.145,.25], [-.123,.25]], 0x3a1c16)
  for (let i = 0; i < 28; i++) {
    const a = i * Math.PI / 14
    const x = Math.sin(a), z = Math.cos(a)
    add(ball, 0x2e1513, .249*x, -.14, .249*z, .055, .029, .016, 0, a)
    add(ball, 0xbd7541, .254*x, -.14, .254*z, .049, .014, .014, 0, a, -.13)
  }
  // Riveted strap.
  profile([[-.428,.255], [-.413,.277], [-.284,.258], [-.267,.241]], 0x30151a)
  profile([[-.412,.275], [-.4,.282], [-.296,.268], [-.284,.258]], 0x743c2b)
  profile([[-.41,.277], [-.401,.284], [-.393,.282]], 0xcb8747)
  profile([[-.303,.267], [-.296,.271], [-.287,.263]], 0xc17a39)
  for (let i = 0; i < 7; i++) {
    const a = i * 2 * Math.PI / 7
    const x = Math.sin(a), z = Math.cos(a)
    add(ball, 0x311518, .273*x, -.35, .273*z, .106, .106, .029, 0, a)
    add(ball, 0x98491c, .283*x, -.35, .283*z, .089, .089, .042, 0, a)
    add(ball, 0xf6b448, .295*x, -.343, .295*z, .063, .056, .026, 0, a)
    add(ball, 0xfff2be, .307*x, -.336, .307*z, .028, .021, .01, 0, a)
  }
}
// Clipped corners with a shallow bevel keep the road readable at grazing angles.
function paving(cut) {
  const profile = new T.Shape([
    [-.46 + cut, -.43], [.06, -.45], [.36, -.432], [.46, -.32],
    [.45, .04], [.46, .45 - cut],
    [.46 - cut, .43], [-.19, .45], [-.38, .419], [-.46, .32],
    [-.445, -.08], [-.46, -.45 + cut],
  ].map(([x, y]) => new T.Vector2(x, y)))
  const stone = new T.ExtrudeGeometry(profile, {
    depth: 0.12, bevelSegments: 1, bevelSize: 0.042, bevelThickness: 0.036,
  })
  stone.rotateX(-Math.PI / 2)
  stone.center()
  return stone
}

// Both surfaces repeat after eight rows. Keep the outer banks simple and
// continuous across the seam, even at the wider chapter camera angle.
const trailRows = 24
function terrain(sand) {
  const cols = sand ? 64 : 32, rows = trailRows * (sand ? 6 : 2)
  const bed = new T.PlaneGeometry(16, trailRows * .94, cols, rows)
  bed.rotateX(-Math.PI / 2)
  const pos = bed.attributes.position
  const color = new T.Color()
  const track = new T.Color(sand ? 0xf3cc8c : 0x574336)
  const bank = new T.Color(sand ? 0xd78f54 : 0x71843d)
  const colors = []
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const phase = Math.PI * 2 * Math.floor(i / (cols + 1)) * trailRows / rows / 8
    const wave = Math.sin(phase * 2 + x * 1.5) + .5 * Math.sin(phase * 3 - x * 2)
    const edge = Math.abs(x + .17 * Math.sin(phase))
    const verge = T.MathUtils.smoothstep(edge, sand ? 1.05 : 1.65, sand ? 2.65 : 2.35)
    const swell = Math.sin(phase * 7 + x * 1.9 + wave * .9)
    const ripple = sand ? ((swell + 1) * .5) ** 3 * (.6 + .25 * wave) : 0
    const y = sand ? -.301 + .025 * ripple : -.432
    pos.setY(i, y + verge * ((sand ? .09 : .21) + wave * .075))
    color.copy(track).lerp(bank, verge).multiplyScalar(.94 + .055 * wave - .23 * ripple)
    colors.push(color.r, color.g, color.b)
  }
  bed.computeVertexNormals()
  bed.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  add(bed, null, 0, 0, 4.7 - trailRows * .94 / 2, 1)
}

function sandTrail() {
  terrain(true)
  for (let i = 0; i < trailRows; i++) {
    const row = i % 8
    for (const side of sides) {
      const x = side * (1.65 + .63 * Math.sin(row * 4 + side))
      const z = 4 - i * .94
      const size = .12 + .06 * Math.cos(row * 2 + side)
      add(gem, 0xbc7244, x, -.273, z, size, size * .65, size * .86)
      add(gem, 0xffda96, x - .16, -.28, z + .07, .081, .057, .062)
      if ((row + side) % 3 === 0) {
        for (let j = 0; j < 5; j++) {
          const dx = .32 * Math.sin(j * 7 + row)
          add(gem, 0xd89e67, x + dx, -.28, z + .18 + .068 * j, .055 + .012 * j, .038, .055)
        }
        add(gem, 0xde935b, side * 2.66, -.19, z, .76, .49, .69)
        add(gem, 0xf7bd7a, side * 2.32, -.19, z + .26, .43, .31, .38)
      }
    }
  }
}

function trail() {
  terrain(false)
  const stones = [paving(0.054), paving(0.095), paving(0.147)]
  for (let i = 0; i < trailRows; i++) {
    const row = i % 8
    const seam = j => (j - .5) * 1.03 + .32 * (row % 2) + .16 * Math.sin(row * 7 + j * 3)
    for (let j = -2; j <= 2; j++) {
      const n = Math.abs(Math.sin(row * 127 + j * 27))
      const x = (seam(j) + seam(j + 1)) / 2
      const z = 4 - i * .94
      const y = -.385 - n * .024
      add(
        stones[Math.floor(n * 2.99)],
        [0xd3b79b, 0xe8cba2, 0xcfb3a8, 0xc2a99d, 0xe5c2a0][(row * 3 + j + 2) % 5],
        x, y, z, seam(j + 1) - seam(j) - .01, 1, .949,
        .015 * Math.cos(j + row), .055 * (n - .5), .015 * Math.sin(j * 5 + row),
      )
      if (n > .79) {
        add(gem, 0xb99673, x - .28, y + .096, z + .278, .139, .012, .076)
        add(gem, 0xebcaa8, x - .153, y + .096, z + .215, .074, .013, .055)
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
// Match the notches, perforation and spin arrow of the ticket in the HUD.
function ticket() {
  const outline = new T.Shape()
  outline.moveTo(-.57, .36)
  outline.lineTo(.57, .36)
  outline.lineTo(.57, .12)
  outline.absarc(.57, 0, .12, Math.PI / 2, 3 * Math.PI / 2)
  outline.lineTo(.57, -.36)
  outline.lineTo(-.57, -.36)
  outline.lineTo(-.57, -.12)
  outline.absarc(-.57, 0, .12, -Math.PI / 2, Math.PI / 2)
  outline.closePath()
  const card = new T.ExtrudeGeometry(outline, {
    depth: .04, bevelSize: .018, bevelThickness: .015, bevelSegments: 1, curveSegments: 6,
  })
  add(card, 0x793011, 0, 0, -.05, 1.08, 1.12, 1.4)
  add(card, 0xffb414, 0, 0, .02, 1)
  add(card, 0xffdd55, 0, 0, .04, .92, .84, 1)
  const ink = 0x601a20
  for (let i = -2; i <= 2; i++) add(bud, ink, .29, i * .125, .098, .045, .07, .02)
  add(new T.TorusGeometry(.18, .037, 6, 28, 5.24), ink, -.102, 0, .103, 1, 1, .55, 0, 0, .31)
  add(cone, ink, .074, .036, .109, .18, .14, .046, 0, 0, Math.PI + .2)
}

export function model(id) {
  if (!cache.has(id)) {
    parts = { position: [], normal: [], color: [] }
    if (id === 'trail') trail()
    else if (id === 'sand') sandTrail()
    else if (id === 'bracer') bracer()
    else if (id === 'ticket') ticket()
    else throw new Error('Unknown geometry ' + id)
    const geo = new T.BufferGeometry()
    for (const name in parts) geo.setAttribute(name, new T.Float32BufferAttribute(parts[name], 3))
    cache.set(id, geo)
    parts = null
  }
  return new T.Mesh(cache.get(id), material)
}
