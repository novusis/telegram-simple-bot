import { scrollIds } from './spells.js?v=9'

// Shops are absent from board.shops until combat ends. Count only visible loot.
export function hintAction({ slots, enemies, scrolls, boss, doubleGold, lives, zone, step }) {
  if (boss) return
  const foes = slots.filter(id => enemies[id]).length
  const coins = slots.filter(id => id === 'coin').length
  const valuable = coins > 1 || slots.some(id =>
    ['live', 'armor', 'energy', 'chest', 'ticket'].includes(id) || id.startsWith('item_') || scrollIds.includes(id))

  // Clear the way to a chest first. Gold can still be used before picking it up.
  if (foes >= 3 && valuable && scrolls?.armageddon > 0) return 'quick:armageddon'
  if (zone === 0 && foes === 1 && scrolls?.freeze > 0) return 'quick:freeze'
  if (slots.includes('chest') && !doubleGold && scrolls?.gold > 0) return 'quick:gold'

  if (zone !== 0 || step < 1 || step > 7) return
  if (foes) return valuable || lives <= 0 ? 'fight_weapon' : 'run'
  if (coins || valuable) return 'collect_all'
}

const collectKey = 'trip-collect-hint'
const hintDelay = 1000
const hintDuration = 2000
const entranceDuration = 280

export function createHints(render = pointAt) {
  let step, timer, hide, collected = false
  const shown = new Set()
  try { collected = localStorage.getItem(collectKey) === '1' } catch {}

  function dismiss(reverse = true) {
    clearTimeout(timer)
    timer = undefined
    hide?.(reverse)
    hide = null
  }

  function offer(board) {
    if (timer != null) return
    if (step !== board.step) {
      shown.clear()
      step = board.step
    }
    const action = hintAction(board)
    if (!action || shown.has(action) || (action === 'collect_all' && collected)) return
    const magic = action.startsWith('quick:')
    function show() {
      timer = undefined
      hide = render(action, magic)
      if (!hide) return
      shown.add(action)
      if (action === 'collect_all') {
        collected = true
        try { localStorage.setItem(collectKey, '1') } catch {}
      }
      timer = setTimeout(() => dismiss(false), hintDuration)
    }
    timer = setTimeout(show, hintDelay)
  }
  return { offer, dismiss, reset: () => shown.clear() }
}

function pointAt(action, magic) {
  // Keep the effect independent of the buttons, which get replaced on selection.
  const game = document.querySelector('#game')
  const selector = `button[data-act="${action}"]:enabled`
  const button = game.querySelector('footer ' + selector)
  if (!button || !button.getClientRects().length) return
  const hand = document.createElement('div')
  hand.className = 'action-hint'
  hand.dataset.action = action
  hand.setAttribute('aria-hidden', 'true')
  hand.innerHTML = '<span></span><i></i><i></i><i></i>'
  const strip = magic && button.parentElement
  function position() {
    const box = game.getBoundingClientRect()
    const target = magic ? strip.querySelector(selector + ' .parchment') : button
    if (!target) return
    const rect = target.getBoundingClientRect()
    const x = magic ? rect.right : rect.left + rect.width / 2
    const y = magic ? rect.top + rect.height * .4 : rect.top + 5
    hand.style.left = x - box.left + 'px'
    hand.style.top = y - box.top + 'px'
    if (magic) {
      // Approach from below when the cuff would obscure a nearby slot label.
      const nearby = [...game.querySelectorAll('#targets span')].some(label => {
        const r = label.getBoundingClientRect()
        return r.left < x + hand.offsetWidth && r.top < y && r.bottom > y - hand.offsetHeight
      })
      hand.style.transform = nearby ? 'rotate(18deg)' : 'rotate(-22deg)'
    }
  }
  game.append(hand)
  const resize = new ResizeObserver(position)
  resize.observe(game)
  if (strip) strip.addEventListener('scroll', position)
  const reduced = document.documentElement.dataset.motion === 'reduced'
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, scale: .45, filter: 'blur(7px)' }
  const visible = reduced ? { opacity: 1 } : { opacity: 1, scale: 1, filter: 'blur(0)' }
  const edge = entranceDuration / hintDuration
  const life = hand.animate([
    { ...hidden, easing: 'ease-out' },
    { ...visible, offset: edge },
    { ...visible, offset: 1 - edge, easing: 'ease-in' },
    hidden,
  ], { duration: hintDuration, fill: 'both' })
  return reverse => {
    resize.disconnect()
    if (strip) strip.removeEventListener('scroll', position)
    const time = life.currentTime
    if (!reverse || !time || life.playState === 'finished') return hand.remove()
    life.onfinish = () => hand.remove()
    // Skip the hold, but never jump to full size if the player taps mid-entrance.
    if (time < hintDuration - entranceDuration) {
      life.currentTime = Math.min(time, entranceDuration)
      life.reverse()
    }
  }
}
