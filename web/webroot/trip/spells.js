// Spell art is drawn in CSS pixels on top of the world. Resolve at impact
// so that the confirmed board appears under the fading particles.
export const scrollIds = ['armageddon', 'gold', 'escape', 'freeze']
const colors = { armageddon: '#ff6524', gold: '#ffc02a', escape: '#38ffc1', freeze: '#5fdcff' }
const tau = Math.PI * 2
const unit = n => Math.min(1, Math.max(0, n))
const ease = n => 1 - (1 - unit(n)) ** 3

// A small heat map keeps the flame cost independent of screen pixel density.
// Advect several scales of smooth noise up the plume, then map heat to colour.
function makeFire() {
  const res = 160
  const layer = document.createElement('canvas')
  layer.width = layer.height = res
  const ctx = layer.getContext('2d')
  const image = ctx.createImageData(res, res)
  const pixels = image.data
  const field = Float32Array.from({ length: 65536 }, () => Math.random() - .5)
  function noise(x, y) {
    const i = Math.floor(x), j = Math.floor(y)
    const a = x - i, b = y - j
    const u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b)
    const k = (i + j * 256) & 65535
    const top = field[k] * (1 - u) + field[(k + 1) & 65535] * u
    const bottom = field[(k + 256) & 65535] * (1 - u) + field[(k + 257) & 65535] * u
    return top + (bottom - top) * v
  }
  return function fire(c, x, y, width, height, rotation, time, burst = null) {
    const base = burst === null ? .82 : .58
    for (let row = 0, k = 0; row < res; row++) {
      const h = base - row / res
      const flow = h * 6 - time * 12
      for (let col = 0; col < res; col++, k += 4) {
        const u = col / res - .5
        const swirl = noise(u * 7, flow)
        const v = u + swirl * (.06 + .21 * Math.max(h, 0))
        const grain = noise(v * 19, flow * 2.3) + .45 * noise(v * 43, flow * 5)
        const d = burst !== null
          ? Math.sqrt(v * v + h * h * 1.35) * 2.55
          : Math.sqrt(v * v * 9 + h * h * (h > 0 ? 1.9 : 46))
        const heat = 1 - d + .56 * swirl + .43 * grain - burst * .42
        const edge = unit((.5 - Math.abs(u)) * 12) * unit((.5 - Math.abs(row / res - .5)) * 12)
        pixels[k] = 46 + heat * 640
        pixels[k + 1] = 28 + Math.max(0, heat - .23) * 490
        pixels[k + 2] = 20 + Math.max(0, heat - .53) * 490
        pixels[k + 3] = 255 * unit((heat + .07) * 4) * edge
      }
    }
    ctx.putImageData(image, 0, 0)
    c.save()
    c.translate(x, y)
    c.rotate(rotation)
    c.globalCompositeOperation = 'source-over'
    c.globalAlpha = 1 - burst * burst
    c.drawImage(layer, -width / 2, -height * base, width, height)
    c.restore()
  }
}

export function castEffect(game, spell, targets, sound) {
  const bounds = game.getBoundingClientRect()
  const { width: w, height: h } = bounds
  const size = Math.min(w, h * .66)
  const canvas = document.createElement('canvas')
  canvas.className = 'incantation'
  canvas.setAttribute('aria-hidden', 'true')
  const ratio = Math.min(devicePixelRatio, 2)
  canvas.width = w * ratio
  canvas.height = h * ratio
  const c = canvas.getContext('2d')
  if (!c || !size) return
  c.scale(ratio, ratio)
  const color = colors[spell]
  const points = targets.map(node => {
    const box = node.getBoundingClientRect()
    return [box.left + box.width / 2 - bounds.left, box.top + box.height * .38 - bounds.top]
  })
  const center = [w * .5, h * .55]
  const blast = spell === 'armageddon'
  const fire = blast && makeFire()
  const victims = blast ? points.splice(0) : []
  if (!points.length || spell === 'escape') points.splice(0, points.length, center)
  const impact = spell === 'escape' ? 1080 : 820
  const particles = Array.from({ length: 34 }, (_, i) => ({
    angle: tau * i / 34, speed: .35 + Math.random() * .65, width: .004 + .009 * Math.random(),
  }))
  function halo(x, y, radius, alpha) {
    const light = c.createRadialGradient(x, y, 0, x, y, radius)
    light.addColorStop(0, '#fff')
    light.addColorStop(.3, color)
    light.addColorStop(1, color + '00')
    c.globalAlpha = unit(alpha)
    c.fillStyle = light
    c.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  }
  function arc(x, y, radius, start, length, width, ink) {
    c.strokeStyle = ink
    c.lineWidth = width
    c.beginPath()
    c.arc(x, y, radius, start, start + length)
    c.stroke()
  }
  function star(x, y, r, angle, ink) {
    c.save()
    c.translate(x, y)
    c.rotate(angle)
    c.fillStyle = ink
    c.beginPath()
    for (let i = 0; i < 8; i++) {
      const d = i % 2 ? r * .25 : r
      c.lineTo(Math.sin(i * tau / 8) * d, Math.cos(i * tau / 8) * d * 1.65)
    }
    c.fill()
    c.restore()
  }
  function seal(x, y, r, phase) {
    arc(x, y, r, 0, tau, 1.5, color)
    arc(x, y, r * .8, 0, tau, 1, '#fffad4')
    for (let i = 0; i < 12; i++) {
      const a = phase + i * tau / 12
      arc(x, y, r * .91, a + .1, .32, 2, color)
      star(x + r * Math.cos(a), y + r * Math.sin(a), r * .065, a, '#fff')
    }
  }
  function vortex(x, y, elapsed, tail) {
    const t = elapsed / impact
    const fade = unit(t * 6) * (1 - tail)
    const radius = size * (.045 + .38 * ease(t * 1.65)) * (1 - .92 * ease(tail))
    const spin = t * 3.8 + t * t * 2.4
    c.save()
    c.translate(x, y)
    c.globalCompositeOperation = 'source-over'
    const depth = c.createRadialGradient(0, 0, 0, 0, 0, radius)
    depth.addColorStop(0, '#031329')
    depth.addColorStop(.36, '#053a50dc')
    depth.addColorStop(.78, '#00876f80')
    depth.addColorStop(1, '#00876f00')
    c.fillStyle = depth
    c.globalAlpha = fade
    c.fillRect(-radius, -radius, 2 * radius, 2 * radius)
    c.globalCompositeOperation = 'lighter'
    // Taper each stream at both ends. The tighter inner turns make
    // sparks accelerate as they spiral into the throat.
    for (let j = 0; j < 8; j++) {
      const phase = spin + j * tau / 8
      for (const [spread, ink, opacity] of [[.22, '#00ac92', .32], [.068, color, .74], [.014, '#edffff', .95]]) {
        c.beginPath()
        for (const side of [-1, 1]) {
          for (let i = 0; i <= 72; i++) {
            const u = side < 0 ? i / 72 : 1 - i / 72
            const a = phase + 6 * (1 - u) ** 1.45 + side * spread * Math.sin(Math.PI * u)
            const d = radius * (.065 + .935 * u)
            c.lineTo(Math.cos(a) * d, Math.sin(a) * d)
          }
        }
        c.globalAlpha = fade * opacity
        c.fillStyle = ink
        c.fill()
      }
    }
    for (const { angle, speed, width } of particles) {
      const u = 1 - (angle / tau + t * speed) % 1
      const a = spin + angle + 6 * (1 - u) ** 1.45
      const d = radius * (.06 + .94 * u)
      c.globalAlpha = fade * Math.sin(Math.PI * u)
      arc(0, 0, d, a - .17, .16, radius * .005, color)
      star(d * Math.cos(a), d * Math.sin(a), radius * width * 1.6, a, '#fff')
    }
    halo(0, 0, radius * .28, fade * (.55 + .4 * Math.sin(t * Math.PI / 2)))
    c.restore()
  }
  function splinter(x, y, length, angle) {
    c.save()
    c.translate(x, y)
    c.rotate(angle)
    for (const side of [-1, 1]) {
      c.fillStyle = side < 0 ? '#72ceff' : '#efffff'
      c.beginPath()
      c.moveTo(0, -length)
      c.lineTo(side * length * .28, length * .16)
      c.lineTo(0, length * .48)
      c.fill()
    }
    c.restore()
  }
  function charge(x, y, t) {
    const q = unit((t - .17) / .83)
    const r = size * (.03 + .136 * ease(t * 2))
    c.globalAlpha = unit(t * 6)
    if (blast) {
      const f = q * q
      seal(x, y, r * (1.3 - .57 * q), -t * 2)
      const mx = x + (1 - f) * w * .38, my = y - (1 - f) * (y + 45)
      const heading = Math.atan2(w * .38, y + 45)
      halo(mx, my, size * .24, .65)
      fire(c, mx, my, size * .34, size * (.32 + f * .48), heading, t * .82)
      c.save()
      c.translate(mx, my)
      c.rotate(t * 5)
      c.globalCompositeOperation = 'source-over'
      c.globalAlpha = 1
      const rock = size * (.04 + .025 * f)
      const ember = c.createRadialGradient(-rock * .24, 0, 0, 0, 0, rock)
      ember.addColorStop(0, '#150f10')
      ember.addColorStop(.65, '#5e190b')
      ember.addColorStop(1, '#ffde64')
      c.fillStyle = ember
      c.strokeStyle = '#ff9829'
      c.lineWidth = 2
      c.beginPath()
      for (let k = 0; k < 11; k++) {
        const a = k * tau / 11
        const d = rock * (.95 + .09 * Math.sin(k * 4))
        c.lineTo(d * Math.cos(a), d * Math.sin(a))
      }
      c.closePath()
      c.fill()
      c.stroke()
      c.restore()
    } else if (spell === 'freeze') {
      for (const { angle, speed } of particles) {
        const d = r * (1.5 - q) * speed
        splinter(x + Math.cos(angle) * d, y + Math.sin(angle) * d,
          r * (.08 + speed * .18) * q, angle - Math.PI / 2)
      }
      for (let i = 0; i < 6; i++) {
        c.save()
        c.translate(x, y)
        c.rotate(i * tau / 6 + (1 - q) ** 2)
        c.strokeStyle = '#d6fcff'
        c.lineWidth = 2.4
        c.beginPath()
        c.moveTo(0, r)
        c.lineTo(0, r * (1 - q))
        c.moveTo(-r * .23, r * .8)
        c.lineTo(0, r * (.8 - .31 * q))
        c.lineTo(r * .23, r * .8)
        c.stroke()
        c.restore()
      }
      halo(x, y, r * 1.45, q * .86)
    } else {
      seal(x, y, r, t * 2)
      for (let i = 0; i < 14; i++) {
        const p = unit(q * 1.6 - i * .043)
        const a = i * 2.4 + p * 4
        const d = r * (1 - p)
        star(x + Math.sin(a) * d, y + Math.cos(a) * d, r * .12, a, '#fff7a2')
      }
      halo(x, y, r * 1.5, q)
    }
  }
  function after(x, y, t) {
    const radius = size * (.06 + (blast ? .56 : .26) * ease(t))
    if (blast) {
      // Light each enemy position as the single wave reaches it.
      for (const [tx, ty] of victims) {
        const distance = Math.hypot(tx - x, ty - y)
        const glow = unit(1 - Math.abs(radius - distance) / (size * .16))
        if (glow > 0) halo(tx, ty, size * .18, glow * .74)
      }
      halo(x, y, radius * 1.45, (1 - t) ** 3)
      fire(c, x, y - size * .17 * t, radius * 2.1, radius * 1.9, 0, .82 + t * .76, t)
      // Hot fragments travel outwards, slow down and fall under gravity.
      for (const { angle, speed, width } of particles) {
        const d = radius * speed
        const dx = Math.cos(angle) * d, dy = Math.sin(angle) * d
        const fall = size * (.46 * t * t - .24 * t)
        c.globalAlpha = unit((1 - t) * 2)
        c.strokeStyle = speed > .76 ? '#ffe696' : '#ff6616'
        c.lineWidth = Math.max(1, size * width * .56 * (1 - t))
        c.beginPath()
        c.moveTo(x + dx, y + dy + fall)
        c.lineTo(x + dx * .94, y + dy * .94 + fall - size * .035 * t)
        c.stroke()
      }
      return
    }
    halo(x, y, radius * 1.8, (1 - t) ** 3)
    c.globalAlpha = (1 - t) ** 2
    if (spell !== 'freeze') arc(x, y, radius, 0, tau, 1 + 6 * (1 - t), color)
    for (const { angle, speed, width } of particles) {
      const d = radius * speed
      const dx = Math.cos(angle) * d, dy = Math.sin(angle) * d
      const f = spell === 'gold' ? t * t : 0
      const px = x + dx + (w * .9 - x - dx) * f
      const py = y + dy - size * .12 * t
      c.globalAlpha = 1 - t ** 2
      if (spell === 'freeze') {
        splinter(px, py + size * .28 * t * t, width * size * 2.7 * (1 - t), angle + t * 4)
        continue
      }
      star(px, py + (h * .14 - py) * f, width * size * (1 - t), angle + t * 3, speed > .69 ? '#fff' : color)
    }
  }
  game.append(canvas)
  const start = performance.now()
  return new Promise(resolve => {
    let landed = false
    function frame(now) {
      const t = Math.max(0, now - start) * (spell === 'escape' ? 2 : 1)
      const tail = unit((t - impact) / 760)
      c.clearRect(0, 0, w, h)
      c.globalCompositeOperation = 'source-over'
      c.globalAlpha = .37 * unit(t / 200) * (1 - tail)
      c.fillStyle = '#0b092a'
      c.fillRect(0, 0, w, h)
      c.globalCompositeOperation = 'lighter'
      for (const [x, y] of points) {
        if (spell === 'escape') vortex(x, y, t, tail)
        else if (t < impact) charge(x, y, t / impact)
        else after(x, y, tail)
      }
      if (!landed && t >= impact) {
        landed = true
        resolve()
        sound({ armageddon: 'fight', gold: 'coin-tick', escape: 'walk', freeze: 'unlock' }[spell])
      }
      if (tail < 1 && canvas.isConnected) requestAnimationFrame(frame)
      else {
        canvas.remove()
        resolve()
      }
    }
    requestAnimationFrame(frame)
  })
}
