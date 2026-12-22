import { useRouter } from 'next/compat/router.js'
import { createElement, Suspense } from 'react'
import { createAdapterProvider, type AdapterProvider } from './lib/context'
import type { AdapterInterface } from './lib/defs'
import {
  NavigationSpy as AppRouterNavigationSpy,
  useNuqsNextAppRouterAdapter
} from './next/impl.app'
import {
  isPagesRouter,
  NavigationSpy as PagesRouterNavigationSpy,
  useNuqsNextPagesRouterAdapter
} from './next/impl.pages'

function useNuqsNextAdapter(): AdapterInterface {
  const pagesRouterImpl = useNuqsNextPagesRouterAdapter()
  const appRouterImpl = useNuqsNextAppRouterAdapter()
  return {
    searchParams: appRouterImpl.searchParams,
    updateUrl(search, options) {
      if (isPagesRouter()) {
        return pagesRouterImpl.updateUrl(search, options)
      } else {
        return appRouterImpl.updateUrl(search, options)
      }
    },
    autoResetQueueOnUpdate: false,
    keyIsolation: false
  }
}

// Each router needs its own way of detecting navigation to reset the queues,
// so we mount the spy that matches the router we are rendered in.
// `next/compat/router` returns null when the pages router is not mounted
// (ie: in the app router), on both the server and the client.
function NavigationSpy() {
  const isAppRouter = useRouter() === null
  return isAppRouter
    ? createElement(Suspense, {
        children: createElement(AppRouterNavigationSpy)
      })
    : createElement(PagesRouterNavigationSpy)
}

const Provider = createAdapterProvider(useNuqsNextAdapter)

export const NuqsAdapter: AdapterProvider = ({ children, ...adapterProps }) =>
  createElement(Provider, {
    ...adapterProps,
    children: [
      createElement(NavigationSpy, { key: 'nuqs-adapter-navigation-spy' }),
      children
    ]
  }) as ReturnType<AdapterProvider>
