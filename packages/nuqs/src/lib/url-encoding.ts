import { error } from './errors'

// Characters that would break the key=value structure if left as-is in keys,
// see https://github.com/47ng/nuqs/issues/599
const unsafeKeyCharacters = /[#&+=?]/g
// Characters encoded in values, everything else is kept readable:
// - `%` so it can't read as an incomplete escape sequence
// - `+` so it doesn't read as an encoded space, and spaces become `+`
// - `#` and `&` as URI-reserved characters
// - `"'<>` and backticks, which break URL detection on some platforms
//   and would drop the tail end of the query string
// - invisible ASCII control characters
const unsafeValueCharacters = /[\x00-\x1F "#%&'+<>`]/g

function encodeValueCharacter(char: string): string {
  // encodeURIComponent leaves `'` alone, so it is encoded by hand.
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
