// The download endpoint supports cross-origin WebGL loads from Telegram and local previews.
export function graphic(path) {
  const version = document.querySelector('meta[name="graphics-version"]').content
  const key = encodeURIComponent('graphics/' + version + '/' + path)
  return 'https://storage.googleapis.com/download/storage/v1/b/treasure-trip/o/' + key + '?alt=media'
}
