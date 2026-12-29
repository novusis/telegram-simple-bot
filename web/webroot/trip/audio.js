const musicLevel = 0.8
let context,
  master,
  noise,
  restoreVolume,
  volume = musicLevel,
  dialogOpen = false,
  musicEnabled = true,
  enabled = true
try {
  enabled = localStorage.getItem('trip-audio') !== 'off'
  const savedMusic = localStorage.getItem('trip-music')
  musicEnabled = savedMusic === null ? enabled : savedMusic !== 'off'
} catch {}
export function toggleMusic() {
  musicEnabled = !musicEnabled
  try {
    localStorage.setItem('trip-music', musicEnabled ? 'on' : 'off')
  } catch {}
  if (musicEnabled) wake()
  else stopMusic()
}
export { musicEnabled }

function note(hz, delay, duration, type = 'sine', vol = 0.1, end = hz) {
  if (!enabled || context?.state !== 'running') return
  const osc = context.createOscillator(),
    gain = context.createGain(),
    t = context.currentTime + delay
  osc.type = type
  osc.frequency.setValueAtTime(hz, t)
  osc.frequency.exponentialRampToValueAtTime(end, t + duration)
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.012, duration / 5))
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration)
  osc.connect(gain).connect(master)
  osc.start(t)
  osc.stop(t + duration + 0.01)
}
const soundtrack = 'https://storage.googleapis.com/treasure-trip/media/'
const titleUrl = soundtrack + 'main_menu.m4a'
const bossUrl = soundtrack + 'main-boss.m4a'
const gameplay = soundtrack + 'main_gameplay2.m4a'
// The GCS download API supports cross-origin decoding. Keep local files for playFile().
const mediaRoot = 'https://storage.googleapis.com/download/storage/v1/b/treasure-trip/o/media%2F'
const assetBase = globalThis.document?.baseURI || import.meta.url
const trail = new URL('./music/adventure-trail.mp3', assetBase).href
const mist = new URL('./music/secrets-of-the-ancient-forest.mp3', assetBase).href
const pass = new URL('./music/march-to-battle.mp3', assetBase).href
const slowFile = 'slow-move-treasure-trip.mp3'
const slow = ['localhost', '127.0.0.1', '[::1]'].includes(globalThis.location?.hostname)
  ? new URL('./music/' + slowFile, assetBase).href
  : soundtrack + slowFile

// In map order. Keep each chapter stable, including visits from the map.
function shuffleChapters() {
  const route = []
  for (const choices of [
    [gameplay], [mist, pass], [trail],
    [slow], // Desert Lands
    [mist, gameplay], [pass, mist], [mist, pass], [trail],
    [slow], // Purple Hills
    [mist, trail], [trail, gameplay, pass], [pass, mist],
    [slow], // Underwater Palaces
    [trail, mist, gameplay], [mist, trail], [pass], [trail, gameplay],
  ]) {
    const pool = choices.filter(url => url !== route.at(-1))
    route.push(pool[Math.floor(Math.random() * pool.length)])
  }
  return route
}
let route = shuffleChapters()
let source = titleUrl
const track = new Audio()
track.loop = true
let loop, scoreGain, loading, decoded, offset = 0, started = 0
let tabs
export function initAudio() {
  document.body.classList.toggle('muted', !enabled)
  try {
    tabs = new BroadcastChannel('treasure-trip-music')
    tabs.onmessage = stopMusic
    track.addEventListener('play', () => tabs.postMessage('playing'))
  } catch {} // Storage can be disabled in WebViews.
  window.addEventListener('pagehide', pauseAudio)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseAudio()
    else wake()
  })
}

function updateVolume() {
  const level = restoreVolume ? musicLevel * .1 : volume * (dialogOpen ? .75 : 1)
  track.volume = level
  scoreGain?.gain.setTargetAtTime(level, context.currentTime, .035)
}

export function setDialogOpen(open) {
  if (open === dialogOpen) return
  dialogOpen = open
  updateVolume()
}

function stopMusic() {
  track.pause()
  loading?.abort()
  loading = null
  if (loop) {
    offset = (context.currentTime - started) % loop.buffer.duration
    scoreGain.gain.setTargetAtTime(0, context.currentTime, .018)
    loop.stop(context.currentTime + .1)
    loop = scoreGain = null
  }
}

function playFile() {
  if (track.src !== source) track.src = source
  track.play().catch(() => {}) // Retry on the next gesture if autoplay is blocked.
}

async function playMusic() {
  if (!musicEnabled || loading || loop || !track.paused) return
  updateVolume()
  if (source === titleUrl || source === bossUrl || !context) return playFile()

  // Loop decoded samples without a media-element seek at the seam.
  if (!decoded) {
    const request = loading = new AbortController()
    try {
      const filename = source.split('/').pop()
      const response = await fetch(mediaRoot + filename + '?alt=media', { signal: request.signal })
      if (!response.ok) throw new Error(response.statusText)
      const buffer = await context.decodeAudioData(await response.arrayBuffer())
      if (request.signal.aborted) return
      decoded = buffer
    } catch {
      if (!request.signal.aborted) playFile()
      return
    } finally {
      if (loading === request) loading = null
    }
  }
  loop = context.createBufferSource()
  loop.buffer = decoded
  loop.loop = true
  scoreGain = context.createGain()
  scoreGain.gain.value = 0
  loop.connect(scoreGain).connect(context.destination)
  updateVolume()
  started = context.currentTime - offset
  loop.start(0, offset)
  tabs?.postMessage('playing')
}

export function music(scene, zone) {
  if (scene === 'intro' && source !== titleUrl) route = shuffleChapters()
  const next = scene === 'intro' ? titleUrl : scene === 'boss' ? bossUrl : route[zone] ?? source
  const sceneLevel = scene === 'intro' ? 1 : scene === 'end' ? 0.14 : scene === 'battle' ? 0.26 : 0.34
  volume = musicLevel * sceneLevel
  if (source !== next) {
    stopMusic()
    decoded = null
    offset = 0
    clearTimeout(restoreVolume)
    restoreVolume = null
    source = next
    wake()
  }
  updateVolume()
}
function duck(seconds) {
  if (!loop && track.paused && !loading) return
  clearTimeout(restoreVolume)
  restoreVolume = setTimeout(() => {
    restoreVolume = null
    updateVolume()
  }, seconds * 1000)
  updateVolume()
}

let telegramActive = true
function pauseAudio() {
  stopMusic()
  context?.suspend().catch(() => {})
}

// Telegram can minimize the Mini App while WebKit still reports a visible page.
export function bindTelegramAudio(app) {
  telegramActive = app?.isActive !== false
  if (!telegramActive) pauseAudio()
  app?.onEvent?.('deactivated', () => {
    telegramActive = false
    pauseAudio()
  })
  app?.onEvent?.('activated', () => {
    telegramActive = true
    wake()
  })
}

export function wake() {
  if (document.hidden || !telegramActive) return
  if (!window.AudioContext) return playMusic()
  if (!context) {
    try {
      context = new AudioContext()
    } catch {
      return playMusic()
    }
    master = context.createGain()
    master.connect(context.destination)
    noise = context.createBuffer(1, context.sampleRate, context.sampleRate)
    const samples = noise.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = 2 * Math.random() - 1
  }
  if (context.state !== 'running') context.resume().catch(() => {})
  playMusic()
}

function burst(hz, delay, length, level, end = hz) {
  const source = context.createBufferSource()
  const filter = context.createBiquadFilter()
  const gain = context.createGain()
  const t = context.currentTime + delay
  source.buffer = noise
  filter.type = 'bandpass'
  filter.Q.value = 2
  filter.frequency.setValueAtTime(hz, t)
  filter.frequency.exponentialRampToValueAtTime(end, t + length)
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(level, t + 0.004)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length)
  source.connect(filter).connect(gain).connect(master)
  source.start(t)
  source.stop(t + length)
}

function coins(spending, delay = 0) {
  const pitches = spending ? [1568, 1175, 784] : [1175, 1760]
  pitches.forEach((hz, i) => {
    const t = delay + i * 0.069
    burst(6100, t, 0.051, 0.09)
    note(hz, t, 0.36, 'sine', 0.095)
    note(hz * 2.37, t, 0.14, 'sine', 0.029)
  })
}

export function defeat(enemy, hurt) {
  if (!enabled || context?.state !== 'running') return
  if (!hurt) duck(0.66)
  if (enemy === 'enemy_rat') {
    note(1150, 0, .13, 'triangle', .12, 1810)
    note(1580, .1, .18, 'triangle', .09, 510)
  } else if (enemy === 'enemy') {
    // A bouncing clatter of bones.
    for (const [i, hz] of [870, 552, 709, 362, 420].entries()) {
      const t = i * 0.071
      note(hz, t, 0.108, 'triangle', 0.17, hz * 0.65)
      burst(2380, t, 0.079, 0.29)
    }
  } else if (enemy === 'enemy_ghost_boss') {
    for (const hz of [905, 916, 1357]) {
      note(hz, 0, 0.92, 'sine', 0.061, hz * 0.23)
      note(hz, 0.19, 0.81, 'sine', 0.024, hz * 0.23)
    }
    burst(4100, 0, 0.88, 0.11, 730)
  } else if (enemy === 'enemy_crocodile') {
    for (let i = 0; i < 6; i++) {
      note(195 - 13 * i, i * 0.052, 0.15, 'triangle', 0.17, 66)
      burst(670, i * 0.052, 0.12, 0.36, 260)
    }
    burst(2270, 0.29, 0.25, 0.36, 310)
  } else if (enemy === 'enemy_wizard') {
    for (const [i, hz] of [1568, 1175, 784, 392].entries()) {
      note(hz, i * .078, .38, 'sine', .105, hz * .78)
    }
    burst(2900, .12, .42, .08, 250)
  } else if (enemy === 'enemy_devil' || enemy === 'enemy_dragon') {
    burst(1530, 0, 0.95, 0.48, 95)
    for (const hz of [312, 155, 149]) note(hz, 0, 0.83, 'sawtooth', 0.063, hz * 0.26)
    note(104, 0.18, 0.66, 'sine', 0.21, 32)
  }
}

// Tie the ratchet to the animation lifetime, including network delays and cancellation.
export function spinSound() {
  sound('spin')
  let tick = 0
  const timer = setInterval(() => {
    if (!enabled || document.hidden || context?.state !== 'running') return
    burst(3100, 0, 0.04, 0.14)
    note(tick++ % 3 ? 560 : 720, 0, 0.048, 'triangle', 0.054, 226)
  }, 72)
  return () => clearInterval(timer)
}

export function sound(id) {
  if (id === 'sound') {
    enabled = !enabled
    if (master) master.gain.value = +enabled
    document.body.classList.toggle('muted', !enabled)
    try {
      localStorage.setItem('trip-music', musicEnabled ? 'on' : 'off')
      localStorage.setItem('trip-audio', enabled ? 'on' : 'off')
    } catch {}
    if (enabled) wake()
  }
  if (!enabled || context?.state !== 'running') return
  if (id === 'victory' || id === 'end') duck(id === 'end' ? 1.55 : 0.53)
  if (id === 'unlock') {
    note(225, 0, .065, 'triangle', .13)
    note(940, .046, .11, 'sine', .07)
    note(165, .35, .14, 'triangle', .15)
    note(784, .49, .33, 'sine', .065)
    note(1175, .55, .38, 'sine', .05)
    return
  }
  if (id === 'wheel-click') {
    burst(2700, 0, .028, .12)
    note(620, 0, .05, 'triangle', .08, 190)
    return
  }
  if (id === 'coin-tick') {
    note(1400, 0, .19, 'sine', .085)
    note(2110, .028, .22, 'sine', .052)
    return
  }
  if (id === 'chapter') {
    // Rising fifth, then a softly sustained major chord.
    duck(1.45)
    for (const [pitch, at] of [[392, 0], [587.33, .23], [784, .48], [987.77, .69], [1174.66, .69]]) {
      note(pitch, at, 1.04, 'sine', .066)
      note(pitch / 2, at, .76, 'triangle', .042)
    }
    return
  }
  if (id === 'collect' || id === 'spend') return coins(id === 'spend')
  if (id === 'spin') {
    note(360, 0, 0.19, 'triangle', 0.13, 82)
    burst(1410, 0, 0.21, 0.35, 290)
  } else if (id.startsWith('stop')) {
    const reel = Number(id.slice(-1))
    burst(1600, 0, 0.11, 0.31, 300)
    note(152, 0, 0.13, 'triangle', 0.13, 63)
    note([523,659,784][reel], 0.012, 0.23, 'sine', 0.085)
  } else if (id === 'payout' || id === 'jackpot') {
    const melody = id === 'jackpot' ? [523,659,784,1047,1319,1568,2093] : [659,784,1047]
    duck(0.85)
    melody.forEach((hz, i) => note(hz, 0.12 + i * 0.074, 0.46, 'triangle', 0.12))
    coins(false, 0.13 + melody.length * 0.074)
  } else if (id === 'noWin') {
    note(330, 0.12, 0.17, 'triangle', 0.08)
    note(247, 0.216, 0.28, 'triangle', 0.08, 208)
  } else if (id === 'victory') {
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
  } else if (id === 'shoot') {
    note(680, 0, 0.09, 'triangle', 0.13, 145)
    note(1250, 0.025, 0.19, 'sine', 0.045, 380)
  } else if (id === 'fight') {
    note(440, 0, 0.17, 'triangle', 0.16, 64)
    note(123, 0.09, 0.2, 'triangle', 0.12, 42)
  } else if (id === 'walk') {
    note(125, 0, 0.14, 'triangle', 0.14, 37)
    note(113, 0.15, 0.16, 'triangle', 0.14, 44)
  } else {
    const notes = {
      loot: [880, 1319, 1760],
      bet: [784, 1047],
    }
    ;(notes[id] || [527]).forEach((f, i) => note(f, i * 0.075, 0.32, 'sine', 0.108))
  }
}

// Timers are cancelled on skip so no footsteps leak into combat.
export function footsteps(chapter, reduced) {
  const timers = []
  if (!reduced) {
    const beats = chapter ? [540, 1080, 1460, 1830, 2210, 2590, 3110] : [105, 420, 748]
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
