const idle = 8000
const releases = 'https://storage.googleapis.com/download/storage/v1/b/treasure-trip/o/graphics%2F'
const decodeTimeout = new Error('Resource decoding timed out')
let cleaned

export async function within(promise, ms, error) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(error ?? new Error('Resource timeout')), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

function background(task) {
  Promise.resolve().then(task).catch(() => {})
}

async function discardOldVersions(name) {
  for (const key of await caches.keys()) {
    if (/^trip-graphics-[a-f\d]{16}$/.test(key) && key !== name) await caches.delete(key)
  }
}

async function lookup(version, url) {
  const name = 'trip-graphics-' + version
  const cache = await caches.open(name)
  if (cleaned !== name) {
    cleaned = name
    background(() => discardOldVersions(name))
  }
  const hit = await cache.match(url)
  return { cache, bytes: hit && await hit.arrayBuffer().catch(() => null) }
}

function checkRange(headers, file) {
  const range = headers.get('Content-Range')
  const length = Number(headers.get('Content-Length'))
  if (range) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)
    if (!match || +match[1] !== file.size || +match[2] + 1 !== +match[3] ||
        (file.total && file.total !== +match[3])) throw new Error('Invalid Content-Range')
    file.total = +match[3]
  }
  // CORS may hide Content-Range. Only accept the exact tail of the immutable file.
  if (!file.total || file.total <= file.size || (!range && !length) ||
      (length && length !== file.total - file.size)) throw new Error('Invalid range length')
}

async function read(response, file) {
  const reader = response.body?.getReader?.()
  // Restart the deadline on every chunk, including on slow cellular networks.
  if (reader) {
    for (;;) {
      const { done, value } = await within(reader.read(), idle)
      if (done) break
      file.chunks.push(value)
      file.size += value.byteLength
    }
  } else {
    const bytes = new Uint8Array(await within(response.arrayBuffer(), idle))
    file.chunks.push(bytes)
    file.size += bytes.byteLength
  }
  if (!file.size || (file.total && file.size !== file.total)) throw new Error('Incomplete resource')
  const bytes = new Uint8Array(file.size)
  let offset = 0
  for (const chunk of file.chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  file.chunks.length = 0
  return bytes.buffer
}

function retryDelay(ms) {
  if (globalThis.navigator?.onLine !== false) return new Promise(resolve => setTimeout(resolve, ms))
  // Keep the prefix while the radio reconnects. A wrong offline signal must not block forever.
  return new Promise(resolve => {
    function resume() {
      clearTimeout(timer)
      window.removeEventListener('online', resume)
      resolve()
    }
    const timer = setTimeout(resume, 15000)
    window.addEventListener('online', resume)
  })
}

export async function loadResource(url, decode) {
  // Local previews reuse paths for changing exports. Only published graphics are immutable.
  url = String(url)
  const version = url.startsWith(releases) && /^([a-f\d]{16})%2F/.exec(url.slice(releases.length))?.[1]
  const parse = bytes => within(decode(bytes), 12000, decodeTimeout)
  let cache, partial
  if (version) {
    const hit = await within(lookup(version, url), 250).catch(() => null)
    cache = hit?.cache
    if (hit?.bytes) {
      try {
        return await parse(hit.bytes)
      } catch (error) {
        background(() => cache.delete(url))
        if (error === decodeTimeout) throw error
      }
    }
  }
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController()
    const prefix = partial
    partial = null
    let status
    try {
      const request = new Request(url, {
        signal: controller.signal,
        cache: attempt ? 'reload' : 'default',
        headers: prefix ? { Range: 'bytes=' + prefix.size + '-' } : {},
      })
      const response = await within(fetch(request), idle)
      status = response.status
      let file
      if (status === 200) {
        // The server can ignore Range and return a complete new copy.
        const headers = response.headers
        const total = headers.has('Content-Encoding') ? 0 : Number(headers.get('Content-Length'))
        file = { chunks: [], size: 0, total }
      } else if (status === 206 && prefix) {
        checkRange(response.headers, prefix)
        file = prefix
      } else throw new Error('HTTP ' + status)

      // Retain bytes only on a body interruption. Failed Range requests restart from zero.
      if (version && !response.headers.has('Content-Encoding')) partial = file
      const bytes = await read(response, file)
      partial = null
      const result = await parse(bytes)
      if (cache) background(() => cache.put(url, new Response(bytes)))
      return result
    } catch (error) {
      if (attempt >= 2 || error === decodeTimeout) throw error
      if (!prefix && status >= 400 && status < 500 && ![408, 429].includes(status)) throw error
      if (!partial?.size || (partial.total && partial.size >= partial.total)) partial = null
    } finally {
      controller.abort()
    }
    await retryDelay(attempt ? 1000 : 350)
  }
}
