import { createElement, Suspense } from 'react'
import { createAdapterProvider, type AdapterProps } from '../lib/context'
import {
  NavigationSpy,
  useNuqsNextAppRouterAdapter,
  usePopStateQueueReset
} from './impl.app'

const Provider = createAdapterProvider(useNuqsNextAppRouterAdapter)

export function NuqsAdapter({
  children,
  ...adapterProps
}: AdapterProps & {
  children: React.ReactNode
}): React.ReactElement {
  // Back/Forward can fire before NavigationSpy's Suspense boundary hydrates.
  usePopStateQueueReset()
  return createElement(Provider, {
    ...adapterProps,
    children: [
      createElement(Suspense, {
        key: 'nuqs-adapter-suspense-navspy',
        children: createElement(NavigationSpy)
      }),
      children
    ]
  })
}
