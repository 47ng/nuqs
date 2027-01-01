import type { AdapterInterface, AdapterOptions } from '../../adapters/lib/defs'
import type { Options } from '../../defs'
import { compareQuery } from '../compare'
import { compose } from '../compose'
import { debug } from '../debug'
import { error } from '../errors'
import { globalSingleton } from '../global-singleton'
import { write, type Query } from '../search-params'
import { timeout } from '../timeout'
import { withResolvers, type Resolvers } from '../with-resolvers'
import { defaultRateLimit } from './rate-limiting'

type UpdateMap = Map<string, Query | null>
type TransitionSet = Set<React.TransitionStartFunction>
export type UpdateQueueAdapterContext = Pick<
  AdapterInterface,
  | 'updateUrl'
  | 'getSearchParamsSnapshot'
  | 'rateLimitFactor'
  | 'autoResetQueueOnUpdate'
>

export type UpdateQueuePushArgs = {
  key: string
  query: Query | null
  options: AdapterOptions & Pick<Options, 'startTransition'>
}

export function getSearchParamsSnapshotFromLocation(): URLSearchParams {
  return new URLSearchParams(location.search)
}

export class ThrottledQueue {
  updateMap: UpdateMap = new Map()
  // Flushed values kept readable until a hook's adapter search params show
  // them, or the URL no longer holds them (see `acknowledge`).
  flushedMap: UpdateMap = new Map()
  options: Required<AdapterOptions> = {
    history: 'replace',
    scroll: false,
    shallow: true
  }
  timeMs: number = defaultRateLimit.timeMs
  transitions: TransitionSet = new Set()
  resolvers: Resolvers<URLSearchParams> | null = null
  controller: AbortController | null = null
  scheduledFlush: (() => void) | null = null
  lastFlushedAt = 0
  resetQueueOnNextPush = false

  push(
    { key, query, options }: UpdateQueuePushArgs,
    timeMs: number = defaultRateLimit.timeMs
  ): void {
    if (this.resetQueueOnNextPush) {
      const { flushedMap } = this
      this.reset()
      this.flushedMap = flushedMap
      this.resetQueueOnNextPush = false
    }
    debug(7, key, query, options)
    // Enqueue update
    this.updateMap.set(key, query)
    if (options.history === 'push') {
      this.options.history = 'push'
    }
    if (options.scroll) {
      this.options.scroll = true
    }
    if (options.shallow === false) {
      this.options.shallow = false
    }
    if (options.startTransition) {
      this.transitions.add(options.startTransition)
    }
    // Keep the maximum finite throttle value (or set if previous was Infinity)
    if (!Number.isFinite(this.timeMs) || timeMs > this.timeMs) {
      this.timeMs = timeMs
    }
  }

  getQueuedQuery(key: string): Query | null | undefined {
    return (this.updateMap.has(key) ? this.updateMap : this.flushedMap).get(key)
  }

  // Adapters that update their search params in a transition can lag behind
  // the URL, so flushed values stay readable until a hook's adapter search
  // params show them, or until the URL changes to something else.
  // With key isolation, a hook's search params only hold the keys it watches,
  // so other keys being absent doesn't mean they caught up: pass the hook's
  // URL keys as `visibleKeys`, and leave it out when all keys are up to date.
  // A key is dropped silently once a hook shows its flushed value: hooks
  // rendering it get later changes from their adapter (assuming they share
  // its state, which a hook mounting mid-update may not).
  // Returns the keys dropped because the URL no longer holds their flushed
  // value before a hook showed it. Hooks that rendered the queued value need
  // to sync again, as their adapter may have no change to notify (eg: when
  // the URL goes back to the value it still shows).
  acknowledge(
    adapterSearchParams: URLSearchParams,
    visibleKeys?: string[],
    getSearchParamsSnapshot: () => URLSearchParams = getSearchParamsSnapshotFromLocation
  ): string[] {
    const urlSearchParams = getSearchParamsSnapshot()
    const changedKeys: string[] = []
    for (const [key, query] of this.flushedMap) {
      if (
        (!visibleKeys || visibleKeys.includes(key)) &&
        compareQuery([query ?? []].flat(), adapterSearchParams.getAll(key))
      ) {
        this.flushedMap.delete(key)
      } else if (
        !compareQuery([query ?? []].flat(), urlSearchParams.getAll(key))
      ) {
        this.flushedMap.delete(key)
        changedKeys.push(key)
      }
    }
    return changedKeys
  }

  getPendingPromise({
    getSearchParamsSnapshot = getSearchParamsSnapshotFromLocation
  }: UpdateQueueAdapterContext): Promise<URLSearchParams> {
    return this.resolvers?.promise ?? Promise.resolve(getSearchParamsSnapshot())
  }

  flush(
    {
      getSearchParamsSnapshot = getSearchParamsSnapshotFromLocation,
      rateLimitFactor = 1,
      ...adapter
    }: UpdateQueueAdapterContext,
    processUrlSearchParams?: (search: URLSearchParams) => URLSearchParams
  ): Promise<URLSearchParams> {
    this.controller ??= new AbortController()
    if (!Number.isFinite(this.timeMs)) {
      debug(8)
      return Promise.resolve(getSearchParamsSnapshot())
    }
    if (this.resolvers) {
      // Flush already scheduled
      return this.resolvers.promise
    }
    this.resolvers = withResolvers<URLSearchParams>()
    const flushNow = () => {
      this.scheduledFlush = null
      this.lastFlushedAt = performance.now()
      const [search, error] = this.applyPendingUpdates(
        {
          ...adapter,
          autoResetQueueOnUpdate: adapter.autoResetQueueOnUpdate ?? true,
          getSearchParamsSnapshot
        },
        processUrlSearchParams
      )
      if (error === null) {
        this.resolvers!.resolve(search)
        this.resetQueueOnNextPush = true
        this.flushedMap = new Map([...this.flushedMap, ...this.updateMap])
      } else {
        this.resolvers!.reject(search)
      }
      this.resolvers = null
    }
    // We run the logic on the next event loop tick to allow
    // multiple query updates to batch in the same event loop tick
    // and possibly set their own throttleMs value.
    const runOnNextTick = () => {
      const now = performance.now()
      const timeSinceLastFlush = now - this.lastFlushedAt
      const timeMs = this.timeMs
      const flushInMs =
        rateLimitFactor * Math.max(0, timeMs - timeSinceLastFlush)
      debug(9, flushInMs, timeMs, rateLimitFactor)
      if (flushInMs === 0) {
        // Since we're already in the "next tick" from queued updates,
        // no need to do setTimeout(0) here.
        flushNow()
      } else {
        timeout(flushNow, flushInMs, this.controller!.signal)
      }
    }
    this.scheduledFlush = flushNow
    timeout(runOnNextTick, 0, this.controller.signal)
    return this.resolvers.promise
  }

  // Run a scheduled flush synchronously instead of waiting out the
  // throttle. Adapters call this when a navigation is about to start:
  // a write landing after it started can be turned into a history
  // restore by the framework router, discarding the navigation
  // (#1652). Writing first preserves the pending value for Back.
  flushPendingNow(): boolean {
    if (!this.resolvers || !this.scheduledFlush) {
      return false
    }
    const flushNow = this.scheduledFlush
    this.scheduledFlush = null
    // Cancel the scheduled timers so the flush does not run twice.
    this.controller?.abort()
    this.controller = new AbortController()
    flushNow()
    return true
  }

  abort(): string[] {
    this.scheduledFlush = null
    this.controller?.abort()
    this.controller = new AbortController()
    // todo: Better abort handling
    this.resolvers?.resolve(new URLSearchParams())
    this.resolvers = null
    return this.reset()
  }

  reset(): string[] {
    const queuedKeys = [...this.updateMap.keys(), ...this.flushedMap.keys()]
    debug(10, JSON.stringify(Object.fromEntries(this.updateMap)))
    this.updateMap.clear()
    this.flushedMap = new Map()
    this.transitions.clear()
    this.options = {
      history: 'replace',
      scroll: false,
      shallow: true
    }
    this.timeMs = defaultRateLimit.timeMs
    return queuedKeys
  }

  applyPendingUpdates(
    adapter: Required<Omit<UpdateQueueAdapterContext, 'rateLimitFactor'>>,
    processUrlSearchParams?: (search: URLSearchParams) => URLSearchParams
  ): [URLSearchParams, null | unknown] {
    const { updateUrl, getSearchParamsSnapshot } = adapter
    let search = getSearchParamsSnapshot()
    debug(11, this.updateMap.size, search.toString())
    if (this.updateMap.size === 0) {
      return [search, null]
    }
    // Work on a copy, adapters decide below whether to clear the queue now
    const items = Array.from(this.updateMap.entries())
    const options = { ...this.options }
    const transitions = Array.from(this.transitions)
    // Let the adapters choose whether to reset, as it depends on how they
    // handle concurrent rendering (see the life-and-death.cy.ts e2e test).
    if (adapter.autoResetQueueOnUpdate) {
      this.reset()
    }
    debug(12, items, options)
    for (const [key, value] of items) {
      if (value === null) {
        search.delete(key)
      } else {
        search = write(search, key, value)
      }
    }
    if (processUrlSearchParams) {
      try {
        search = processUrlSearchParams(search)
      } catch (err) {
        console.error(error(502), items.map(([key]) => key).join(), err)
        // Some adapters keep the queue available during concurrent renders,
        // so discard this failed batch only when the next update starts
        // (it never reaches `flushedMap`, which the next push keeps).
        this.resetQueueOnNextPush = true
        return [search, err]
      }
    }
    try {
      compose(transitions, () => updateUrl(search, options))
      return [search, null]
    } catch (err) {
      // This may fail due to rate-limiting of history methods,
      // for example Safari only allows 100 updates in a 30s window.
      console.error(error(429), items.map(([key]) => key).join(), err)
      return [search, err]
    }
  }
}

export const globalThrottleQueue: ThrottledQueue = globalSingleton(
  'throttle-queue',
  () => new ThrottledQueue()
)
