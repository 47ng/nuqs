import { debug } from '../debug'
import { createEmitter, type Emitter } from '../emitter'
import { globalSingleton } from '../global-singleton'
import type { Query } from '../search-params'
import { timeout } from '../timeout'
import { withResolvers, type Resolvers } from '../with-resolvers'
import {
  getSearchParamsSnapshotFromLocation,
  globalThrottleQueue,
  ThrottledQueue,
  type UpdateQueueAdapterContext,
  type UpdateQueuePushArgs
} from './throttle'
import { useSyncExternalStores } from './useSyncExternalStores'

export class DebouncedPromiseQueue<ValueType, OutputType> {
  resolvers: Resolvers<OutputType> = withResolvers<OutputType>()
  controller: AbortController = new AbortController()
  queuedValue: ValueType | undefined = undefined

  abort(): void {
    this.controller.abort()
    this.queuedValue = undefined
  }

  push(
    value: ValueType,
    timeMs: number,
    callback: (value: ValueType) => Promise<OutputType>
  ): Promise<OutputType> {
    this.queuedValue = value
    this.controller.abort()
    this.controller = new AbortController()
    timeout(
      () => {
        // Keep the resolvers in a separate variable to reset the queue
        // while the callback is pending, so that the next push can be
        // assigned to a new Promise (and not dropped).
        const outputResolvers = this.resolvers
        this.resolvers = withResolvers<OutputType>()
        try {
          debug(13, value)
          const callbackPromise = callback(value)
          debug(14, this.queuedValue)
          this.queuedValue = undefined
          callbackPromise
            .then(output => outputResolvers.resolve(output))
            .catch(error => outputResolvers.reject(error))
        } catch (error) {
          this.queuedValue = undefined
          outputResolvers.reject(error)
        }
      },
      timeMs,
      this.controller.signal
    )
    return this.resolvers.promise
  }
}

// --

type DebouncedUpdate = Omit<UpdateQueuePushArgs, 'timeMs'>

// [update, resolvers, batch]
type DebouncedEntry = [
  DebouncedUpdate,
  Resolvers<URLSearchParams>,
  DebouncedBatch | null
]

// Keys pushed with the same token (one setter call) with the same debounce
// time share a batch, so they share a single timer and flush in one URL
// update. A later update for one of those keys moves only that key to a
// new batch, leaving the others on their original deadline.
// [entries, timer, timeMs, token]
type DebouncedBatch = [
  Set<DebouncedEntry>,
  AbortController,
  number,
  object | undefined
]

export class DebounceController {
  throttle: ThrottledQueue
  entries: Record<string, DebouncedEntry> = Object.create(null)
  last: DebouncedBatch | null = null
  queuedQuerySync: Emitter<Record<string, undefined>> = createEmitter()

  constructor(throttle: ThrottledQueue = new ThrottledQueue()) {
    this.throttle = throttle
  }

  push(
    update: DebouncedUpdate,
    timeMs: number,
    adapter: UpdateQueueAdapterContext,
    processUrlSearchParams?: (search: URLSearchParams) => URLSearchParams,
    token?: object
  ): Promise<URLSearchParams> {
    if (!Number.isFinite(timeMs)) {
      const getSnapshot =
        adapter.getSearchParamsSnapshot ?? getSearchParamsSnapshotFromLocation
      return Promise.resolve(getSnapshot())
    }
    const key = update.key
    let entry = this.entries[key]
    let batch = token && token === this.last?.[3] ? this.last : null
    if (!batch || batch[2] !== timeMs || entry?.[2] === batch) {
      batch = [new Set(), new AbortController(), timeMs, token]
      timeout(
        () => this.flush(batch!, adapter, processUrlSearchParams),
        timeMs,
        batch[1].signal
      )
    }
    this.last = batch
    if (entry?.[2]) {
      // Take over this key from its previous batch. Its resolvers are
      // kept, so promises returned for the earlier update settle with
      // the flush that eventually writes this key.
      this.detach(entry)
      entry[0] = update
    } else {
      entry = [update, withResolvers(), null]
      this.entries[key] = entry
    }
    entry[2] = batch
    batch[0].add(entry)
    debug(17, update)
    this.queuedQuerySync.emit(key)
    return entry[1].promise
  }

  private detach(entry: DebouncedEntry): void {
    const batch = entry[2]
    if (batch?.[0].delete(entry) && batch[0].size === 0) {
      batch[1].abort()
    }
    entry[2] = null
  }

  private flush(
    batch: DebouncedBatch,
    adapter: UpdateQueueAdapterContext,
    processUrlSearchParams?: (search: URLSearchParams) => URLSearchParams
  ): Promise<URLSearchParams> {
    batch[1].abort()
    const entries = [...batch[0]]
    for (const entry of entries) {
      entry[2] = null
      this.throttle.push(entry[0])
    }
    const settle = (search: URLSearchParams, error?: unknown) => {
      for (const entry of entries) {
        const key = entry[0].key
        if (this.entries[key] === entry) {
          debug(16, key)
          delete this.entries[key]
        }
        this.queuedQuerySync.emit(key)
        if (error === undefined) {
          entry[1].resolve(search)
        } else {
          entry[1].reject(error)
        }
      }
      return search
    }
    return this.throttle.flush(adapter, processUrlSearchParams).then(
      search => settle(search),
      error => settle(error, error)
    )
  }

  abort(
    key: string
  ): (promise: Promise<URLSearchParams>) => Promise<URLSearchParams> {
    const entry = this.entries[key]
    if (!entry) {
      return passThrough => passThrough
    }
    debug(18, key, entry[2] && entry[0].query)
    this.detach(entry)
    delete this.entries[key]
    this.queuedQuerySync.emit(key)
    return promise => {
      promise.then(entry[1].resolve, entry[1].reject)
      // Don't chain: keep reference equality
      return promise
    }
  }

  abortAll(): void {
    for (const entry of Object.values(this.entries)) {
      const key = entry[0].key
      debug(18, key, entry[2] && entry[0].query)
      entry[2]?.[1].abort()
      entry[2] = null
      // todo: Better abort handling
      entry[1].resolve(new URLSearchParams()) // Don't leave the Promise pending
      delete this.entries[key]
      this.queuedQuerySync.emit(key)
    }
  }

  getQueuedQuery(key: string): Query | null | undefined {
    // The debounced queued values are more likely to be up-to-date
    // than any updates pending in the throttle queue, which comes last
    // in the update chain.
    const entry = this.entries[key]
    return entry?.[2] ? entry[0].query : this.throttle.getQueuedQuery(key)
  }
}

export const debounceController: DebounceController = globalSingleton(
  'debounce-controller',
  () => new DebounceController(globalThrottleQueue)
)

// Module-scoped rather than a DebounceController method: the controller is
// shared across duplicate library copies, and each copy must compose the
// shared data with hooks from its own React instance.
export function useQueuedQueries(
  keys: string[]
): Record<string, Query | null | undefined> {
  return useSyncExternalStores(
    keys,
    (key, callback) => debounceController.queuedQuerySync.on(key, callback),
    (key: string) => debounceController.getQueuedQuery(key)
  )
}
