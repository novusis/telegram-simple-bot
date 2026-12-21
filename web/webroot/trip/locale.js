const regions = new Set(['RU', 'KZ', 'BY', 'KG', 'GE', 'AZ', 'AM', 'RS'])
const languages = new Set(['ru', 'kk', 'be', 'ky', 'ka', 'az', 'hy', 'sr'])

export function gameLanguage(code) {
  if (!code) return 'en'
  try {
    const { region, language } = new Intl.Locale(code.replaceAll('_', '-'))
    return (region ? regions.has(region) : languages.has(language)) ? 'ru' : 'en'
  } catch {
    return 'en'
  }
}

// The Telegram SDK loads asynchronously. Only use the unsigned data for display.
export function telegramLanguage(app, raw) {
  const code = app?.initDataUnsafe?.user?.language_code
  if (code) return gameLanguage(code)
  try {
    return gameLanguage(JSON.parse(new URLSearchParams(raw).get('user'))?.language_code)
  } catch {
    return 'en'
  }
}
