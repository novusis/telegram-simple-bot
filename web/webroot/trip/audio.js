let context,
  master,
  backing,
  enabled = true
try {
  enabled = localStorage.getItem('trip-audio') !== 'off'
} catch {}
document.body.classList.toggle('muted', !enabled)
function note(hz, delay, duration, type = 'sine', vol = 0.1, end = hz) {
  if (!enabled || context?.state !== 'running') return
  const osc = context.createOscillator(),
    gain = context.createGain(),
    t = context.currentTime + delay
  osc.type = type
  osc.frequency.setValueAtTime(hz, t)
  osc.frequency.exponentialRampToValueAtTime(end, t + duration)
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration)
  osc.connect(gain).connect(master)
  osc.start(t)
  osc.stop(t + duration + 0.01)
}
export function wake() {
  if (!window.AudioContext || !enabled) return
  if (!context) {
    context = new AudioContext()
    master = context.createGain()
    master.connect(context.destination)
    backing = startScore(context, master)
    document.addEventListener('visibilitychange', () => (document.hidden ? context.suspend() : wake()))
  }
  context.resume().catch(() => {})
}
export function sound(id) {
  if (id === 'sound') {
    enabled = !enabled
    if (master) master.gain.value = +enabled
    document.body.classList.toggle('muted', !enabled)
    try {
      localStorage.setItem('trip-audio', enabled ? 'on' : 'off')
    } catch {}
    wake()
  }
  if (!enabled || context?.state !== 'running') return
  if (['victory', 'damage', 'end'].includes(id)) {
    const now = context.currentTime
    backing.cancelScheduledValues(now)
    backing.setTargetAtTime(0.2, now, 0.025)
    backing.setTargetAtTime(0.78, now + (id === 'end' ? 1.55 : 0.42), 0.23)
  }
  if (id === 'victory') {
    for (const [i, hz] of [587, 784, 988, 1175].entries()) {
      note(hz, i * 0.078, 0.55, 'triangle', 0.105)
      note(hz * 2, i * 0.078, 0.31, 'sine', 0.027)
    }
    note(392, 0.234, 0.83, 'sine', 0.094)
  } else if (id === 'damage') {
    note(168, 0, 0.38, 'triangle', 0.22, 47)
    note(370, 0.02, 0.29, 'triangle', 0.12, 175)
    note(247, 0.14, 0.46, 'triangle', 0.125, 98)
  } else if (id === 'end') {
    for (const [i, hz] of [392, 330, 247, 196, 165].entries()) {
      note(hz, i * 0.25, 1.36, 'triangle', 0.132)
      note(hz / 2, i * 0.25, 1.52, 'sine', 0.115)
    }
  } else if (id === 'fight') {
    note(440, 0, 0.17, 'triangle', 0.16, 64)
    note(123, 0.09, 0.2, 'triangle', 0.12, 42)
  } else if (id === 'walk') {
    note(125, 0, 0.14, 'triangle', 0.14, 37)
    note(113, 0.15, 0.16, 'triangle', 0.14, 44)
  } else {
    const notes = {
      chapter: [392, 494, 587, 784, 988, 1175],
      play: [392, 494, 587, 784],
      loot: [880, 1319, 1760],
      spin: [440, 554, 659],
      stop0: [392],
      stop1: [494],
      stop2: [587],
    }
    ;(notes[id] || [527]).forEach((f, i) => note(f, i * 0.075, 0.32, 'sine', 0.108))
  }
}

// Timers are cancelled on skip so no footsteps leak into combat.
export function footsteps(chapter, reduced) {
  const timers = []
  if (chapter) sound('chapter')
  if (!reduced) {
    const beats = chapter ? [110, 460, 840, 1230, 1630, 2100, 2530] : [90, 365, 648]
    beats.forEach((ms, i) =>
      timers.push(
        setTimeout(() => {
          note(i % 2 ? 113 : 95, 0, 0.145, 'triangle', 0.135, 32)
          note(530, 0.025, 0.074, 'triangle', 0.021, 104)
        }, ms),
      ),
    )
  }
  return () => timers.forEach(clearTimeout)
}

// Six eighth notes per bar. Positive MIDI pitches start a note, -1 holds it, 0 rests.
const theme = [
  [71, -1, 69, 67, -1, 62],
  [64, -1, 67, 69, -1, 71],
  [72, -1, 71, 67, 64, 62],
  [69, -1, -1, 0, 62, 66],
  [67, -1, 71, 74, -1, 76],
  [74, 71, 67, 64, -1, 67],
  [69, -1, 67, 66, -1, 64],
  [67, -1, -1, -1, 0, 0],
  [0, 71, 74, 76, -1, 79],
  [78, -1, 74, 71, -1, 69],
  [67, -1, 64, 67, 71, 72],
  [74, -1, -1, 0, 71, 74],
  [76, -1, 74, 72, -1, 67],
  [71, -1, 69, 67, -1, 64],
  [66, 67, 69, 74, -1, 66],
  [67, -1, -1, 0, 62, 69],
]
// Bass, then three close voices. Keep the motif in the same key as the game chimes.
const chords = {
  G: [43, 55, 59, 62],
  Em: [40, 55, 59, 64],
  C: [36, 55, 60, 64],
  D: [38, 54, 57, 62],
  Am: [45, 57, 60, 64],
  Bm: [47, 54, 59, 62],
}
const changes = ['G', 'Em', 'C', 'D', 'G', 'C', 'D', 'G', 'Em', 'Bm', 'C', 'G', 'Am', 'Em', 'D', 'G']
const landscapes = [
  'wood',
  'wood',
  'ice',
  'sand',
  'ice',
  'wood',
  'cave',
  'sand',
  'ice',
  'wood',
  'sand',
  'cave',
  'ice',
  'cave',
  'sand',
  'cave',
  'ice',
]
let zone = 0,
  mode = 'travel'
export function music(location, scene = 'travel') {
  zone = location
  mode = scene
}

function startScore(ctx, output) {
  const bus = ctx.createGain()
  bus.gain.value = 0.78
  bus.connect(output)
  const echo = ctx.createDelay()
  const wet = ctx.createGain()
  wet.gain.value = 0.16
  echo.connect(wet).connect(bus)
  const voice = (...weights) =>
    ctx.createPeriodicWave(new Float32Array(weights.length + 1), new Float32Array([0, ...weights]))
  const flute = voice(1, 0.18, 0.08, 0.014, 0.02)
  const lute = voice(1, 0.52, 0.25, 0.12, 0.086, 0.07, 0.035)
  const reed = voice(1, 0.11, 0.36, 0.04, 0.12, 0.01, 0.06)
  const strings = voice(1, 0.44, 0.27, 0.13, 0.09, 0.06, 0.03)
  const bell = voice(1, 0.1, 0.016, 0.28, 0.015, 0.03)
  const hz = (pitch) => 440 * 2 ** ((pitch - 69) / 12)
  const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.22), ctx.sampleRate)
  const data = noise.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  const shaker = ctx.createBiquadFilter()
  shaker.type = 'highpass'
  shaker.frequency.value = 5400
  shaker.connect(bus)
  function shake(time, level) {
    const source = ctx.createBufferSource(),
      env = ctx.createGain()
    source.buffer = noise
    env.gain.setValueAtTime(0, time)
    env.gain.linearRampToValueAtTime(level, time + 0.007)
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.096)
    source.connect(env).connect(shaker)
    source.start(time)
    source.stop(time + 0.11)
  }
  function play(wave, pitch, time, length, volume, attack = 0.008, hold = 0, send = false) {
    const osc = ctx.createOscillator(),
      env = ctx.createGain()
    const end = time + length
    if (wave) {
      osc.setPeriodicWave(wave)
      osc.frequency.setValueAtTime(hz(pitch), time)
    } else {
      osc.frequency.setValueAtTime(155, time)
      osc.frequency.exponentialRampToValueAtTime(55, time + 0.095)
    }
    if (wave === flute || wave === reed) {
      osc.detune.setValueAtTime(-12, time)
      osc.detune.linearRampToValueAtTime(0, time + attack)
      for (let t = time + 0.16; t < end - 0.1; t += 0.18) {
        osc.detune.linearRampToValueAtTime(6, t)
        osc.detune.linearRampToValueAtTime(-6, t + 0.09)
      }
    }
    env.gain.setValueAtTime(0, time)
    env.gain.linearRampToValueAtTime(volume, time + attack)
    env.gain.linearRampToValueAtTime(volume * 0.76, time + attack + hold)
    env.gain.exponentialRampToValueAtTime(0.0001, end)
    osc.connect(env).connect(bus)
    if (send) env.connect(echo)
    osc.start(time)
    osc.stop(end + 0.01)
  }
  const pulse = 0.295
  echo.delayTime.value = pulse * 1.5
  let step = 0,
    next = ctx.currentTime + 0.04
  function arrange(time) {
    const bar = Math.floor(step / 6) % theme.length,
      beat = step % 6
    const region = landscapes[zone] || 'wood'
    const battle = mode === 'battle',
      quiet = mode === 'end'
    const chord = chords[changes[bar]]
    const accent = beat % 3 === 0
    const variation = (Math.floor(step / 96) + zone) % 2
    const pattern = variation ? [1, 3, 2, 3, 2, 1] : [1, 2, 3, 2, 1, 3]
    const pluck = region === 'ice' ? bell : lute
    if (accent) {
      play(strings, chord[0] + (beat === 3 && !quiet ? 7 : 0), time, 0.88, quiet ? 0.024 : 0.061, 0.018, 0.14)
      if (beat === 0 && !battle) {
        for (const pitch of chord.slice(1)) play(strings, pitch, time, pulse * 7, 0.011, 0.31, 0.86)
      }
    }
    if (quiet) return
    const offbeat = time + (accent ? 0 : 0.012)
    play(
      pluck,
      chord[pattern[beat]] + (region === 'ice' ? 12 : 0),
      offbeat,
      0.81,
      accent ? 0.038 : 0.026,
      0.006,
      0,
      true,
    )
    const phrase = theme[bar]
    if (phrase[beat] > 0) {
      let count = 1
      while (phrase[beat + count] === -1) count++
      const lead = battle || region === 'sand' ? reed : flute
      const pitch = phrase[beat] - (region === 'cave' ? 12 : 0)
      if (variation && (bar === 3 || bar === 7 || bar === 15)) {
        play(bell, pitch + 12, time, 1.43, 0.031, 0.009, 0, true)
      } else {
        play(
          lead,
          pitch,
          time,
          pulse * count + 0.18,
          accent ? 0.049 : 0.041,
          0.046,
          pulse * count - 0.105,
          true,
        )
      }
    }
    if (battle || region === 'sand' || bar >= 8) {
      if (accent || (battle && beat === 5)) play(null, 0, time, 0.38, beat === 0 ? 0.119 : 0.081)
      if (!accent) shake(offbeat, beat === 2 || beat === 5 ? 0.022 : 0.011)
    }
    if (battle) {
      if (!accent) play(lute, chord[0] + (beat % 3 === 1 ? 12 : 7), time, 0.31, 0.059)
      if (beat === 3) shake(time, 0.065)
      if (beat === 5 && bar % 4 === 3) play(null, 0, time + pulse / 2, 0.21, 0.073)
    }
  }
  // Schedule on the audio clock so a slow WebGL frame cannot stretch a beat.
  function schedule() {
    if (!enabled || document.hidden || ctx.state !== 'running') return
    if (next < ctx.currentTime) next = ctx.currentTime + 0.025
    while (next < ctx.currentTime + 0.16) {
      arrange(next)
      step++
      next += pulse
    }
  }
  setInterval(schedule, 60)
  return bus.gain
}
