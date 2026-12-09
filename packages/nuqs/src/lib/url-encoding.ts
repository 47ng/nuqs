import { error } from './errors'

const unsafeKeyCharacters = /[#&+=?]/g
const unsafeValueCharacters = /[\x00-\x1F "#%&'+<>`]/g

function encodeValueCharacter(char: string): string {
  return char === ' ' ? '+' : char === "'" ? '%27' : encodeURIComponent(char)
}

export function renderQueryString(search: URLSearchParams): string {
  if (search.size === 0) {
    return ''
  }
  let queryString = ''
  for (const [key, value] of search) {
    queryString +=
      (queryString ? '&' : '?') +
      key.replace(unsafeKeyCharacters, encodeURIComponent) +
      '=' +
      encodeQueryValue(value)
  }
  warnIfURLIsTooLong(queryString)
  return queryString
}

export function encodeQueryValue(input: string): string {
  return input.replace(unsafeValueCharacters, encodeValueCharacter)
}

// Note: change error documentation (NUQS-414) when changing this value.
const URL_MAX_LENGTH = 2000

function warnIfURLIsTooLong(queryString: string): void {
  if (typeof location === 'undefined') {
    return
  }
  if (process.env.NODE_ENV === 'production') {
    return
  }
  const url = new URL(location.href)
  url.search = queryString
  if (url.href.length > URL_MAX_LENGTH) {
    console.warn(error(414))
  }
}
