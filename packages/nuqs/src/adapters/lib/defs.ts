import type { Options } from '../../defs'

export type AdapterOptions = Pick<Options, 'history' | 'scroll' | 'shallow'>

/**
 * Optionally return a Promise that resolves when the router has fully applied
 * the update (eg: after navigation and route loaders settle). It is passed to
 * the user's startTransition, keeping its isPending flag true until settlement
 * on React 19. The Promise should not reject: rejections bypass nuqs and
 * surface through React's transition error handling.
 */
export type UpdateUrlFunction = (
  search: URLSearchParams,
  options: Required<AdapterOptions>
) => void | Promise<void>

export type UseAdapterHook = (watchKeys: string[]) => AdapterInterface

export type AdapterInterface = {
  searchParams: URLSearchParams
  pathname?: string
  updateUrl: UpdateUrlFunction
  getSearchParamsSnapshot?: () => URLSearchParams
  rateLimitFactor?: number
  /**
   * Whether to clear queued values once they are written to the URL
   * (default: true). Set to false when `searchParams` can lag behind the URL
   * (eg: when updated in a transition), so that hooks keep reading the values
   * they wrote until `searchParams` shows them.
   */
  autoResetQueueOnUpdate?: boolean
  /**
   * Whether `searchParams` can be out of date for keys the hook doesn't watch
   * (default: true), eg: when it only holds the watched keys.
   * Only used with `autoResetQueueOnUpdate: false`.
   *
   * Set to false when every key in `searchParams` is as up to date as the
   * watched ones, so that any hook can confirm a queued value once it shows it.
   * Setting it to false wrongly makes hooks render outdated values while the
   * URL updates (#1677). Leaving it to true when it could be false keeps
   * queued values around longer, so a hook mounting meanwhile can render one
   * that the URL has since changed.
   */
  keyIsolation?: boolean
}
