import * as T from './vendor/three.module.min.js'

const tau = 2 * Math.PI
const plane = new T.PlaneGeometry(1, 1)
const transparent = { transparent: true, depthWrite: false }
const luminous = { ...transparent, blending: T.AdditiveBlending }

// Paint the four small maps once, on first use. All slots share them.
function texture(size, paint) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const c = canvas.getContext('2d')
  c.translate(size / 2, size / 2)
  paint(c)
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  return map
}

function star(c, x, y, r) {
  c.beginPath()
  for (let i = 0; i < 8; i++) {
    const a = i * tau / 8, d = i % 2 ? r * .25 : r
    c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d * 1.28)
  }
  c.closePath()
  c.fill()
}

function maps() {
  const halo = texture(128, c => {
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 64)
    g.addColorStop(0, '#fff6a2')
    g.addColorStop(.45, '#ffce37ed')
    g.addColorStop(.68, '#ff99186b')
    g.addColorStop(1, '#ff830000')
    c.fillStyle = g
    c.fillRect(-64, -64, 128, 128)
  })
  const spark = texture(64, c => {
    c.shadowBlur = 9
    c.shadowColor = '#ff9c00'
    c.fillStyle = '#ffda45'
    star(c, 0, 0, 21)
    c.fillStyle = '#fffde1'
    star(c, 0, 0, 18)
  })
  const seal = texture(256, c => {
    c.strokeStyle = '#ffcb3f'
    c.fillStyle = '#fffacd'
    c.shadowBlur = 7
    c.shadowColor = '#ff9600'
    c.lineWidth = 3
    function arc(r, a, b) {
      c.beginPath()
      c.arc(0, 0, r, a, b)
      c.stroke()
    }
    arc(110, 0, tau)
    arc(88, 0, tau)
    for (let i = 0; i < 12; i++) {
      const a = i * tau / 12
      arc(99, a + .1, a + .42)
      star(c, 110 * Math.cos(a), 110 * Math.sin(a), 8)
    }
  })
  // Front elevation of the coffer in art/unity-web/treasure.py, centred at the lid seam.
  const lock = texture(256, c => {
    c.shadowColor = '#ff9400'
    c.shadowBlur = 10
    c.strokeStyle = c.fillStyle = '#fff9a0'
    c.lineWidth = 4
    c.beginPath()
    for (const side of [-1, 1]) {
      c.moveTo(side * 46, 0)
      c.lineTo(side * 120, 0)
    }
    c.stroke()
    c.beginPath()
    c.arc(0, 3, 11, 0, tau)
    c.fill()
    c.beginPath()
    c.moveTo(-5, 10)
    c.lineTo(5, 10)
    c.lineTo(10, 32)
    c.lineTo(-10, 32)
    c.fill()
  })
  return { halo, spark, seal, lock }
}

let shared
export function wealthGlow() {
  shared ??= maps()
  const root = new T.Group(), upright = new T.Group()
  root.name = 'Wealth'
  const halo = new T.Mesh(plane, new T.MeshBasicMaterial({ ...transparent, map: shared.halo }))
  const seal = new T.Mesh(plane, new T.MeshBasicMaterial({ ...luminous, map: shared.seal }))
  seal.name = 'WealthSeal'
  const lock = new T.Mesh(plane, new T.MeshBasicMaterial({ ...luminous, map: shared.lock }))
  lock.scale.setScalar(512 / 355)
  lock.position.z = .545
  const glint = new T.SpriteMaterial({ ...luminous, map: shared.spark })
  const pair = [new T.Sprite(glint), new T.Sprite(glint)]
  const points = new T.BufferAttribute(new Float32Array(8 * 3), 3)
  const colors = new T.BufferAttribute(new Float32Array(points.count * 4).fill(1), 4)
  const geometry = new T.BufferGeometry().setAttribute('position', points).setAttribute('color', colors)
  const dust = new T.Points(geometry, new T.PointsMaterial({ ...luminous, map: shared.spark, vertexColors: true }))
  dust.frustumCulled = false
  upright.add(dust, seal)
  root.add(halo, upright, lock, ...pair)

  function update(slot, now, reduced, strength = 1) {
    const { prop, id, opened, shade, i } = slot
    root.visible = strength > 0
    if (!root.visible) return
    if (root.parent !== prop) prop.add(root)
    const chest = id === 'chest'
    const t = reduced ? 0 : now * .001 + i * 1.7
    const pulse = .5 + .5 * Math.sin(t * 2.44)
    const age = now - slot.wealthStart
    const lift = chest ? T.MathUtils.smoothstep(opened, 0, .8) : 0
    // Keep the light parallel to the gold face so it never cuts through a turning coin.
    // The ring and rising dust stay aligned with the road.
    upright.quaternion.copy(prop.quaternion).invert()
    halo.position.set(0, .04 + lift * .09, chest ? -.16 + lift * .34 : -.11)
    halo.scale.set(chest ? 2.62 : 2.18, chest ? 2.54 : 2.08, 1)
    halo.material.opacity = (.74 + .22 * pulse) * strength
    lock.visible = chest && lift < 1
    lock.material.opacity = (1 - lift) * strength
    glint.opacity = strength
    const a = t * 1.12 + .58
    for (let j = 0; j < pair.length; j++) {
      const side = j ? 1 : -1
      if (chest) pair[j].position.set(side * .46, .24 * lift, .5 - .28 * lift)
      else pair[j].position.set(side * .48 * Math.cos(a), side * .48 * Math.sin(a), .145)
      pair[j].scale.setScalar(.33 + side * .09 * Math.sin(t * 3.1))
    }
    dust.visible = !reduced
    if (!reduced) {
      dust.material.opacity = strength
      dust.material.size = .19 * prop.scale.x * slot.group.scale.x
      for (let j = 0; j < points.count; j++) {
        const p = (j * .618 + t * (.34 + .06 * Math.cos(j))) % 1
        const x = (j % 2 ? -1 : 1) * ((chest ? .76 : .58) + .17 * Math.sin(t * 1.5 + j * 8))
        points.setXYZ(j, x, p * 1.46 - .49, Math.sin(j * 4) * .29)
        colors.setW(j, Math.sin(p * Math.PI) ** 2)
      }
      points.needsUpdate = colors.needsUpdate = true
    }
    seal.visible = !reduced && !slot.taken && age < 850
    if (seal.visible) {
      seal.position.set(0, (.14 - prop.position.y) / prop.scale.y, -.14)
      seal.rotation.set(shade.rotation.x, 0, -age * .001)
      seal.scale.setScalar((chest ? 2.1 : 1.85) * (.78 + .22 * T.MathUtils.smoothstep(age, 0, 290)))
      seal.material.opacity = strength * (1 - T.MathUtils.smoothstep(age, 270, 850))
    }
  }
  return { root, update }
}
