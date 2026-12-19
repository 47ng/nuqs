export type Query = string | Array<string>

export function isAbsentFromUrl(query: Query | null): query is null | [] {
  return query === null || (Array.isArray(query) && query.length === 0)
}

export function write(
  searchParams: URLSearchParams,
  key: string,
  serialized: Query
): URLSearchParams {
  if (typeof serialized === 'string') {
    searchParams.set(key, serialized)
  } else {
    searchParams.delete(key)
    for (const v of serialized) {
      searchParams.append(key, v)
    }
    // if we get here with an empty iterable, no values were appended
    // however, an empty iterable here means we explicitly want to set the key
    // because for default values, we don't call write at all
    if (!searchParams.has(key)) {
      searchParams.set(key, '')
    }
  }
  return searchParams
}

export function getSearchParams(url: string | URL): URLSearchParams {
  if (url instanceof URL) {
    return url.searchParams
  }
  if (url.startsWith('?')) {
    const hashIndex = url.indexOf('#')
    return new URLSearchParams(hashIndex === -1 ? url : url.slice(0, hashIndex))
  }
  try {
    const base =
      typeof location === 'undefined' ? 'http://localhost' : location.href
    return new URL(url, base).searchParams
  } catch {
    return new URLSearchParams(url)
  }
}
