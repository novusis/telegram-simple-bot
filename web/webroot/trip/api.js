import { within } from './resources.js?v=1'

// Reading a response body can stall even after the headers arrive.
export class ConnectionError extends Error {
  constructor(action, status) {
    super(status ? String(status) : 'Connection lost')
    this.action = action
  }
}

async function exchange(body, initData, signal) {
  const response = await fetch('play', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': initData },
    body: JSON.stringify(body),
    signal,
  })
  const stale = response.status === 409 && response.headers.get('Content-Type')?.includes('application/json')
  if (!response.ok && !stale) {
    if (response.status === 408 || response.status >= 500) throw new ConnectionError(body.action, response.status)
    throw new Error(String(response.status))
  }
  return { data: await response.json(), stale }
}

async function send(body, initData, timeout) {
  const controller = new AbortController()
  try {
    return await within(exchange(body, initData, controller.signal), timeout, new ConnectionError(body.action))
  } catch (error) {
    controller.abort()
    if (error instanceof TypeError || error instanceof SyntaxError || error.name === 'AbortError') {
      throw new ConnectionError(body.action)
    }
    throw error
  }
}

export async function postAction(body, initData, timeout) {
  const read = ['state', 'top', 'friends', 'journal'].includes(body.action)
  const telegram = body.action === 'share' || body.action.startsWith('stars:')
  timeout ??= read ? 4000 : telegram ? 11000 : 7000
  try {
    return await send(body, initData, timeout)
  } catch (error) {
    if (!read || !(error instanceof ConnectionError)) throw error
    await new Promise(resolve => setTimeout(resolve, 450))
    // enter may already have granted a daily bonus or consumed the introduction.
    return send({ action: body.action }, initData, timeout)
  }
}
