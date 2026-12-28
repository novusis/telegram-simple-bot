import * as T from './vendor/three.module.min.js'
import { scrollIds } from './spells.js?v=7'

const atlas = new URL('./scrolls.png', import.meta.url).href

// Each face gets fixed UVs so changing the spell in hand cannot change a drop.
export function scrollDrops() {
  const map = new T.TextureLoader().load(atlas)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  const material = new T.MeshStandardMaterial({ map, color: 0xc8b9af, alphaTest: .48, side: T.DoubleSide })
  const templates = new Map()
  return id => {
    if (!templates.has(id)) {
      const index = scrollIds.indexOf(id)
      const page = new T.PlaneGeometry(1.22, 1.28, 16, 40)
      const { position, uv } = page.attributes
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i), y = position.getY(i)
        const v = uv.getY(i)
        // The two rolled edges in the atlas sit at 13% and 75% from the top.
        const edge = Math.min(Math.abs(v - .87), Math.abs(v - .25))
        const curl = .09 * Math.max(0, 1 - (edge / .095) ** 2)
        position.setZ(i, curl + .15 * y * y - .08 * x * x)
        uv.setXY(i, (uv.getX(i) + index % 2) / 2, (v + (index < 2 ? 1 : 0)) / 2)
      }
      page.computeVertexNormals()
      templates.set(id, new T.Mesh(page, material))
    }
    return templates.get(id).clone()
  }
}

// The handle shares the grip origin with the other held props.
export function scrollProp() {
  const root = new T.Group()
  const map = new T.TextureLoader().load(atlas)
  map.colorSpace = T.SRGBColorSpace
  map.repeat.set(.5, .5)
  const page = new T.PlaneGeometry(.59, .69, 12, 12)
  const vertices = page.attributes.position
  for (let i = 0; i < vertices.count; i++) {
    const y = vertices.getY(i)
    vertices.setZ(i, .45 * y * y + .025 * Math.sin(10 * y))
  }
  const sheet = new T.Mesh(page, new T.MeshBasicMaterial({ map, side: T.DoubleSide, alphaTest: .45 }))
  sheet.position.set(0, .40, .03)
  root.add(sheet)
  const wood = new T.MeshStandardMaterial({ color: 0x87371a })
  const brass = new T.MeshStandardMaterial({ color: 0xffb52e, metalness: .42, roughness: .35 })
  root.add(new T.Mesh(new T.CylinderGeometry(.055, .055, .53, 16), wood))
  for (const y of [-.24, .19]) {
    const ring = new T.Mesh(new T.CylinderGeometry(.064, .064, .05, 16), brass)
    ring.position.y = y
    root.add(ring)
  }
  root.rotation.set(.13, -.74, -.08)
  return { root, select(id) {
    const index = scrollIds.indexOf(id)
    map.offset.set((index % 2) * .5, index < 2 ? .5 : 0)
  } }
}

// Build a cut crystal around the enemy, with a frosted foot and a clear centre.
export function icePrison(iceTime) {
  const root = new T.Group()
  const points = []
  const rings = [[.015, .68], [.39, .94], [1.74, .88], [2.16, .55]].map(([y, r], k) =>
    Array.from({ length: 8 }, (_, i) => {
      const a = i * Math.PI / 4 + .36 + .055 * k
      return new T.Vector3(r * Math.cos(a), y + (k ? .11 * Math.sin(i * 7.6 + k) : 0), .86 * r * Math.sin(a))
    }))
  function face(...vertices) {
    for (const p of vertices) points.push(p.x, p.y, p.z)
  }
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8
    for (let k = 0; k < 3; k++) {
      const a = rings[k], b = rings[k + 1]
      face(a[i], b[i], a[j])
      face(a[j], b[i], b[j])
    }
    face(rings[3][i], new T.Vector3(.13, 2.32, -.14), rings[3][j])
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geometry.computeVertexNormals()
  // All prisons share one program. Offset the highlight by world position
  // so adjacent blocks catch the light at different times.
  const ice = new T.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { iceTime },
    vertexShader: `
      uniform float iceTime;
      varying vec3 localPos, viewDir, facet;
      varying float sweep;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.);
        localPos = position;
        viewDir = -mv.xyz;
        facet = normalize(normalMatrix * normal);
        float phase = mod(iceTime + modelMatrix[3].x * .47, 4.6);
        sweep = iceTime < 0. ? -5. : phase * 2.65 - 1.8;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 localPos, viewDir, facet;
      varying float sweep;
      void main() {
        vec3 n = normalize(facet);
        vec3 eye = normalize(viewDir);
        float grazing = 1. - clamp(dot(n, eye), 0., 1.);
        float rim = grazing * grazing;
        float frost = smoothstep(.58, 1.14, abs(localPos.y - 1.12));
        vec3 reflection = reflect(-eye, n);
        float sky = smoothstep(-.65, .68, reflection.y);
        vec3 tint = mix(vec3(.018, .19, .48), vec3(.19, .76, 1.), sky);
        tint += vec3(.03, .19, .18) * (.5 + .5 * reflection.x);
        tint = mix(tint, vec3(.68, .94, 1.), frost * .79);
        tint += vec3(.47, .82, 1.) * rim;

        // The narrow core bends at the facet boundaries. A softer second
        // reflection trails it, leaving the centre clear between passes.
        float band = dot(localPos - vec3(0., 1.12, 0.), vec3(1., .47, .12))
                   + .14 * n.x - .08 * n.y - sweep;
        float gleam = 1. - smoothstep(.012, .085, abs(band));
        gleam += .28 * (1. - smoothstep(0., .24, abs(band + .16)));
        gleam *= .48 + .42 * abs(n.x);
        tint += vec3(.87, 1., 1.) * gleam;
        float alpha = .23 + .46 * frost + .57 * rim + .34 * gleam;
        gl_FragColor = vec4(tint, min(.90, alpha));
        #include <colorspace_fragment>
      }`,
  })
  root.add(new T.Mesh(geometry, ice))
  const edge = new T.LineBasicMaterial({ color: 0xd5ffff, transparent: true, opacity: .68 })
  root.add(new T.LineSegments(new T.EdgesGeometry(geometry, 28), edge))
  const shard = new T.ConeGeometry(.21, 1, 5)
  const frost = new T.MeshPhongMaterial({ color: 0x76d9ff, flatShading: true, shininess: 35, emissive: 0x195285 })
  for (let i = 0; i < 13; i++) {
    const a = i * Math.PI * 2 / 13
    const tip = new T.Mesh(shard, frost)
    tip.scale.y = .35 + .33 * Math.abs(Math.sin(i * 7))
    tip.position.set(.84 * Math.cos(a), tip.scale.y * .36, .72 * Math.sin(a))
    tip.rotation.set(.35 * Math.sin(a), a, -.35 * Math.cos(a), 'ZXY')
    root.add(tip)
  }
  for (const side of [1, -1]) {
    const path = [[.12, 2.05, .52], [.26, 1.82, .66], [.2, 1.67, .72], [.39, 1.44, .71], [.33, 1.29, .75]]
    const line = path.map(([x, y, z]) => new T.Vector3(side * x, side > 0 ? y : 2.35 - y, z))
    root.add(new T.Line(new T.BufferGeometry().setFromPoints(line), edge))
  }
  return root
}
