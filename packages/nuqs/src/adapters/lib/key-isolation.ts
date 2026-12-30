import { debug } from '../../lib/debug'
import { compareQuery } from '../../lib/compare'

export function applyChange(
  newValue: URLSearchParams,
  keys: string[]
): (oldValue: URLSearchParams) => URLSearchParams {
  return (oldValue: URLSearchParams) => {
    const hasChanged =
      keys.length === 0
        ? true
        : keys.some(
            key => !compareQuery(oldValue.getAll(key), newValue.getAll(key))
          )
    if (!hasChanged) {
      debug(22, keys.join(','), oldValue)
      return oldValue
    }
    const filtered = filterSearchParams(newValue, keys)
    debug(23, keys.join(','), oldValue, filtered)
    return filtered
  }
}

export function filterSearchParams(
  search: URLSearchParams,
  keys: string[]
): URLSearchParams {
  if (keys.length === 0) {
    return search
  }
  const filtered = new URLSearchParams()
  for (const [key, value] of search) {
    if (keys.includes(key)) {
      filtered.append(key, value)
    }
  }
  return filtered
}
