import { error } from './errors'

// Characters encoded in keys (see https://github.com/47ng/nuqs/issues/599):
// - `&` and `=`, which would start a new pair or split the key from its value
// - `#`, which would end the query string and start the fragment
// - `+`, which would be decoded as a space
// - `%`, which could be decoded as part of an escape sequence
// - `?`, encoded as a precaution (it is legal inside a query)
// - Tabs and newlines (TAB, LF, CR), which the URL parser removes
// - NUL, which can truncate a relative query in Firefox
const unsafeKeyCharacters = /[\0\t\n\r#%&+=?]/g
// Characters encoded in values, everything else is kept readable:
// - `%` so it isn't decoded as part of an escape sequence (eg: `%41` -> `A`)
// - `+` so it doesn't read as an encoded space, and spaces become `+`
// - `#` and `&`, which would end the query string or start a new pair
// - `"'<>` and backticks, which break URL detection on some platforms
//   and would drop the tail end of the query string
// - C0 control characters (U+0000 to U+001F)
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
  for (const [key, value] of search.entries()) {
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
