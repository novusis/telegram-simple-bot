// The download endpoint supports cross-origin WebGL loads from Telegram and local previews.
export function graphic(path, version = document.querySelector('meta[name="graphics-version"]').content) {
  if (['localhost', '127.0.0.1', '[::1]'].includes(globalThis.location?.hostname) &&
      ['rigs/buildings/magic_shop.glb', 'rigs/cast/ratbandit.glb', 'rigs/cast/dragon.glb', 'rigs/cast/merchant.glb'].includes(path)) {
    return new URL(path, document.baseURI).href
  }
  const key = encodeURIComponent('graphics/' + version + '/' + path)
  return 'https://storage.googleapis.com/download/storage/v1/b/treasure-trip/o/' + key + '?alt=media'
}
