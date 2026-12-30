import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useBlocker
} from '@tanstack/react-router'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render } from 'vitest-browser-react'
import { resetQueues } from '../lib/queues/reset'
import { debounce, throttle } from '../lib/queues/rate-limiting'
import { parseAsString } from '../parsers'
import { useQueryState } from '../useQueryState'
import type { Options } from '../defs'
import { NuqsAdapter } from './tanstack-router'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

let setStart: ((value: string | null, options?: Options) => unknown) | null =
  null

function Start() {
  const [, setValue] = useQueryState('test', parseAsString)
  setStart = setValue
  return <p>start</p>
}

function End() {
  const [value] = useQueryState('test', parseAsString)
  return <p data-testid="end">{value ?? 'empty'}</p>
}

// Makes the router update the history asynchronously,
// once the blockers have resolved.
function NeverBlock() {
  useBlocker({ shouldBlockFn: () => false })
  return null
}

function createTestRouter(withBlocker: boolean) {
  const root = createRootRoute({
    component: () => (
      <NuqsAdapter>
        {withBlocker && <NeverBlock />}
        <Outlet />
      </NuqsAdapter>
    )
  })
  const start = createRoute({
    getParentRoute: () => root,
    path: '/start',
    component: Start
  })
  const end = createRoute({
    getParentRoute: () => root,
    path: '/end',
    component: End
  })
  return createRouter({
    routeTree: root.addChildren([start, end]),
    history: createBrowserHistory()
  })
}

describe('TanStack Router adapter: pending updates and navigation', () => {
  const originalUrl = location.href

  beforeEach(() => {
    history.replaceState(null, '', '/start')
  })

  afterEach(async () => {
    await cleanup()
    resetQueues()
    setStart = null
    history.replaceState(history.state, '', originalUrl)
  })

  async function mount(withBlocker = false) {
    const router = createTestRouter(withBlocker)
    await render(<RouterProvider router={router} />)
    await expect.poll(() => setStart).not.toBeNull()
    await expect.poll(() => location.pathname).toBe('/start')
    return router
  }

  it.each([
    ['debounced', { limitUrlUpdates: debounce(100) }],
    ['throttled', { limitUrlUpdates: throttle(100) }]
  ])(
    'drops a %s update that is pending when the app navigates',
    async (_, options) => {
      const router = await mount()
      // Let a first flush through to enable the throttling of the next one.
      await setStart!('flushed', options)
      await expect.poll(() => location.search).toBe('?test=flushed')
      void setStart!('pending', options)
      await router.navigate({ to: '/end' })
      await delay(300)
      expect(location.pathname).toBe('/end')
      expect(location.search).toBe('')
    }
  )

  it('applies updates after a navigation to a new location', async () => {
    const router = await mount()
    await router.navigate({ to: '/end' })
    await expect.poll(() => location.pathname).toBe('/end')
    await router.navigate({ to: '/start' })
    await expect.poll(() => location.pathname).toBe('/start')
    await setStart!('after')
    expect(location.pathname).toBe('/start')
    expect(location.search).toBe('?test=after')
  })

  it.each([
    ['', false],
    [' behind a navigation blocker', true]
  ])(
    'keeps pending updates when nuqs itself pushes to the history%s',
    async (_, withBlocker) => {
      await mount(withBlocker)
      void setStart!('a', { history: 'push' })
      void setStart!('b', {
        history: 'push',
        limitUrlUpdates: debounce(50)
      })
      await expect.poll(() => location.search).toBe('?test=b')
      expect(location.pathname).toBe('/start')
    }
  )
})
