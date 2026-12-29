const systemMotion = matchMedia('(prefers-reduced-motion: reduce)')
const storageKey = 'trip-quality'
let quality = 'auto'
export let reducedMotion = false

function applyQuality() {
  reducedMotion = quality === 'low' || (quality === 'auto' && systemMotion.matches)
  document.documentElement.dataset.motion = reducedMotion ? 'reduced' : 'full'
  for (const button of document.querySelectorAll('#quality button')) {
    button.setAttribute('aria-pressed', String(button.dataset.act === 'quality:' + quality))
  }
  const mode = quality === 'auto' ? (reducedMotion ? 'auto-low' : 'auto-full') : quality
  for (const hint of document.querySelectorAll('#quality [data-mode]')) {
    hint.hidden = hint.dataset.mode !== mode
  }
}

export function setQuality(value) {
  if (!['auto', 'full', 'low'].includes(value)) return
  quality = value
  applyQuality()
  try {
    localStorage.setItem(storageKey, value)
  } catch {} // The choice still works for this session.
}

try {
  const saved = localStorage.getItem(storageKey)
  if (saved === 'full' || saved === 'low') quality = saved
} catch {}
export function initQuality() {
  applyQuality()
  systemMotion.addEventListener?.('change', () => {
    if (quality === 'auto') applyQuality()
  })
}
