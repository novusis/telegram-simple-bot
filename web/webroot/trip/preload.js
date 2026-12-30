import { scrollIds } from './spells.js?v=9'
import { within } from './resources.js?v=1'

// Share decoding between speculative loading and the click that needs the asset.
const images = new Map()

export async function decodeImage(url) {
  const image = new Image()
  try {
    await new Promise((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Image unavailable: ' + url))
      image.src = url
    })
    await image.decode?.()
    return image
  } finally {
    image.onload = image.onerror = null
  }
}

async function readImage(url, retry = false) {
  // CSS, SVG <image> and WebGL may each request the same file again even
  // after Image.decode() succeeds. Give them all the same local blob URL.
  const controller = new AbortController()
  let src
  async function load() {
    if (new URL(url).origin !== location.origin) return decodeImage(url)
    const response = await fetch(url, { signal: controller.signal, cache: retry ? 'reload' : 'default' })
    if (!response.ok) throw new Error('Image HTTP ' + response.status)
    const blob = await response.blob()
    if (controller.signal.aborted) return
    src = URL.createObjectURL(blob)
    return decodeImage(src)
  }
  try {
    return await within(load(), 4000)
  } catch (error) {
    controller.abort()
    if (src) URL.revokeObjectURL(src)
    throw error
  }
}

export function preloadImage(path) {
  const url = new URL(path, document.baseURI).href
  if (!images.has(url)) {
    const task = readImage(url).catch(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
      return readImage(url, true)
    }).catch(error => {
      images.delete(url)
      throw error
    })
    images.set(url, task)
  }
  return images.get(url)
}

const retrySpriteAt = new Map()
export async function sprite(file, optional = false) {
  if (optional && retrySpriteAt.get(file) > Date.now()) return
  const image = await preloadImage(file).catch(error => {
    retrySpriteAt.set(file, Date.now() + 30000)
    throw error
  })
  retrySpriteAt.delete(file)
  if (file === 'gear.webp') {
    for (const icon of document.querySelectorAll('image[data-gear]:not([href])')) icon.setAttribute('href', image.src)
  } else {
    const name = '--' + file.split('.')[0]
    const css = document.documentElement.style
    if (!css.getPropertyValue(name)) css.setProperty(name, 'url("' + image.src + '")')
  }
}

// Only wait for the assets this window can display. Other windows use the
// inline SVG symbols in index.html and can open in the same frame.
export function preloadWindow(id, board) {
  const urls = []
  if (id === 'merchant') {
    urls.push('merchant.webp', 'wheel.svg?v=2', 'wheel-light.svg', 'wheel-glint.svg')
    if (board.merchant?.sectors.some(([item]) => item === 'armageddon')) urls.push('scrolls.png')
  }
  if (id === 'magic_shop' || (id === 'bag' && scrollIds.some(key => board.scrolls?.[key]))) urls.push('scrolls.png')
  if (['merchant', 'shop', 'items_shop', 'bag'].includes(id)) urls.push('gear.webp')
  return Promise.all(urls.map(file => sprite(file)))
}
