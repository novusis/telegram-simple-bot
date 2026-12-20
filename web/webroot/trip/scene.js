import * as T from './vendor/three.module.min.js'
import { roadside, journey, glow } from './journey.js?v=15'
import { model } from './models.js?v=15'

export function createStage(canvas, targets) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true })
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
  ground.material.transparent = true
  ground.renderOrder = -3
  // Fade only the distant paving into the painting. Tall props can cross the skyline.
  ground.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      'diffuseColor.a *= 1.0 - smoothstep(9.5, 14.0, vViewPosition.z);\n#include <opaque_fragment>',
    )
  }
  const path = roadside(scene, ground)
  const land = document.querySelector('#land')
  let trip = null
  const floorY = -0.27
  const rowZ = (i) => (i < 2 ? -2.05 : 0.94)
  const shadowPlane = new T.PlaneGeometry(2, 1.5)
  const shadowMaterial = new T.MeshBasicMaterial({
    map: glow,
    color: 0x201021,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  })
  const slots = targets.map((button, i) => {
    const group = new T.Group()
    const shade = new T.Mesh(shadowPlane, shadowMaterial)
    shade.rotation.x = -Math.PI / 2
    group.add(shade)
    scene.add(group)
    return { group, shade, button, i }
  })
  let actors, equipped, bow
  const drawTime = 320, flightTime = 255, counterTime = 390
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
    const fallback = model('hand')
    part.add(fallback)
    camera.add(part, sleeve)
    return { part, sleeve, fallback, s: i === 0 ? 1 : -1 }
  })
  const wrist = new T.Vector3(),
    elbow = new T.Vector3(),
    up = new T.Vector3(0, 1, 0)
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
    attack = false
  let width, height
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h || (width === w && height === h)) return
    width = w
    height = h
    renderer.setPixelRatio(Math.min(2, devicePixelRatio, Math.sqrt(1150000 / (w * h))))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.fov = 55
    camera.updateProjectionMatrix()
    camera.position.set(0, 4.8, 6.2)
    camera.rotation.x = -0.55
    camera.updateMatrixWorld()
    const scale = Math.min(1, camera.aspect / 0.552)
    for (const { group, i, button } of slots) {
      const far = i < 2
      group.position.set((i % 2 ? 1 : -1) * (far ? 1.33 : 1.01) * scale, floorY, rowZ(i))
      group.scale.setScalar((far ? 1.19 : 0.935) * scale)
      const p = group.position.clone().project(camera)
      button.style.left = (p.x + 1) * 50 + '%'
      button.style.top = (1 - p.y) * 50 + '%'
      button.style.height = scale * 18 + '%'
    }
  }
  new ResizeObserver(resize).observe(canvas)
  // Share one sweep across the loot meshes without changing held gear or scenery.
  const sweep = { value: 0 }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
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
  function display(slot) {
    const { id, group } = slot
    if (slot.prop) group.remove(slot.prop)
    slot.shade.visible = id !== 'empty'
    slot.actor = null
    if (!actors?.request(id)) {
      slot.prop = model(id)
    } else if (id.startsWith('enemy')) {
      slot.cast ??= new Map()
      if (!slot.cast.has(id)) slot.cast.set(id, actors.enemy(id))
      slot.actor = slot.cast.get(id)
      slot.prop = slot.actor.root
    } else {
      if (id === 'item_bow') slot.bowDrop ??= actors.prop(id)
      slot.prop = id === 'item_bow' ? slot.bowDrop : actors.prop(id)
    }
    if (slot.loot) slot.prop.traverse(mesh => polish(mesh, !id.startsWith('item_')))
    slot.prop.visible = id !== 'empty'
    group.add(slot.prop)
  }
  function equip(id) {
    bow = null
    equipped = id
    axe = id === 'item_woodcutters_ax'
    arms[0].fallback.geometry = model(id ? 'grip' : 'hand').geometry
    if (weapon) hand.remove(weapon)
    weapon = null
    if (!id) return
    const loaded = actors?.request(id)
    if (loaded && id === 'item_bow') {
      arms[0].archery ??= actors.bow()
      bow = arms[0].archery
      weapon = bow.root
    } else {
      weapon = loaded ? actors.prop(id, true) : model(id === 'item_bow' ? 'item_bow_held' : id)
    }
    if (!loaded) weapon.position.y = axe ? 0.045 : id === 'item_bow' ? 0 : 0.215
    if (id === 'item_bow') {
      if (!loaded) {
        const arrow = model('arrow')
        const string = new T.Group()
        arrow.position.set(0.65, -0.285, -0.082)
        string.add(arrow)
        weapon.add(string)
        bow = {
          root: weapon, arrow: string,
          draw(amount) { string.position.set(-0.65 - 0.26 * amount, 0.285, 0.082) },
        }
      }
      weapon.rotation.set(0.18, 1.5, 0.12, 'YZX')
      restRotation.copy(weapon.quaternion)
    }
    if (id === 'item_shot_sword') weapon.rotation.x = loaded ? -0.32 : -0.55
    hand.add(weapon)
  }
  const actorsReady = import('./actors.js?v=5')
    .then(({ createActors }) => {
      actors = createActors(id => {
        if (id === 'glove') {
          for (const arm of arms) {
            arm.glove = actors.glove()
            arm.fallback.visible = false
            arm.part.add(arm.glove.root)
          }
        }
        // The player may already be in a different zone or have switched weapons.
        for (const slot of slots) if (slot.id === id) display(slot)
        if (equipped === id) equip(id)
        path.refresh(id)
      })
      actors.request('glove')
      path.connect(actors)
      for (const slot of slots) actors.request(slot.id)
      actors.request(equipped)
    })
    .catch(error => console.warn('Using procedural models', error))
  function sync(state, prev) {
    attack = false
    counterStart = -Infinity
    visible = true
    resize()
    const next = !prev || prev.step !== state.step
    setTheme(state.zone)
    for (const slot of slots) {
      const id = state.slots[slot.i]
      if (!next && slot.id === id) continue
      slot.id = id
      slot.loot = id.startsWith('item_') || ['live', 'coin', 'armor', 'energy', 'chest'].includes(id)
      slot.building = ['shop', 'items_shop', 'slot_machine'].includes(id)
      if (slot.building) slot.yaw = (Math.random() - 0.5) * 0.38
      slot.birth = performance.now()
      display(slot)
    }
    enemyIndex = state.slots.findIndex((k) => state.enemies[k])
    equip(state.bag.find((i) => i.active)?.id)
    if (!tick) tick = requestAnimationFrame(frame)
  }
  function setTheme(zone) {
    path.setZone(zone)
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
    ground.material.color.set(tint)
    rim.color.set(tint)
    light.color.set([5, 6, 8, 11, 12, 15].includes(zone) ? 0x9bcfff : 0xfffaff)
  }
  function frame(now) {
    tick = 0
    if (!visible || document.hidden) return
    const t = now * 0.001
    const move = trip ? journey(Math.max(0, (now - trip.start) / 1000), trip.chapter, trip.step) : null
    const lift = move?.lift || 0,
      bob = move?.bob || 0,
      sway = move?.sway || 0
    const stride = move?.offset || 0
    path.update(t, stride, camera.aspect)
    const elapsed = now - slash
    const shooting = bow && attack
    const flight = now - released
    const draw = shooting ? T.MathUtils.smoothstep(elapsed, 0, drawTime) : 0
    const hold = draw * (1 - T.MathUtils.smoothstep(flight, 0, flightTime))
    const counter = (now - counterStart) / counterTime
    const windup = Math.sin(Math.PI * T.MathUtils.clamp(counter / 0.58, 0, 1))
    const lunge = T.MathUtils.smoothstep(counter, 0.44, 0.94) * (1 - T.MathUtils.smoothstep(counter, 1, 1.35))
    const hit = !shooting && elapsed > 0 && elapsed < 330 ? Math.sin((Math.PI * elapsed) / 330) : 0
    const impact = attack ? hit : 0
    camera.position.set(
      sway * 0.113,
      4.8 - 2.86 * lift + 0.082 * bob + Math.sin(t * 2.2) * 0.023 - hit * 0.15,
      6.2 - 0.22 * impact,
    )
    camera.rotation.set(
      -0.55 + lift * 0.43 + 0.014 * bob - 0.02 * impact,
      (move?.direction || 0) * 0.035 * sway,
      0.021 * sway + 0.032 * impact,
    )
    if (move) {
      land.style.transform = `translateX(${-sway * 1.3}%) scale(${1 + 0.31 * lift})`
    }
    const positions = motes.attributes.position
    for (let i = 0; i < positions.count; i++) {
      const y = dots[3 * i + 1] + t * fallSpeed
      const z = dots[3 * i + 2] + stride
      positions.setXYZ(
        i,
        dots[i * 3] + 0.34 * Math.sin(i + t * 0.82),
        y - 8 * Math.floor((y + 1) / 8),
        z - 13 * Math.floor((z + 9) / 13),
      )
    }
    positions.needsUpdate = true
    sweep.value = reduced.matches ? -10 : (t % 3.2) * 2.9 - 1.3
    for (const { group, prop, id, i, birth, shade, loot, building, yaw } of slots) {
      group.position.z = rowZ(i) + (move?.approach || 0)
      group.position.y = floorY - (move ? 1.86 * (1 - move.fade) : 0)
      group.visible = !move || move.fade > 0
      if (!prop.visible) continue
      const weaponDrop = id.startsWith('item_') && id !== 'item_smarty_hat'
      const a = t * 2.7 + (loot ? 0 : i * 2)
      const pop = T.MathUtils.clamp((now - birth) / 370, 0, 1)
      const intro = 1 - (1 - pop) ** 3 * Math.cos(pop * 5)
      const selected = i === actionIndex
      const reaction = shooting
        ? missed ? 0 : Math.sin(Math.PI * T.MathUtils.clamp((flight - flightTime) / 180, 0, 1))
        : hit
      const focus = selected ? reaction : 0
      const strike = selected ? lunge : 0
      const pull = selected ? windup : 0
      const size = (loot ? 0.89 : 1) * intro * (1 - focus * 0.31)
      prop.position.x = -group.position.x * strike * 0.65
      prop.position.z = focus * (loot ? 0.52 : -0.31) + strike * 1.65 - pull * 0.32
      prop.scale.setScalar(Math.max(0.001, size))
      prop.position.y = loot ? 0.82 + 0.084 * Math.sin(a) : building ? 0.055 : 0.055 + 0.025 * Math.sin(a)
      prop.position.y += strike * 1.02 - pull * 0.1
      prop.rotation.y =
        (building ? yaw : (id === 'coin' ? 0.75 : 0.24) * Math.sin(a * 0.65)) - Math.sign(group.position.x) * 0.139
      prop.rotation.x = (id === 'slot_machine' ? -0.49 : loot ? -0.43 : -0.18) - focus * 0.41
      prop.rotation.z = building ? 0 : (weaponDrop ? -0.56 : 0) + 0.052 * Math.sin(a)
      if (slots[i].actor) {
        slots[i].actor.pose(t + i * 0.53, focus, pull, strike)
        prop.scale.setScalar(Math.max(0.001, size * (id === 'enemy_devil' ? 0.78 : 0.81)))
        prop.rotation.x = -0.29
      }
      if (id === 'item_bow') {
        prop.position.y += 0.09
        prop.position.x = 0.11
        prop.rotation.z += 1.12
      }
      if (!slots[i].actor) prop.rotation.x += strike * 0.42 - pull * 0.28
      shade.scale.setScalar(size * (loot ? 0.8 : 1))
    }
    trail.visible = false
    for (const { part, sleeve, s, glove } of arms) {
      const reaching = attack || actionIndex % 2 !== 0 ? 1 : -1
      const swing = s === reaching ? hit : 0
      glove?.pose(s === 1 && weapon ? 1 : 0.83 + 0.07 * Math.sin(t * 2 + s) + (attack ? 0.1 : -0.72) * swing)
      const side = actionIndex % 2 === 0 ? -1 : 1
      const chopping = axe && s === 1
      const scale = 0.355 + lift * 0.042
      part.scale.set(s * scale, scale, scale)
      part.position.set(
        s * (camera.aspect * 0.73 - swing * camera.aspect * 0.6) +
          swing * side * camera.aspect * 0.35 +
          0.039 * sway,
        -0.801 +
          Math.sin(t * 2 + s) * 0.015 +
          (0.37 + (actionIndex < 2 ? 0.28 : 0)) * swing +
          0.08 * lift +
          0.105 * s * sway,
        -2 - 0.42 * swing + 0.14 * s * bob,
      )
      part.rotation.set(
        -0.18 - (chopping ? 0.67 : 0.36) * swing + 0.18 * s * bob,
        s * 0.64,
        s * (0.23 + swing * 0.29) + sway * 0.17,
      )
      if (s === 1 && bow) {
        part.position.x -= (0.17 + (side > 0 ? 0.82 : 0.09) * hold) * camera.aspect
        part.position.y += 0.075 + 0.37 * hold
        part.rotation.y += 0.28
        weapon.quaternion.copy(restRotation)
        const arrow = bow.arrow
        arrow.scale.setScalar(1)
        arrow.quaternion.identity()
        bow.draw(draw * (1 - T.MathUtils.smoothstep(flight, 0, 48)))
        if (shooting) {
          const target = slots[actionIndex].group
          aim.set(missed ? -Math.sign(target.position.x) * 1.12 : 0, 0.9, 0)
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
        glove?.pose(0.96)
      }
      const fencing = s === 1 && equipped === 'item_shot_sword' && weapon.isGroup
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
          contact.set(0, fencing ? 0.86 : 0.69, 0).multiply(target.group.scale).add(target.group.position)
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
      // Keep the sleeve attached to the moving wrist and extend it off camera.
      wrist.set(0.04, -0.08, 0.193).multiply(part.scale).applyQuaternion(part.quaternion).add(part.position)
      elbow.set(s * camera.aspect * 1.42, -1.35, -1.04)
      sleeve.position.copy(wrist)
      sleeve.scale.setScalar(scale)
      sleeve.quaternion.setFromUnitVectors(up, wrist.sub(elbow).normalize())
    }
    renderer.render(scene, camera)
    if (overlay.hidden) tick = requestAnimationFrame(frame)
  }
  const overlay = document.querySelector('#modal')
  new MutationObserver(() => {
    if (visible && overlay.hidden && !tick) tick = requestAnimationFrame(frame)
  }).observe(overlay, { attributeFilter: ['hidden'] })
  document.addEventListener('visibilitychange', () => {
    if (visible && !tick && !document.hidden) tick = requestAnimationFrame(frame)
  })
  return {
    async preload(state, zone) {
      await actorsReady
      return actors?.preload([
        'glove', 'coin', 'live', 'armor', 'enemy', path.landmark(zone),
        ...state.slots, ...state.bag.map(item => item.id),
      ]) ?? []
    },
    sync,
    setTheme,
    hide() {
      visible = false
    },
    travel(chapter, step) {
      trip = { start: performance.now(), chapter, step }
    },
    settle() {
      trip = null
      land.style.removeProperty('transform')
    },
    release(miss) {
      bow?.arrow.getWorldPosition(launch)
      missed = miss
      released = performance.now()
      return flightTime + (miss ? 0 : 100)
    },
    cancelShot() {
      attack = false
      slash = -1000
    },
    counter() {
      counterStart = performance.now()
      return counterTime
    },
    animate(i, fight) {
      counterStart = -Infinity
      released = Infinity
      missed = false
      actionIndex = i
      attack = fight
      slash = performance.now()
      return fight && bow ? drawTime : 235
    },
  }
}
