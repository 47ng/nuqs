import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { compareQuery } from '../../lib/compare'
import { debug } from '../../lib/debug'
import { setQueueResetMutex } from '../../lib/queues/reset'
import { renderQueryString } from '../../lib/url-encoding'
import { createAdapterProvider, type AdapterProvider } from './context'
import type { AdapterInterface, AdapterOptions } from './defs'
import { applyChange, filterSearchParams } from './key-isolation'
import {
  getHistorySyncEmitter,
  historyUpdateMarker,
  patchHistory as applyHistoryPatch
} from './patch-history'

// Abstract away the types for the hooks from react-router-based frameworks
type RouterLocation = {
  pathname: string
  search: string
  hash: string
  state?: unknown
}
type NavigateUrl = {
  hash?: string
  search?: string
}
type NavigateOptions = {
  replace?: boolean
  preventScrollReset?: boolean
  state?: unknown
}
// In React Router v7+ data routers, navigate may return a Promise that
// resolves when the navigation completes (loaders included). Declarative
// routers (eg: BrowserRouter) and earlier versions return void.
type NavigateFn = (
  url: NavigateUrl,
  options: NavigateOptions
) => void | Promise<void>
type UseLocation = () => RouterLocation
type UseHref = (to: string | RouterLocation) => string
type UseNavigate = () => NavigateFn
type UseSearchParams = (initial: URLSearchParams) => [URLSearchParams, {}]

// --

type CreateReactRouterBasedAdapterArgs = {
  adapter: string
  useLocation?: UseLocation
  useHref?: UseHref
  useNavigate: UseNavigate
  useSearchParams: UseSearchParams
}

export function createReactRouterBasedAdapter({
  adapter,
  useLocation,
  useHref,
  useNavigate,
  useSearchParams
}: CreateReactRouterBasedAdapterArgs): {
  NuqsAdapter: AdapterProvider
  useOptimisticSearchParams: () => URLSearchParams
} {
  const emitter = getHistorySyncEmitter(adapter)
  let lastBrowserShallow:
    | {
        href: string
        routerHref: string
      }
    | undefined

  function isBrowserLocation(
    routerLocation: RouterLocation | undefined,
    routerHref: string | undefined
  ): boolean {
    if (typeof location === 'undefined' || typeof history === 'undefined') {
      return false
    }
    if (!routerLocation || routerHref === undefined) {
      return true
    }
    const browserHref = location.pathname + location.search + location.hash
    if (routerHref === browserHref) {
      // A browser-history-backed React Router initializes `history.state.idx`
      // before rendering. Memory routers never write to `window.history.state`,
      // even when their initial entry happens to match `window.location`.
      return typeof history.state?.idx === 'number'
    }
    if (
      lastBrowserShallow !== undefined &&
      location.href === lastBrowserShallow.href &&
      routerHref === lastBrowserShallow.routerHref
    ) {
      return true
    }
    return false
  }

  function useReactRouterSearchParams(watchKeys: string[] = []) {
    const routerLocation = useLocation?.()
    const rawRouterHref = useHref?.(routerLocation ?? '/')
    const routerHref = routerLocation
      ? (rawRouterHref ??
        routerLocation.pathname + routerLocation.search + routerLocation.hash)
      : undefined
    const [isBrowserBacked] = useState(() =>
      isBrowserLocation(routerLocation, routerHref)
    )
    const [serverSearchParams] = useSearchParams(
      // Note: this will only be taken into account the first time the hook is called,
      // and cached for subsequent calls, causing problems when mounting components
      // after shallow updates have occurred.
      isBrowserBacked && typeof location !== 'undefined'
        ? new URLSearchParams(location.search)
        : new URLSearchParams()
    )
    const [browserSearchParams, setBrowserSearchParams] = useState(() => {
      if (!isBrowserBacked) {
        return new URLSearchParams()
      }
      return typeof location === 'undefined'
        ? // We use this on the server to SSR with the correct search params.
          filterSearchParams(serverSearchParams, watchKeys)
        : // Since useSearchParams isn't reactive to shallow changes,
          // it doesn't pick up changes in the URL on mount, so we need to initialise
          // the reactive state with the current URL instead.
          filterSearchParams(new URLSearchParams(location.search), watchKeys)
    })
    useEffect(() => {
      if (!isBrowserBacked) {
        return
      }
      function onPopState() {
        startTransition(() => {
          setBrowserSearchParams(
            applyChange(new URLSearchParams(location.search), watchKeys)
          )
        })
      }
      function onEmitterUpdate(search: URLSearchParams) {
        startTransition(() => {
          setBrowserSearchParams(applyChange(search, watchKeys))
        })
      }
      emitter.on('update', onEmitterUpdate)
      window.addEventListener('popstate', onPopState)
      // Catch up with the URL as it stands now that we're subscribed. A hook
      // mounting during a navigation transition subscribes after the emitter
      // has fired (e.g. a sibling route's shallow update), so its state would
      // otherwise stay stale — and an outgoing route could then re-run a
      // render-phase update and leak its value onto the route we navigated to
      // (#1358). Only commit when it actually moved, to avoid a no-op re-render.
      const caughtUp = applyChange(
        new URLSearchParams(location.search),
        watchKeys
      )(browserSearchParams)
      // Compare by value: with no watched keys `applyChange` always returns a
      // fresh instance, so a reference check would re-render on every mount.
      if (caughtUp.toString() !== browserSearchParams.toString()) {
        setBrowserSearchParams(caughtUp)
      }
      return () => {
        emitter.off('update', onEmitterUpdate)
        window.removeEventListener('popstate', onPopState)
      }
    }, [isBrowserBacked, watchKeys.join('&')])

    const routerSearch = routerLocation?.search ?? serverSearchParams.toString()
    const routerSearchCacheRef = useRef<{
      keys: string[]
      key: string
      search: URLSearchParams
    } | null>(null)
    const routerSearchParams = useMemo(() => {
      if (isBrowserBacked) {
        return browserSearchParams
      }
      const filtered = filterSearchParams(
        new URLSearchParams(routerSearch),
        watchKeys
      )
      const key = filtered.toString()
      if (
        routerSearchCacheRef.current &&
        routerSearchCacheRef.current.key === key &&
        compareQuery(routerSearchCacheRef.current.keys, watchKeys)
      ) {
        return routerSearchCacheRef.current.search
      }
      routerSearchCacheRef.current = { keys: watchKeys, key, search: filtered }
      return filtered
    }, [
      isBrowserBacked,
      browserSearchParams,
      routerSearch,
      JSON.stringify(watchKeys)
    ])

    return {
      searchParams: isBrowserBacked ? browserSearchParams : routerSearchParams,
      isBrowserBacked,
      routerLocation,
      routerHref,
      routerSearch
    }
  }

  function useNuqsReactRouterBasedAdapter(
    watchKeys: string[]
  ): AdapterInterface {
    const navigate = useNavigate()
    const {
      searchParams,
      isBrowserBacked,
      routerLocation,
      routerHref,
      routerSearch
    } = useReactRouterSearchParams(watchKeys)

    const routerLocationRef = useRef(routerLocation)
    routerLocationRef.current = routerLocation
    const routerHrefRef = useRef(routerHref)
    routerHrefRef.current = routerHref

    const routerSearchSnapshotRef = useRef(routerSearch)
    const prevRouterSearchRef = useRef(routerSearch)
    if (prevRouterSearchRef.current !== routerSearch) {
      prevRouterSearchRef.current = routerSearch
      routerSearchSnapshotRef.current = routerSearch
    }

    const getSearchParamsSnapshot = useCallback(() => {
      if (isBrowserBacked && typeof location !== 'undefined') {
        return new URLSearchParams(location.search)
      }
      return new URLSearchParams(routerSearchSnapshotRef.current)
    }, [isBrowserBacked])

    const updateUrl = useCallback(
      (search: URLSearchParams, options: AdapterOptions) => {
        const searchString = renderQueryString(search)
        if (!isBrowserBacked) {
          routerSearchSnapshotRef.current = searchString
          const currentLocation = routerLocationRef.current
          debug(
            20,
            adapter,
            (currentLocation?.pathname ?? '') +
              searchString +
              (currentLocation?.hash ?? '')
          )
          const maybePromise = navigate(
            {
              hash: currentLocation?.hash ?? '',
              search: searchString
            },
            {
              replace: options.history !== 'push',
              preventScrollReset: true,
              state: currentLocation?.state
            }
          )
          if (options.scroll && typeof window !== 'undefined') {
            window.scrollTo(0, 0)
          }
          return maybePromise instanceof Promise ? maybePromise : undefined
        }
        startTransition(() => {
          emitter.emit('update', search)
        })
        const url = new URL(location.href)
        url.search = searchString
        debug(20, adapter, url)
        if (routerHrefRef.current !== undefined) {
          lastBrowserShallow = {
            href: url.href,
            routerHref: routerHrefRef.current
          }
        }
        // First, update the URL locally without triggering a network request,
        // this allows keeping a reactive URL if the network is slow.
        const updateMethod =
          options.history === 'push' ? history.pushState : history.replaceState
        setQueueResetMutex(options.shallow ? 1 : 2)
        updateMethod.call(
          history,
          history.state, // Maintain the history state
          historyUpdateMarker,
          url
        )
        let navigationSettled: Promise<void> | undefined
        if (options.shallow === false) {
          const maybePromise = navigate(
            {
              // Somehow passing the full URL object here strips the search params
              // when accessing the request.url in loaders.
              hash: url.hash,
              search: url.search
            },
            {
              replace: true,
              preventScrollReset: true,
              state: history.state?.usr
            }
          )
          // Returning the navigation promise (v7+) turns the user's
          // startTransition into an async action, keeping isPending true
          // until loaders have settled (#1184). It must come from the router,
          // not from observing a commit: while the action is pending, React
          // entangles the router's own transition-wrapped state updates with
          // it, so waiting on a commit would deadlock.
          if (maybePromise instanceof Promise) {
            navigationSettled = maybePromise
          }
        }
        if (options.scroll) {
          window.scrollTo(0, 0)
        }
        return navigationSettled
      },
      [navigate, isBrowserBacked]
    )

    return {
      searchParams,
      ...(isBrowserBacked ? {} : { pathname: routerLocation?.pathname }),
      updateUrl,
      getSearchParamsSnapshot,
      autoResetQueueOnUpdate: !isBrowserBacked
    }
  }

  function useOptimisticSearchParams(
    watchKeys: string[] = []
  ): URLSearchParams {
    return useReactRouterSearchParams(watchKeys).searchParams
  }
  /**
   * Sync shallow updates of the URL with the useOptimisticSearchParams hook.
   *
   * By default, the useOptimisticSearchParams hook will only react to internal nuqs updates.
   * If third party code updates the History API directly, use this function to
   * enable useOptimisticSearchParams to react to those changes.
   *
   * Note: this is actually required in React Router frameworks to follow Link navigations.
   */
  applyHistoryPatch(emitter, adapter)

  return {
    NuqsAdapter: createAdapterProvider(useNuqsReactRouterBasedAdapter),
    useOptimisticSearchParams
  }
}
