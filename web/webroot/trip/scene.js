import { createActors } from './actors.js?v=25'
import { scrollProp, scrollDrops, preloadScrollAtlas, scrollAtlasReady, iceCoating, icePrison } from './spell-props.js?v=13'
import { scrollIds } from './spells.js?v=9'
import * as T from './vendor/three.module.min.js'
import { roadside, stride, journey, departure, glow } from './journey.js?v=30'
import { summon, enchant } from './magic.js?v=4'
import { wealthGlow } from './wealth.js?v=1'
import { model, dressArm } from './models.js?v=24'

function fistPose(phase) {
  return T.MathUtils.smoothstep(phase, 0, .2) * (1 - T.MathUtils.smoothstep(phase, .7, 1))
}

function fistReach(phase) {
  return T.MathUtils.smoothstep(phase, .16, .49) * (1 - T.MathUtils.smoothstep(phase, .54, 1))
}

export function createStage(canvas, targets, quality, renderer) {
  renderer ??= new T.WebGLRenderer({ canvas, antialias: false, alpha: true })
  const effects = enchant(renderer)
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(55, 1, 0.1, 45)
  scene.add(camera)
  const sun = new T.DirectionalLight(0xffedd2, 2.09)
  sun.position.set(-4, 8, 4)
  const rim = new T.DirectionalLight(0xffdd8b, 2.31)
  rim.position.set(1, 2, -5)
  const light = new T.HemisphereLight(0xfffaff, 0xffc0ad, 1.31)
  scene.add(light, sun, rim)
  const ground = model('trail')
  ground.material = ground.material.clone()
  ground.material.roughness = 0.97
  // The road has its own haze. Distant figures reach roughly half fog
  // behind the crest and clear it naturally as they approach the board.
  ground.material.fog = false
  scene.fog = new T.Fog(0x839eb3, 10.4, 18.3)
  const path = roadside(scene, ground, () => model('sand').geometry)
  const land = document.querySelector('#land')
  let trip = null, roadOffset = 0
  const floorY = -0.27
  const enemyScale = 1.16
  const wideEnemies = new Set(['enemy_devil', 'enemy_dragon', 'enemy_ghost_boss'])
  const bossScale = 1.5
  const center = 4 // Fifth slot, shared by the boss and its reward.
  let sideScale = 1
  let narrow = 0, pitch = -.55, farZ = path.crest, nearEnemyZ = 1.23, nearZ = .99, centerZ = .72
  const rowZ = i => i === center ? centerZ : i < 2 ? farZ : slots[i].enemy ? nearEnemyZ : nearZ
  const shadowPlane = new T.PlaneGeometry(2, 1.5)
  const shadowMaterial = new T.MeshBasicMaterial({
    map: glow,
    color: 0x201021,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  })
  const createSlots = () => targets.map((button, i) => {
    const group = new T.Group()
    const shade = new T.Mesh(shadowPlane, shadowMaterial)
    shade.rotation.x = -Math.PI / 2
    group.add(shade)
    scene.add(group)
    return { group, shade, button, i, magic: summon(group, glow) }
  })
  // Alternate two sets of models so identical enemies can pass each other.
  // Only the current set is connected to target layout and input.
  let slots = createSlots(), previousSlots
  let passing = false, upcomingBoss, doubleGold = false
  let aheadSince = null
  const mistRow = path.crest - 4.59
  // Keep the extra light local to the boss, even when a regular enemy
  // on the current board uses the same model.
  function lightBoss(actor, progress) {
    if (!actor) return
    if (!actor.previewMaterials) {
      const copies = new Map()
      const relief = actor.fogRelief = { value: 0 }
      actor.root.traverse(mesh => {
        if (!mesh.isMesh) return
        const base = mesh.material
        if (!copies.has(base)) {
          const material = base.clone()
          material.onBeforeCompile = shader => {
            shader.uniforms.fogRelief = relief
            shader.fragmentShader = 'uniform float fogRelief;\n' + shader.fragmentShader.replace(
              '#include <fog_fragment>',
              `vec3 unfogged = gl_FragColor.rgb;
              #include <fog_fragment>
              gl_FragColor.rgb = mix(gl_FragColor.rgb, unfogged, fogRelief);`,
            )
          }
          copies.set(base, material)
        }
        mesh.material = copies.get(base)
      })
      actor.previewMaterials = copies
    }
    actor.fogRelief.value = .62 * (1 - progress)
    const brightness = 1 + .35 * (1 - progress)
    for (const [base, material] of actor.previewMaterials) {
      material.color.copy(base.color).multiplyScalar(brightness)
      material.emissiveIntensity = base.emissiveIntensity * brightness
    }
  }
  // While stationary, the spare set holds the next encounter. It has no
  // controls or labels and becomes the live set only after server approval.
  function prepareAhead() {
    if (passing) return
    if (!previousSlots && !upcomingBoss) return
    previousSlots ??= createSlots()
    for (const slot of previousSlots) {
      const id = slot.i === center ? upcomingBoss : null
      slot.group.visible = false
      if (!id) {
        slot.previewBoss = false
        continue
      }
      if (slot.previewBoss && slot.id === id) continue
      slot.previewBoss = true
      slot.id = id
      slot.enemy = true
      slot.loot = slot.building = false
      slot.taken = slot.frozen = null
      slot.birth = -Infinity
      slot.magic.reset(false, 0)
      display(slot)
    }
  }
  function approach(slot, progress, origin = mistRow) {
    const { group } = slot
    lightBoss(slot.actor, progress)
    group.position.x = 0
    // Start at normal enemy size in the distance, growing into the duel.
    group.scale.setScalar(T.MathUtils.lerp(sideScale / bossScale, slot.homeScale ?? 1, progress))
    placeSlot(slot, T.MathUtils.lerp(origin, rowZ(slot.i), progress))
  }
  function entranceScale(slot, now) {
    // A late model starts growing on its first visible frame, alongside the burst.
    slot.birth ??= quality.reducedMotion ? -Infinity : now
    const pop = T.MathUtils.clamp((now - slot.birth) / 450, 0, 1)
    return 1 - (1 - pop) ** 3 * Math.cos(pop * 5)
  }
  function showAhead(now, move) {
    if (!previousSlots) return
    if (!move) aheadSince ??= now
    const rise = quality.reducedMotion ? 1 : T.MathUtils.smoothstep(now - aheadSince, 0, 550)
    for (const slot of previousSlots) {
      const { group, actor, prop, i } = slot
      group.visible = !move && slot.previewBoss
      if (!group.visible) continue
      slot.mistStart = mistRow - 3 * (1 - rise)
      approach(slot, 0, slot.mistStart)
      slot.shade.visible = false
      slot.magic.update(now, quality.reducedMotion)
      if (!actor) continue
      prop.position.set(0, .045, 0)
      prop.rotation.set(-.23, -Math.sign(group.position.x) * .139, 0)
      prop.scale.setScalar(enemyScale * enemySize(slot) * bossScale * Math.max(.001, entranceScale(slot, now)))
      actor.pose(quality.reducedMotion ? 0 : now * .00084 + i * .53)
    }
  }
  function enemySize({ id }) {
    return ['enemy_devil', 'enemy_dragon'].includes(id) ? .72 : .755
  }
  function placeSlot(slot, distance) {
    slot.distance = distance
    const angle = path.place(slot.group.position, distance, floorY)
    slot.shade.rotation.x = angle - Math.PI / 2
  }
  function passBoard() {
    previousSlots ??= createSlots()
    const incoming = previousSlots
    previousSlots = slots
    slots = incoming
    passing = true
    for (const slot of previousSlots) {
      slot.previewBoss = false
      slot.originX = slot.group.position.x
      slot.originZ = slot.distance
      slot.group.visible = !!slot.prop && !slot.taken
      slot.magic.reset(false, 0)
    }
  }
  function clearPassing() {
    if (!passing) return
    for (const slot of previousSlots) slot.group.visible = false
    passing = false
  }
  function movePast(distance, now) {
    const drift = T.MathUtils.smoothstep(distance, 0, stride * .65)
    for (const slot of previousSlots) {
      if (!slot.group.visible) continue
      const side = slot.i % 2 ? 1 : -1
      const shift = slot.building || slot.frozen || slot.id === 'chest' ? 0 : side * .59 * drift
      slot.group.position.x = slot.originX + shift
      placeSlot(slot, slot.originZ + distance)
      if (slot.wealth?.root.parent) slot.wealth.update(slot, now, quality.reducedMotion, doubleGold ? 1 : 1 - drift)
    }
  }
  let equipped, bow, portraitRenderer
  const swingTime = 330, jabTime = 360
  const jabTarget = new T.Vector3()
  let jabStart = -Infinity
  const drawTime = 320, flightTime = 255, counterTime = 525, dodgeTime = 285, deathTime = 600
  const deathTilt = T.MathUtils.degToRad(25)
  const recoilTime = 2 * deathTime / 3
  let recoilStart = -Infinity
  let death = null
  let released = -Infinity, counterStart = -Infinity, missed = false
  const forward = new T.Vector3(1, 0, 0)
  const aim = new T.Vector3()
  const nock = new T.Vector3()
  const launch = new T.Vector3()
  const trail = new T.Mesh(
    new T.CylinderGeometry(0.025, 0, 1, 8),
    new T.MeshBasicMaterial({ color: 0xffda69, transparent: true, opacity: 0.85, depthWrite: false }),
  )
  scene.add(trail)
  const aimedRotation = new T.Quaternion()
  const restRotation = new T.Quaternion()
  const hand = new T.Group(),
    palm = new T.Group()
  const arms = [hand, palm].map((part, i) => {
    const sleeve = model('bracer')
    dressArm(sleeve)
    sleeve.visible = false
    camera.add(part, sleeve)
    return { part, sleeve, s: i === 0 ? 1 : -1 }
  })
  const wrist = new T.Vector3(),
    elbow = new T.Vector3(),
    up = new T.Vector3(0, 1, 0),
    sleeveAxis = new T.Vector3(0, 0, 1),
    inverseHand = new T.Quaternion(),
    neutralWrist = new T.Quaternion()
  const contact = new T.Vector3(),
    edge = new T.Vector3()
  let axe = false,
    enemyIndex = -1
  const motes = new T.BufferGeometry()
  const dots = Float32Array.from(
    { length: 540 },
    (_, i) => Math.random() * (i % 3 === 2 ? 13 : 8) - (i % 3 === 2 ? 9 : 4),
  )
  let fallSpeed = 0.126
  motes.setAttribute('position', new T.Float32BufferAttribute(dots, 3))
  const sparks = new T.Points(
    motes,
    new T.PointsMaterial({
      color: 0xffef85,
      map: glow,
      depthWrite: false,
      size: 0.114,
      transparent: true,
      opacity: 0.9,
      blending: T.AdditiveBlending,
    }),
  )
  scene.add(sparks)
  let visible = false,
    tick = 0,
    slash = -1000,
    weapon,
    actionIndex = -1,
    attack = false,
    punchSide = 0
  const board = document.querySelector('#targets')
  let width, height, frameHeight, frameTop, coverScale
  function resize(force = false) {
    const { width: w, height: h, top } = board.getBoundingClientRect()
    const viewport = canvas.getBoundingClientRect()
    const offset = top - viewport.top
    if (!w || !h || !viewport.height) return
    if (width !== w || height !== viewport.height) {
      width = w
      height = viewport.height
      renderer.setPixelRatio(Math.min(2, devicePixelRatio, Math.sqrt(1150000 / (width * height))))
      renderer.setSize(width, height, false)
      effects.resize()
    } else if (!force && frameHeight === h && frameTop === offset) return
    frameHeight = h
    frameTop = offset
    coverScale = (height + 2) / land.offsetHeight
    // Lay out the models and their tap targets in the same safe frame.
    camera.aspect = w / h
    camera.clearViewOffset()
    camera.position.set(0, 4.8, 6.2)
    camera.rotation.set(-.55, 0, 0)
    camera.updateMatrixWorld()
    // Move the feet 10 CSS pixels up the road, keeping the shadow on the ground.
    const feet = new T.Vector3()
    function screenY(distance) {
      path.place(feet, distance, floorY)
      return feet.project(camera).y
    }
    nearEnemyZ = 1.23 + (20 / h) * .1 / (screenY(1.23) - screenY(1.13))
    // Begin moving and scaling the rows when quick-weapon icons switch
    // from 6.6cqh to 11cqw. Keep horizontal lane spacing independent.
    const shrinkStart = 6.6 / 11
    narrow = T.MathUtils.clamp((shrinkStart - camera.aspect) / (shrinkStart - .365), 0, 1)
    const inset = .3 * narrow * (screenY(path.crest) - screenY(.99))
    const nearTarget = screenY(.99) + inset
    const enemyTarget = screenY(nearEnemyZ) + inset
    const centerTarget = screenY(.72) + inset
    pitch = -.55 + inset * Math.tan(T.MathUtils.degToRad(camera.fov / 2))
    camera.rotation.x = pitch
    camera.updateMatrixWorld()
    // Find the point on the cylinder that projects to the desired foot position.
    function distanceAt(target) {
      let lo = path.crest, hi = 1.23
      for (let n = 0; n < 12; n++) {
        const mid = (lo + hi) / 2
        if (screenY(mid) > target) lo = mid
        else hi = mid
      }
      return (lo + hi) / 2
    }
    nearZ = narrow ? distanceAt(nearTarget) : .99
    centerZ = narrow ? distanceAt(centerTarget) : .72
    if (narrow) nearEnemyZ = distanceAt(enemyTarget)
    // Close 5% of the visible row gap along the road so perspective enlarges the far row.
    farZ = distanceAt(T.MathUtils.lerp(screenY(path.crest), screenY(nearZ), .05))
    // Both rows share lane positions. Perspective brings the far pair closer.
    const narrowFactor = narrow ? 1.1025 : 1
    const lane = 1.19 * camera.aspect * narrowFactor
    const scale = Math.min(1, camera.aspect / shrinkStart) * narrowFactor
    sideScale = .935 * scale
    for (const slot of slots) {
      const { group, i, button } = slot
      group.position.x = i === center ? 0 : i % 2 ? lane : -lane
      placeSlot(slot, rowZ(i))
      slot.homeScale = i === center ? 1.065 * scale : sideScale
      // Allow .95 world units from the pivot to an outstretched wing or hand.
      if (slot.widePair) slot.homeScale = Math.min(slot.homeScale, lane / .95)
      group.scale.setScalar(slot.homeScale)
      const p = group.position.clone().project(camera)
      button.style.setProperty('--slot-x', (p.x + 1) * 50 + 'cqw')
      button.style.top = (1 - p.y) * 50 + '%'
      // Stop at the centre line so a tap cannot select the other lane.
      button.style.maxWidth = i === center ? '' : Math.abs(p.x) * 100 + '%'
      // Near items sit higher than enemies. Keep their tap areas below the far row.
      const nearHeight = narrow && !slot.enemy && i !== center ? 21 : 22
      button.style.height = scale * (slot.boss ? 32 : i < 2 ? 18 : nearHeight) + '%'
    }
    // Show more sky and road without moving the projected points inside the frame.
    camera.setViewOffset(w, h, 0, -offset, w, height)
  }
  // In flat mode CSS owns the hit targets, including after a phone rotation.
  const layout = new ResizeObserver(() => {
    if (!visible) return
    resize()
    if (!tick) tick = requestAnimationFrame(frame)
  })
  layout.observe(canvas)
  layout.observe(board)
  layout.observe(land) // Also changes when only the top inset moves.
  // Share one sweep across the loot meshes without changing held gear or scenery.
  const sweep = { value: 0 }
  const polished = new Map()
  const resources = new Map()
  function polish(mesh, resource) {
    const materials = resource ? resources : polished
    if (!mesh.isMesh || mesh.material.userData.polished) return
    const base = mesh.material
    if (!materials.has(base)) {
      const material = base.clone()
      material.userData.polished = true
      if (resource) {
        material.defines.RESOURCE = 1
        material.roughness = 0.34
      }
      material.onBeforeCompile = shader => {
        shader.uniforms.sweep = sweep
        shader.vertexShader = 'varying vec2 vLoot;\n' + shader.vertexShader.replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec2 local = mvPosition.xy - modelViewMatrix[3].xy;
          vLoot = local / max(length(modelViewMatrix[0].xyz), 0.001);`,
        )
        shader.fragmentShader = 'uniform float sweep; varying vec2 vLoot;\n' + shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `#ifdef RESOURCE
            // Keep the painted colors luminous even under the darker chapter lights.
            float top = smoothstep(-0.52, 0.52, vLoot.y);
            vec3 pigment = diffuseColor.rgb;
            float vivid = smoothstep(0.24, 0.85, max(max(pigment.r, pigment.g), pigment.b));
            outgoingLight = outgoingLight * 0.92 + pigment * (0.21 + 0.51 * top);
            float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
            outgoingLight += (pigment + 0.1) * rim * 0.68;
            // Curved reflection of a broad light above the object.
            float arc = vLoot.y - 0.52 * vLoot.x * vLoot.x + 0.16 * vLoot.x;
            float gloss = smoothstep(0.09, 0.11, arc) * (1.0 - smoothstep(0.11, 0.43, arc));
            outgoingLight += gloss * vivid * (0.11 + 0.19 * pigment);
          #endif
          float stripe = 1.0 - smoothstep(0.0, 0.14, abs(dot(vLoot, vec2(1.0, 0.48)) - sweep));
          outgoingLight += vec3(1.0, 0.94, 0.73) * stripe * 0.95;
          #include <opaque_fragment>`,
        )
      }
      materials.set(base, material)
    }
    mesh.material = materials.get(base)
  }
  const iceTime = { value: -1 }
  const freezeActor = iceCoating(iceTime)
  let iceTemplate, scroll, dropScroll, castStart = -Infinity
  function display(slot) {
    slot.thaw?.()
    slot.thaw = null
    if (slot.ice) slot.ice.removeFromParent()
    const { id, group } = slot
    slot.wealth?.root.removeFromParent()
    if (slot.prop) group.remove(slot.prop)
    slot.actor = slot.prop = null
    slot.shade.visible = false
    if (id === 'empty' || slot.taken) return
    const isScroll = scrollIds.includes(id)
    const ready = isScroll ? scrollAtlasReady() : id === 'ticket' || actors.request(id)
    if (!ready) {
      slot.birth = null
      slot.magic.reset(true, slot.enemy ? 1 : .82)
      return
    }
    slot.magic.release()
    slot.shade.visible = true
    if (isScroll) {
      dropScroll ??= scrollDrops()
      slot.prop = dropScroll(id)
    } else if (id === 'ticket') {
      slot.prop = model('ticket')
    } else if (id.startsWith('enemy') || id === 'merchant') {
      slot.cast ??= new Map()
      if (!slot.cast.has(id)) slot.cast.set(id, actors.character(id))
      slot.actor = slot.cast.get(id)
      if (!slot.previewBoss && slot.actor.previewMaterials) lightBoss(slot.actor, 1)
      slot.prop = slot.actor.root
      if (slot.frozen) {
        slot.thaw = freezeActor(slot.prop)
        iceTemplate ??= icePrison(iceTime)
        slot.ice ??= iceTemplate.clone()
        slot.prop.add(slot.ice)
      }
    } else {
      if (id === 'item_bow') slot.bowDrop ??= actors.prop(id)
      slot.prop = id === 'item_bow' ? slot.bowDrop : actors.prop(id)
    }
    if (id === 'chest') slot.lid = slot.prop.getObjectByName('Lid')
    else if (slot.loot) slot.prop.traverse(mesh => polish(mesh, !id.startsWith('item_')))
    group.add(slot.prop)
  }
  function equip(id) {
    if (id === equipped && scroll && weapon === scroll.root) return
    bow = null
    equipped = id
    axe = id === 'item_woodcutters_ax'
    if (weapon) hand.remove(weapon)
    weapon = null
    if (scrollIds.includes(id)) {
      if (!scrollAtlasReady()) return
      scroll ??= scrollProp()
      scroll.select(id)
      weapon = scroll.root
      hand.add(weapon)
      return
    }
    if (!id || !actors.request(id) || !arms[0].glove) return
    if (id === 'item_bow') {
      arms[0].archery ??= actors.bow()
      bow = arms[0].archery
      weapon = bow.root
      weapon.rotation.set(0.18, 1.5, 0.12, 'YZX')
      restRotation.copy(weapon.quaternion)
    } else {
      weapon = actors.prop(id, true)
      if (id === 'item_shot_sword') weapon.rotation.x = -0.32
    }
    hand.add(weapon)
  }
  const actors = createActors(id => {
    if (id === 'glove') {
      for (const arm of arms) {
        arm.glove = actors.glove()
        arm.glove.root.traverse(dressArm)
        arm.sleeve.visible = !arm.glove.forearm
        if (arm.glove.forearm) arm.glove.root.scale.setScalar(.79)
        arm.part.add(arm.glove.root)
      }
    }
    // The player may already be in a different zone or have switched weapons.
    for (const slot of slots) if (slot.id === id) display(slot)
    if (!passing && previousSlots) {
      for (const slot of previousSlots) if (slot.previewBoss && slot.id === id) display(slot)
    }
    // Keep the same pose throughout a strike. sync equips any late weapon.
    if (!attack && (equipped === id || id === 'glove')) equip(equipped)
    path.refresh(id)
  })
  path.connect(actors)
  const slotId = (state, i) => state.frozen?.[i] || (state.slots[i] ?? 'empty')
  const activeItem = state => state.bag.find(item => item.active)?.id
  function preloadBoard(state, cast = []) {
    const ids = slots.map(({ i }) => slotId(state, i))
    actors.preload([...cast, 'glove', activeItem(state), ...ids, state.ahead?.[center]])
    if (!scrollAtlasReady() && scrollIds.some(id => ids.includes(id) || state.scrolls?.[id])) {
      preloadScrollAtlas().then(() => {
        if (!scrollAtlasReady()) return
        for (const slot of slots) if (!slot.prop && scrollIds.includes(slot.id)) display(slot)
        if (scrollIds.includes(equipped)) equip(equipped)
      })
    }
  }
  function sync(state, prev, heldScroll, instant) {
    const next = !prev || prev.step !== state.step
    if (next) {
      clearPassing()
      if (visible && prev?.zone === state.zone && !instant && !quality.reducedMotion) passBoard()
    }
    attack = false
    recoilStart = counterStart = -Infinity
    visible = true
    if (next) aheadSince = null
    upcomingBoss = state.ahead?.[center]
    let layoutChanged = next
    setTheme(state.zone)
    doubleGold = state.doubleGold > 0
    const castWealth = !next && !prev.doubleGold && doubleGold && !quality.reducedMotion
      ? performance.now() : null
    for (const slot of slots) {
      const frozen = state.frozen?.[slot.i]
      const id = slotId(state, slot.i)
      const boss = Boolean(state.boss && id === state.boss.enemy)
      // Reading Wealth changes the multiplier without replacing any models.
      if (castWealth !== null) slot.wealthStart = castWealth
      else if (next || id !== slot.id) slot.wealthStart = -Infinity
      if (!doubleGold) slot.wealth?.root.removeFromParent()
      if (!next && slot.id === id && slot.boss === boss && slot.frozen === frozen) continue
      if (!passing || !boss || slot.id !== id) slot.previewBoss = false
      slot.frozen = frozen
      if (slot.boss !== boss) layoutChanged = true
      slot.boss = boss
      slot.taken = null
      slot.opened = 0
      slot.lid = null
      // Keep a survivor at its original size when its neighbour is defeated.
      if (next || slot.id !== id) {
        const other = slot.i ^ 1 // Swap left and right within the row.
        const neighbour = slotId(state, other)
        slot.widePair = slot.i !== center && wideEnemies.has(id) && wideEnemies.has(neighbour)
      }
      slot.id = id
      const enemy = id.startsWith('enemy')
      if (slot.enemy !== enemy) layoutChanged = true
      slot.enemy = enemy
      slot.loot = scrollIds.includes(id) || id.startsWith('item_') || ['live', 'coin', 'armor', 'energy', 'chest', 'ticket'].includes(id)
      const building = ['magic_shop', 'shop', 'items_shop', 'slot_machine', 'merchant'].includes(id)
      if (slot.building !== building) layoutChanged = true
      slot.building = building
      if (building) {
        const inward = slot.i % 2 ? -1 : 1
        slot.yaw = T.MathUtils.degToRad(inward * (id === 'merchant' ? 7 : 25) + T.MathUtils.randFloatSpread(10))
      }
      // The approaching boss already has a model or a summon in progress.
      if (slot.previewBoss) slot.shade.visible = !!slot.prop
      else {
        slot.magic.reset(false, 0)
        slot.birth = instant || frozen ? -Infinity : performance.now()
        display(slot)
      }
    }
    prepareAhead()
    resize(layoutChanged)
    enemyIndex = state.slots.findIndex((k) => state.enemies[k])
    equip(heldScroll || activeItem(state))
    if (!tick) tick = requestAnimationFrame(frame)
  }
  function setTheme(zone) {
    fallSpeed = zone === 2 ? -1.1 : zone === 15 ? 0.98 : zone === 12 ? 0.53 : 0.127
    sparks.material.color.set(
      [
        0xffee75, 0xaaff61, 0xffffff, 0xffbb67, 0xacf8ff, 0x58ffe8, 0xff7534, 0xffeb90, 0xff8cfa, 0xffdc54,
        0xffb021, 0xc6ffcb, 0x9dfaff, 0xb2e3ff, 0xa8ef58, 0xff581b, 0xffeda4,
      ][zone],
    )
    sparks.material.size = zone === 2 || zone === 12 ? 0.18 : 0.112
    const tint = [
      0xffffff, 0xb4dfad, 0xa5dcff, 0xffb165, 0xcffaff, 0x508c96, 0xa67067, 0xffdd89, 0xc68bdc, 0x9edb76,
      0xffc348, 0xaebbcc, 0x489dda, 0xc3c9f0, 0xa4d786, 0xfd5847, 0xfff9df,
    ][zone]
    ground.material.color.set(zone === 3 ? 0xffefd9 : zone === 2 ? 0xd8dcff : tint)
    scene.fog.color.set(0x839eb3).lerp(ground.material.color, .12)
    path.setZone(zone)
    rim.color.set(tint)
    light.color.set([5, 6, 8, 11, 12, 15].includes(zone) ? 0x9bcfff : 0xfffaff)
  }
  // Ease the remaining walking speed down to zero even on an early skip.
  function travelPose(now) {
    if (trip.departing) return departure((now - trip.start) / 1000)
    const exit = trip.exit ? T.MathUtils.clamp((now - trip.exit) / trip.duration, 0, 1) : 0
    const clock = trip.exit ? trip.exit + trip.duration * (exit - exit * exit / 2) : now
    return journey(Math.max(0, clock - trip.start) / 1000, trip.chapter, trip.step, exit)
  }
  function frame(now) {
    tick = 0
    if (!visible || document.hidden) return
    const t = now * 0.001
    const move = trip ? travelPose(now) : null
    const lift = move?.lift || 0,
      bob = move?.bob || 0,
      sway = move?.sway || 0
    // Keep the paving under the painting until it covers the entire viewport.
    const rise = move?.rise || 0
    const clearSky = rise ** 13
    const distance = move?.offset || 0
    path.update(t, roadOffset + distance, camera.aspect, move?.bend)
    const deathPhase = death ? T.MathUtils.clamp((now - death.start) / deathTime, 0, 1) : 0
    if (passing) movePast(distance, now)
    else showAhead(now, move)
    const cameraSway = trip?.chapter ? sway : 0
    const cameraBob = trip?.chapter || trip?.departing ? bob : 0
    const elapsed = now - slash
    const shooting = bow && attack
    const flight = now - released
    const draw = shooting ? T.MathUtils.smoothstep(elapsed, 0, drawTime) : 0
    const hold = draw * (1 - T.MathUtils.smoothstep(flight, 0, flightTime))
    const counter = (now - counterStart) / counterTime
    const windup = Math.sin(Math.PI * T.MathUtils.clamp(counter / 0.58, 0, 1))
    const lunge = T.MathUtils.smoothstep(counter, 0.24, 0.55) * (1 - T.MathUtils.smoothstep(counter, .64, 1))
    const hit = !shooting && elapsed > 0 && elapsed < swingTime ? Math.sin((Math.PI * elapsed) / swingTime) : 0
    const impact = attack ? hit : 0
    camera.position.set(
      cameraSway * 0.113,
      4.8 + 2.5 * rise + 3.7 * clearSky - 2.86 * lift + 0.082 * cameraBob - hit * 0.15,
      6.2 - 0.22 * impact,
    )
    camera.rotation.set(
      pitch + .44 * rise + .38 * clearSky + lift * 0.43 + 0.014 * cameraBob - 0.02 * impact,
      (move?.direction || 0) * 0.035 * cameraSway,
      0.021 * cameraSway + 0.032 * impact,
    )
    if (trip?.chapter || trip?.departing) {
      // Only the full-screen chapter transition needs to cover the viewport.
      const scale = Math.max(1 + .31 * lift, 1 + (coverScale - 1) * move.zoom)
      land.style.transform = `translateX(${-cameraSway * 1.3}%) scale(${scale})`
      if (trip.onCovered && rise === 1) {
        trip.onCovered()
        trip.onCovered = null
      }
    }
    sparks.visible = !quality.reducedMotion
    if (sparks.visible) {
      const positions = motes.attributes.position
      for (let i = 0; i < positions.count; i++) {
        const y = dots[3 * i + 1] + t * fallSpeed
        const z = dots[3 * i + 2] + distance
        positions.setXYZ(
          i,
          dots[i * 3] + 0.34 * Math.sin(i + t * 0.82),
          y - 8 * Math.floor((y + 1) / 8),
          z - 13 * Math.floor((z + 9) / 13),
        )
      }
      positions.needsUpdate = true
    }
    iceTime.value = quality.reducedMotion ? -1 : t
    sweep.value = quality.reducedMotion ? -10 : (t % 3.2) * 2.9 - 1.3
    for (const { group, prop, id, i, shade, loot, building, yaw } of slots) {
      const emerging = passing && slots[i].previewBoss
      if (emerging) {
        approach(slots[i], distance / stride, slots[i].mistStart)
      } else {
        placeSlot(slots[i], rowZ(i) + (move?.approach || 0))
        if (move && !trip.chapter) group.position.y -= 1.86 * (1 - move.fade)
      }
      group.visible = emerging || !move || move.fade > 0
      if (!group.visible) continue
      slots[i].magic.update(now, quality.reducedMotion, slots[i].taken)
      if (!prop) continue
      const weaponDrop = id.startsWith('item_') && id !== 'item_smarty_hat'
      const a = t * 2.7 + (loot ? 0 : i * 2)
      const intro = entranceScale(slots[i], now)
      const selected = i === actionIndex
      const reaction = shooting
        ? missed ? 0 : Math.sin(Math.PI * T.MathUtils.clamp((flight - flightTime) / 180, 0, 1))
        : hit
      const focus = selected ? reaction : 0
      const strike = selected ? lunge : 0
      const pull = selected ? windup : 0
      const taken = slots[i].taken
      const entrance = taken ? 1 - (id === 'chest' ? T.MathUtils.smoothstep(now - taken, 320, 810) : T.MathUtils.smoothstep(now - taken, 30, 185))
        : trip?.chapter ? move.fade : 1
      const size = entrance * (slots[i].boss ? bossScale : 1) * (slots[i].enemy ? enemyScale : loot ? 0.89 : 1) * intro * (1 - focus * 0.31)
      prop.position.x = -group.position.x * strike * 0.65
      prop.position.z = focus * (loot ? 0.52 : -0.31) + strike * 1.65 - pull * 0.32
      prop.scale.setScalar(Math.max(0.001, size))
      prop.position.y = loot ? 0.82 + 0.084 * Math.sin(a) : building ? 0.055 : 0.055 + 0.025 * Math.sin(a)
      prop.position.y += strike * 1.02 - pull * 0.1
      prop.rotation.y =
        building ? yaw : (id === 'coin' ? 0.75 : 0.24) * Math.sin(a * 0.65) - Math.sign(group.position.x) * 0.139
      prop.rotation.x = (building ? -0.12 : loot ? -0.43 : -0.18) - focus * 0.41
      prop.rotation.z = building ? 0 : (weaponDrop ? -0.56 : 0) + 0.052 * Math.sin(a)
      if (id === 'ticket') prop.rotation.z += .38
      if (id === 'chest') {
        const { lid, opened } = slots[i]
        const pop = Math.sin(Math.min(opened * 1.35, 1) * Math.PI)
        prop.position.y = .61 + pop * .075
        prop.rotation.set(-.16, -Math.sign(group.position.x) * .23, 0)
        if (lid) lid.rotation.x = -opened * 1.78
      }
      if (id === 'merchant') {
        slots[i].actor.pose(quality.reducedMotion ? 0 : t)
      } else if (slots[i].actor) {
        const actor = slots[i].actor
        prop.rotation.x = slots[i].frozen ? -.1 : -.23
        if (slots[i].frozen) actor.pose(0)
        else if (death?.actor === actor) {
          actor.pose(t, 'Death', deathPhase)
          prop.rotation.x += deathTilt * T.MathUtils.smoothstep(deathPhase, 0, 1)
        } else if (selected && now - recoilStart < recoilTime) {
          // Play only the first third of Death, easing back into the starting pose.
          const phase = T.MathUtils.clamp((now - recoilStart) / recoilTime, 0, 1)
          actor.pose(t, 'Death', Math.sin(Math.PI * phase) / 3)
        } else if (selected && Number.isFinite(counterStart) && counter < 0)
          actor.pose(t, 'Dodge', 1 + (now - counterStart) / dodgeTime)
        else if (selected && counter <= 1) actor.pose(t, 'Attack', counter)
        else actor.pose(quality.reducedMotion ? 0 : t * .84 + i * .53)
        prop.position.y = .045 + strike * .52
        prop.position.z = -.15 * focus + strike * .9 - pull * .16
        if (slots[i].frozen) prop.rotation.y = -Math.sign(group.position.x) * .2
        prop.rotation.z = 0
        prop.scale.setScalar(Math.max(0.001, size * enemySize(slots[i])))
        if (slots[i].frozen) prop.scale.multiplyScalar(.84)
      }
      if (id === 'item_bow') {
        prop.position.y += 0.09
        prop.position.x = 0.11
        prop.rotation.z += 1.12
      }
      if (!slots[i].actor) prop.rotation.x += strike * 0.42 - pull * 0.28
      shade.scale.setScalar(size * (loot ? 0.8 : 1))
      if (doubleGold && (id === 'coin' || id === 'chest')) {
        slots[i].wealth ??= wealthGlow()
        slots[i].wealth.update(slots[i], now, quality.reducedMotion, entrance)
      }
    }
    trail.visible = false
    const jabPhase = (now - jabStart) / jabTime
    const phase = elapsed / swingTime
    const punch = hit > 0 && punchSide !== 0 && !weapon
    const punchPose = punch && !quality.reducedMotion ? fistPose(phase) : 0
    const punchReach = punch ? fistReach(phase) : 0
    for (const { part, sleeve, s, glove } of arms) {
      const reaching = punch ? punchSide : attack || actionIndex % 2 !== 0 ? 1 : -1
      // Blend the left jab with any remaining recovery from the first attack.
      const jab = s === -1 && jabPhase >= 0 && jabPhase < 1
      const striking = jab || (punch && s === punchSide)
      const strikePose = jab ? Math.max(punchPose, fistPose(jabPhase)) : punchPose
      const extension = Math.max(s === punchSide ? punchReach : 0, jab ? fistReach(jabPhase) : 0)
      const swing = striking ? extension : s === reaching ? hit : 0
      const holding = s === 1 && weapon
      const drawing = s === -1 && hold
      let closure = holding ? 1 : drawing ? .96 : .65 + (attack ? .35 : -.65) * swing
      let motion, progress = phase, blend = holding || quality.reducedMotion ? 1 : Math.max(drawing || 0, swing)
      const ready = !weapon && glove?.forearm && !quality.reducedMotion && s === -1 ? .78 * (1 - swing) : 0
      const guard = glove?.forearm ? T.MathUtils.lerp(ready, striking ? 0 : 1, strikePose) : 0
      if ((!weapon || jab) && glove?.forearm) {
        // Close the fingers before extending the arm. Keep the fist shut through contact.
        const flex = quality.reducedMotion ? 0 : T.MathUtils.smoothstep(Math.sin(t * 1.68 + s * .55), -.62, .75)
        motion = 'Fist'
        blend = Math.max(flex, strikePose, swing)
        closure = 1
      } else if (swing && !quality.reducedMotion) {
        if (jab) {
          motion = 'PunchL'
          progress = jabPhase
          closure = 1
        } else if (!attack) motion = holding ? undefined : 'PickUp'
        else if (holding) motion = axe ? 'Chop' : ['Slash', 'Backhand', 'Thrust'][actionIndex % 3]
        else motion = s === 1 ? 'PunchR' : 'PunchL'
      } else if (drawing && !quality.reducedMotion) {
        motion = flight >= 0 ? 'BowRelease' : draw < 1 ? 'BowDraw' : 'BowAim'
        progress = flight >= 0 ? flight / flightTime : draw < 1 ? elapsed / drawTime : (elapsed - drawTime) % 2400 / 2400
      }
      glove?.pose(t, closure, blend, motion, progress, guard)
      const side = actionIndex === center ? 0 : actionIndex % 2 === 0 ? -1 : 1
      const chopping = axe && weapon && s === 1
      const scale = .385 + lift * .042
      part.scale.set(s * scale, scale, scale)
      part.position.set(
        s * (camera.aspect * 0.73 - swing * camera.aspect * 0.6) +
          swing * side * camera.aspect * 0.35 +
          0.039 * sway,
        -0.696 - .062 * narrow * (1 - swing) * (1 - hold) +
          (0.265 + (actionIndex === center ? 0.14 : actionIndex < 2 ? 0.28 : 0)) * swing +
          0.08 * lift +
          0.105 * s * sway,
        -2 - 0.42 * swing + 0.14 * s * bob,
      )
      // Lower the first-person hands by 2 CSS pixels before blending toward attack targets.
      part.position.y += 2 * 2 * part.position.z / (height * camera.projectionMatrix.elements[5])
      part.rotation.set(
        -0.18 - (chopping ? 0.67 : 0.36) * swing + 0.18 * s * bob,
        s * .64,
        s * (0.23 + swing * 0.29) + sway * 0.17,
      )
      // Keep the resting blade clear of the closest target. Blend back into
      // the original grip as the hand reaches for the point of impact.
      if (holding && equipped === 'item_shot_sword') {
        part.position.x += .1 * camera.aspect * (1 - swing)
        part.rotation.z -= .45 * (1 - swing)
      }
      if (chopping) part.position.y -= .09 * (1 - swing)
      if (holding && weapon === scroll?.root) {
        const reach = Math.sin(Math.PI * T.MathUtils.clamp((now - castStart) / 820, 0, 1))
        part.position.x -= camera.aspect * (.09 + .42 * reach)
        part.position.y += .06 + .23 * reach
        part.rotation.x -= .38 * reach
      }
      if (glove?.forearm) {
        part.position.x -= s * Math.min(.12, camera.aspect * .2) * (1 - swing) * (1 - hold)
        part.rotation.x += .46 * (1 - swing) * (1 - hold) * (holding ? 0 : 1)
        const power = striking ? strikePose * (.24 + .76 * extension) : 0
        glove.root.scale.setScalar(.79 + .1 * power)
        glove.wrist.scale.setScalar(1 + .85 * power)
        if (guard) {
          part.position.x += s * .022 * guard
          part.position.y += .19 * guard
          part.rotation.set(
            T.MathUtils.lerp(part.rotation.x, 1.47, guard),
            T.MathUtils.lerp(part.rotation.y, s * .12, guard),
            T.MathUtils.lerp(part.rotation.z, s * -.66, guard))
        }
        if (striking) {
          part.rotation.set(
            T.MathUtils.lerp(part.rotation.x, .60, strikePose),
            T.MathUtils.lerp(part.rotation.y, s * .68, strikePose),
            T.MathUtils.lerp(part.rotation.z, s * 1.14, strikePose))
          part.position.z += .12 * (strikePose - extension)
          const target = slots[actionIndex]
          if (jab || target?.enemy) {
            // Aim the front knuckles at the target, compensating for the oversized fist.
            if (jab) contact.copy(jabTarget)
            else target.group.localToWorld(contact.set(0, target.boss ? 1.35 : .9, 0))
            camera.worldToLocal(contact)
            edge.set(-.012, .03, -.18).multiplyScalar(glove.wrist.scale.x)
              .add(glove.forearm.parent.position).multiply(glove.root.scale)
              .multiply(part.scale).applyQuaternion(part.quaternion)
            contact.multiplyScalar((part.position.z + edge.z) / contact.z).sub(edge)
            part.position.lerp(contact, extension * extension)
          }
        }
      }
      if (holding && motion && glove?.forearm) {
        // The weapon shares the wrist rotation. Keep the hit test in the same space.
        glove.wrist.quaternion.slerp(neutralWrist, .72)
        part.quaternion.multiply(glove.wrist.quaternion)
        glove.wrist.quaternion.identity()
      }
      if (s === 1 && bow) {
        part.position.x -= (0.17 + (side > 0 ? 0.82 : 0.09) * hold) * camera.aspect
        part.position.y += .088 * hold - .035
        part.rotation.y += 0.28
        weapon.quaternion.copy(restRotation)
        const arrow = bow.arrow
        arrow.scale.setScalar(1)
        arrow.quaternion.identity()
        bow.draw(draw * (1 - T.MathUtils.smoothstep(flight, 0, 48)))
        if (shooting) {
          const target = slots[actionIndex].group
          aim.set(missed ? -Math.sign(target.position.x) * 1.12 : 0, slots[actionIndex].boss ? 1.35 : 0.9, 0)
          target.localToWorld(aim)
          part.worldToLocal(contact.copy(aim))
          weapon.quaternion.slerp(aimedRotation.setFromUnitVectors(forward, contact.normalize()), hold)
          arrow.getWorldPosition(nock)
          camera.worldToLocal(nock)
          nock.x -= 0.082
          nock.y -= 0.065
          if (flight >= 0 && flight <= flightTime) {
            // Keep the trajectory fixed in world space as the hands lower.
            const progress = flight / flightTime
            const zoom = 1 + progress * 1.25
            contact.subVectors(aim, launch).normalize()
            const length = Math.min(1.75, progress * launch.distanceTo(aim))
            trail.visible = true
            trail.scale.y = length
            trail.quaternion.setFromUnitVectors(up, contact)
            trail.position.lerpVectors(launch, aim, progress).addScaledVector(contact, -length / 2)
            arrow.parent.worldToLocal(aim)
            arrow.parent.worldToLocal(arrow.position.copy(launch))
            aim.sub(arrow.position)
            const travel = aim.length() - 1.324 * zoom
            arrow.quaternion.setFromUnitVectors(forward, aim.normalize())
            arrow.position.addScaledVector(aim, progress * travel)
            arrow.scale.setScalar(zoom)
          } else if (flight > flightTime) arrow.scale.setScalar(0.001)
        }
      } else if (s === -1 && hold) {
        part.position.lerp(nock, hold)
      }
      const fencing = s === 1 && equipped === 'item_shot_sword' && weapon?.isGroup
      if (chopping || (fencing && attack && swing > 0)) {
        const target = slots[attack && swing > 0 ? actionIndex : enemyIndex]
        // Point the cutting edge down the trail, then turn into the selected lane.
        const bearing = target
          ? Math.atan2(
              target.group.position.x - camera.aspect * 0.73,
              camera.position.z - target.group.position.z - 2,
            )
          : 0
        if (chopping) weapon.rotation.y = Math.PI / 2 - part.rotation.y - bearing + 0.32 + 0.19 * (1 - swing)
        if (attack && swing > 0 && target) {
          // Match the projected edge to the enemy while keeping the hand in camera space.
          contact.set(0, (fencing ? 0.86 : 0.69) * (slots[actionIndex]?.boss ? bossScale : 1), 0).multiply(target.group.scale).add(target.group.position)
          camera.worldToLocal(contact)
          edge
            .set(chopping ? 0.455 : -0.08, chopping ? 0.54 : 1.08, 0)
            .applyQuaternion(weapon.quaternion)
            .add(weapon.position)
            .multiplyScalar(scale)
            .applyQuaternion(part.quaternion)
          contact.multiplyScalar((part.position.z + edge.z) / contact.z).sub(edge)
          part.position.lerp(contact, swing * swing)
        }
      }
      // Hands are camera children, so lower them separately as the view tilts up.
      part.position.y -= 1.5 * rise
      // Keep the sleeve attached to the moving wrist and extend it off camera.
      elbow.set(s * camera.aspect * 1.42, -1.35, -1.04)
      if (glove?.forearm) {
        // Convert the camera-space elbow to the mirrored glove's bind space.
        elbow.sub(part.position).applyQuaternion(inverseHand.copy(part.quaternion).invert())
          .divide(part.scale).divide(glove.root.scale).sub(glove.forearm.parent.position).normalize()
        glove.forearm.quaternion.setFromUnitVectors(sleeveAxis, elbow)
        continue
      }
      wrist.set(0.04, -0.08, 0.193).multiply(part.scale).applyQuaternion(part.quaternion).add(part.position)
      sleeve.position.copy(wrist)
      sleeve.scale.setScalar(scale)
      sleeve.quaternion.setFromUnitVectors(up, wrist.sub(elbow).normalize())
    }
    effects.draw(scene, camera)
    // Keep the turn locked until the last frame of the fall has been drawn.
    if (deathPhase === 1) {
      death.resolve()
      death = null
    }
    if (death || overlay.hidden || overlay.inert || trip?.onCovered) tick = requestAnimationFrame(frame)
  }
  const overlay = document.querySelector('#modal')
  new MutationObserver(() => {
    if (visible && (overlay.hidden || overlay.inert) && !tick) tick = requestAnimationFrame(frame)
  }).observe(overlay, { attributeFilter: ['hidden', 'inert'] })
  document.addEventListener('visibilitychange', () => {
    if (visible && !tick && !document.hidden) tick = requestAnimationFrame(frame)
  })
  return {
    async portrait(host, ids) {
      await Promise.all(actors.preload(ids))
      if (!host.isConnected || ids.some(id => !actors.request(id))) return
      // Share one transparent canvas across chapters and results, independent of the board camera.
      portraitRenderer ??= new T.WebGLRenderer({ alpha: true, antialias: true })
      const painter = portraitRenderer
      painter.setSize(720, 380, false)
      const cast = new T.Scene()
      const lens = new T.OrthographicCamera(-2.1, 2.1, 2.18, -.04, .1, 20)
      lens.position.z = 6
      cast.add(sun.clone(), rim.clone(), new T.HemisphereLight(0xfffaff, 0xffdfb5, 1.6))
      const players = ids.map((id, i) => {
        const actor = actors.character(id)
        actor.root.position.x = (i - (ids.length - 1) / 2) * 1.38
        actor.root.rotation.y = (i ? -1 : 1) * (ids.length > 1 ? .46 : .24)
        cast.add(actor.root)
        return actor
      })
      host.append(painter.domElement)
      host.classList.add('rendered')
      let last = 0
      function render(now) {
        if (!host.isConnected || painter.domElement.parentNode !== host || host.closest('[hidden]')) return
        if (now - last > 33 || !last) {
          players.forEach((p, i) => p.pose(now / 1500 + i * .7))
          painter.render(cast, lens)
          last = now
        }
        if (!quality.reducedMotion) requestAnimationFrame(render)
      }
      render(performance.now())
    },
    preloadBoard,
    preloadLocation(zone, reconnect = false) {
      if (reconnect) actors.retryFailed()
      return actors.preload(path.landmarks(zone))
    },
    locationReady(zone) {
      return actors.ready(path.landmarks(zone))
    },
    sync,
    drawNow() {
      if (!visible || document.hidden) return
      if (tick) cancelAnimationFrame(tick)
      resize()
      frame(performance.now())
    },
    teleport(painting) {
      // Copy in the same task as rendering, before WebGL clears its back buffer.
      effects.draw(scene, camera)
      return effects.teleport(painting, land)
    },
    skipTravel() { roadOffset += stride },
    cast() { castStart = performance.now() },
    finishAttack(id) {
      attack = false
      equip(id)
    },
    setTheme,
    hide() {
      clearPassing()
      visible = false
    },
    depart() {
      if (!visible || !overlay.hidden) return
      return new Promise(resolve => {
        trip = { start: performance.now(), departing: true, onCovered: resolve }
        if (!tick) tick = requestAnimationFrame(frame)
      })
    },
    travel(chapter, step) {
      trip = { start: performance.now(), chapter, step }
    },
    descend(duration) {
      if (trip?.chapter) Object.assign(trip, { exit: performance.now(), duration })
    },
    settle() {
      if (passing) {
        for (const slot of slots) {
          if (!slot.previewBoss) continue
          approach(slot, 1)
          slot.previewBoss = false
        }
        clearPassing()
        prepareAhead()
      }
      if (trip && !trip.departing) roadOffset += stride
      trip = null
      land.style.removeProperty('transform')
    },
    release(miss) {
      bow?.arrow.getWorldPosition(launch)
      missed = miss
      released = performance.now()
      return flightTime + (miss ? 0 : 100)
    },
    cancelAttack() {
      attack = false
      slash = -1000
      equip(equipped)
    },
    recoil() {
      if (quality.reducedMotion || !slots[actionIndex]?.actor) return 0
      recoilStart = performance.now()
      return recoilTime
    },
    counter() {
      if (quality.reducedMotion || !slots[actionIndex]?.actor) return 180
      // Bosses take the hit before countering, so they don't dodge it as well.
      const dodge = slots[actionIndex].boss ? 0 : dodgeTime
      counterStart = performance.now() + dodge
      return counterTime + dodge
    },
    finishingJab() {
      if (quality.reducedMotion || !arms[1].glove) return 0
      const target = slots[actionIndex]
      target.group.localToWorld(jabTarget.set(0, target.boss ? 1.35 : .9, 0))
      jabStart = performance.now()
      return jabTime / 2
    },
    defeat() {
      const slot = slots[actionIndex]
      if (quality.reducedMotion || !slot?.actor) return
      return new Promise(resolve => {
        death = { actor: slot.actor, start: performance.now(), resolve }
        if (!tick) tick = requestAnimationFrame(frame)
      })
    },
    openChests(indices, skipped) {
      const start = performance.now()
      return new Promise(resolve => {
        function open(now) {
          if (skipped()) return resolve()
          const t = T.MathUtils.clamp((now - start) / 510, 0, 1)
          const lift = T.MathUtils.smoothstep(t, .10, .78)
          const settle = T.MathUtils.smoothstep(t, .78, 1)
          for (const i of indices) slots[i].opened = lift * 1.07 - settle * .07
          // Let the fully open pose render before emitting any rewards.
          if (t === 1) requestAnimationFrame(() => resolve())
          else requestAnimationFrame(open)
        }
        requestAnimationFrame(open)
      })
    },
    take(i) {
      const slot = slots[i]
      const point = new T.Vector3()
      if (slot.prop) slot.prop.getWorldPosition(point)
      else slot.group.localToWorld(point.set(0, .82, 0))
      point.project(camera)
      const rect = canvas.getBoundingClientRect()
      slot.taken = performance.now()
      return { x: rect.left + (1 + point.x) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 }
    },
    animate(i, fight, lastUse) {
      jabStart = recoilStart = counterStart = -Infinity
      released = Infinity
      missed = false
      actionIndex = i
      // Remember the striking hand through the entire recovery, even if sync
      // clears the enemy or changes the equipment before the swing ends.
      punchSide = !weapon && fight ? (i !== center && i % 2 === 0 ? -1 : 1) : 0
      attack = fight
      slash = performance.now()
      return fight && bow ? drawTime : lastUse ? swingTime : 235
    },
  }
}
