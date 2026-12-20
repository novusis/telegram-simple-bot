import * as T from './vendor/three.module.min.js'

// Reuse one point cloud per slot, including when a different request wins the race.
export function summon(group, glow) {
  const count = 52
  const geometry = new T.BufferGeometry()
  const positions = new T.BufferAttribute(new Float32Array(count * 3), 3)
  const colors = new T.BufferAttribute(new Float32Array(count * 3), 3)
  geometry.setAttribute('position', positions)
  geometry.setAttribute('color', colors)
  const palette = [0x17eaff, 0xffb82c, 0x894aff, 0xfff6be].map(hex => new T.Color(hex))
  for (let i = 0; i < count; i++) palette[i % palette.length].toArray(colors.array, i * 3)
  const material = new T.PointsMaterial({
    map: glow, vertexColors: true, transparent: true, depthWrite: false,
    blending: T.AdditiveBlending,
  })
  const dust = new T.Points(geometry, material)
  dust.frustumCulled = dust.visible = false
  dust.renderOrder = 4
  group.add(dust)
  let start, burst
  return {
    reset(waiting, height) {
      dust.visible = waiting
      dust.position.y = height
      start = performance.now()
      burst = null
    },
    release() {
      if (dust.visible) burst = 0
    },
    update(now, reduced, taken) {
      if (!dust.visible) return
      // Start on the first visible frame, even when the download finished during travel.
      if (burst === 0) burst = now
      const p = burst === null ? 0 : T.MathUtils.clamp((now - burst) / 460, 0, 1)
      if (taken || p === 1 || (reduced && burst !== null)) {
        dust.visible = false
        return
      }
      const age = reduced ? 1 : Math.max(0, ((burst ?? now) - start) / 1000)
      const spread = 1 - (1 - p) ** 3
      material.opacity = (1 - p * p) * (reduced ? .72 : .84 + .14 * Math.sin(age * 6))
      material.size = .18 + .13 * Math.sin(p * Math.PI)
      for (let i = 0; i < count; i++) {
        const seed = (i * .754877) % 1
        const inward = reduced ? 0 : 1 - T.MathUtils.smoothstep(age, seed * .14, .38 + seed * .23)
        const angle = i * 2.4 + age * (1.8 + seed) - inward * 2.7
        const radius = .14 + seed * .34 + inward * 1.1 * (1 - spread) + spread * (.48 + seed * .53)
        const y = Math.sin(i * 1.7 + age * 3) * (.38 + spread * .8)
        positions.setXYZ(i, Math.cos(angle) * radius, y + inward * .7 * (1 - spread) - p * p * .28,
          Math.sin(angle) * radius + spread * .36)
      }
      positions.needsUpdate = true
    },
  }
}

// Extract highlights at quarter resolution. Keep the canvas transparent over the painted landscape.
export function enchant(renderer) {
  const frame = new T.WebGLRenderTarget(1, 1, { samples: Math.min(2, renderer.capabilities.maxSamples) })
  const bright = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
  const lens = new T.OrthographicCamera()
  const step = new T.Vector2()
  function pass(fragmentShader) {
    return new T.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { frame: { value: frame.texture }, bright: { value: bright.texture }, pixel: { value: step } },
      vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: `
        varying vec2 v;
        uniform sampler2D frame, bright;
        uniform vec2 pixel;
        ${fragmentShader}`,
    })
  }
  const extract = pass(`
    vec3 lightAt(vec2 d) {
      vec3 c = texture2D(frame, v + d * pixel * .25).rgb;
      return c * smoothstep(.58, .94, dot(c, vec3(.25, .6, .15)));
    }
    void main() {
      vec2 d = vec2(1., -1.);
      gl_FragColor = vec4(.25 * (lightAt(d) + lightAt(-d) + lightAt(d.xx) + lightAt(d.yy)), 1.);
    }`)
  const compose = pass(`
    void main() {
      vec4 c = texture2D(frame, v);
      vec3 halo = vec3(0.);
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
        halo += texture2D(bright, v + vec2(float(x), float(y)) * pixel * 1.45).rgb;
      }
      vec3 rgb = c.rgb / max(.001, c.a);
      rgb = max(vec3(0.), (rgb - .22) * 1.055 + .22) * 1.055;
      gl_FragColor = vec4(rgb, c.a);
      #include <colorspace_fragment>
      gl_FragColor.rgb = gl_FragColor.rgb * c.a + halo * (.16 / 9.);
    }`)
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), extract)
  quad.frustumCulled = false
  return {
    resize() {
      renderer.getDrawingBufferSize(step)
      frame.setSize(step.x, step.y)
      bright.setSize(Math.ceil(step.x / 4), Math.ceil(step.y / 4))
      step.set(1 / bright.width, 1 / bright.height)
    },
    draw(scene, camera) {
      renderer.setRenderTarget(frame)
      renderer.render(scene, camera)
      renderer.setRenderTarget(bright)
      quad.material = extract
      renderer.render(quad, lens)
      renderer.setRenderTarget(null)
      quad.material = compose
      renderer.render(quad, lens)
    },
  }
}
