import { useCallback, useRef, useSyncExternalStore } from 'react'
import { compareQuery } from '../compare'
import type { Query } from '../search-params'

/**
 * Like `useSyncExternalStore`, but for subscribing to multiple keys.
 *
 * Each key becomes the key of the returned object,
 * and the value is the result of calling `getKeySnapshot` with that key.
 *
 * @param keys - A list of keys to subscribe to.
 * @param subscribeKey - A function that takes a key and a callback,
 * subscribes to an external store using that key (calling the callback when
 * state changes occur), and returns a function to unsubscribe from that key.
 * @param getKeySnapshot - A function that takes a key and returns the snapshot for that key.
 * It will be called on the server and on the client, so it needs to handle both
 * environments.
 */
export function useSyncExternalStores<T extends Query | null | undefined>(
  keys: string[],
  subscribeKey: (key: string, callback: () => void) => () => void,
  getKeySnapshot: (key: string) => T
): Record<string, T> {
  // Not keys.join(','): ['a,b'] and ['a', 'b'] would share an id.
  const keysId = JSON.stringify(keys)
  const cacheRef = useRef<{ id: string; record: Record<string, T> }>(null)
  const getSnapshot = useCallback((): Record<string, T> => {
    const cache = cacheRef.current
    if (
      cache?.id === keysId &&
      keys.every(key => compareQuery(cache.record[key], getKeySnapshot(key)))
    ) {
      return cache.record
    }
    const record = Object.fromEntries(
      keys.map(key => [key, getKeySnapshot(key)])
    )
    cacheRef.current = { id: keysId, record }
    return record
  }, [keysId, getKeySnapshot])
  const subscribe = useCallback(
    (callback: () => void) => {
      const off = keys.map(key => subscribeKey(key, callback))
      return () => off.forEach(unsubscribe => unsubscribe())
    },
    [keysId, subscribeKey]
  )
  return useSyncExternalStore<Record<string, T>>(
    subscribe,
    getSnapshot,
    getSnapshot
  )
}
