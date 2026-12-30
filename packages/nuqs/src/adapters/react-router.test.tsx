import React from 'react'
import { renderToString } from 'react-dom/server'
import {
  createMemoryRouter,
  RouterProvider,
  useHref,
  useLocation,
  useSearchParams
} from 'react-router'
import {
  createMemoryRouter as createMemoryRouterV6,
  RouterProvider as RouterProviderV6
} from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetQueues } from '../lib/queues/reset'
import { ThrottledQueue } from '../lib/queues/throttle'
import { useQueryState } from '../useQueryState'
import { useAdapter } from './lib/context'
import type { AdapterInterface } from './lib/defs'
import { createReactRouterBasedAdapter } from './lib/react-router'
import { NuqsAdapter as NuqsAdapterV6 } from './react-router/v6'
import { NuqsAdapter } from './react-router/v7'

afterEach(() => {
  vi.unstubAllGlobals()
  resetQueues()
})

async function flushQueuedUpdate(
  initialEntry: string,
  { useRouterNavigate = false }: { useRouterNavigate?: boolean } = {}
) {
  let router!: ReturnType<typeof createMemoryRouter>
  let adapter: AdapterInterface | undefined

  const adapterImpl = useRouterNavigate
    ? createReactRouterBasedAdapter({
        adapter: 'react-router-test',
        useLocation,
        useHref,
        useNavigate: () => (to, opts) => router.navigate(to, opts),
        useSearchParams
      })
    : { NuqsAdapter }

  const Adapter = adapterImpl.NuqsAdapter

  function Test() {
    adapter = useAdapter(['query'])
    return null
  }

  router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <Adapter>
            <Test />
          </Adapter>
        )
      }
    ],
    { initialEntries: [initialEntry] }
  )

  renderToString(<RouterProvider router={router} />)

  const queue = new ThrottledQueue()
  queue.push({ key: 'query', query: 'updated', options: {} })
  const search = await queue.flush(adapter!)
  return { adapter: adapter!, router, search }
}

describe('adapters/react-router (memory router)', () => {
  it('reads initialEntries search params from the memory router and ignores window.location.search', () => {
    vi.stubGlobal('location', new URL('https://example.com/?query=browser'))
    let renderedQuery: string | null = null

    function Test() {
      const [query] = useQueryState('query')
      renderedQuery = query
      return <span>{query}</span>
    }

    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <Test />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/?query=memory'] }
    )

    const html = renderToString(<RouterProvider router={router} />)
    expect(renderedQuery).toBe('memory')
    expect(html).toContain('memory')
  })

  it('preserves router-only search params when flushing a queued update', async () => {
    vi.stubGlobal(
      'location',
      new URL('https://example.com/?browserOnly=ignored')
    )
    const { adapter, router, search } = await flushQueuedUpdate(
      '/?routerOnly=preserved',
      { useRouterNavigate: true }
    )

    expect(adapter.searchParams.has('routerOnly')).toBe(false)
    expect(Object.fromEntries(search)).toEqual({
      routerOnly: 'preserved',
      query: 'updated'
    })
    expect(router.state.location.search).toBe(
      '?routerOnly=preserved&query=updated'
    )
    expect(location.search).toBe('?browserOnly=ignored')
  })

  it('keeps untouched router search params intact when flushing a queued update', async () => {
    const raw = '?tag=a&tag=b&v=1.10&id=12345678901234567890&s=%22exact%22'
    const { router } = await flushQueuedUpdate(`/${raw}`, {
      useRouterNavigate: true
    })

    expect(router.state.location.search).toBe(`${raw}&query=updated`)
  })

  it('updates the memory router without mutating window.location or window.history when path matches window.location', async () => {
    const replaceState = vi.fn()
    const pushState = vi.fn()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      scrollTo: vi.fn()
    })
    vi.stubGlobal('location', new URL('https://example.com/'))
    vi.stubGlobal('history', { state: null, replaceState, pushState })

    const { router } = await flushQueuedUpdate('/', {
      useRouterNavigate: true
    })

    expect(router.state.location.search).toBe('?query=updated')
    expect(location.search).toBe('')
    expect(replaceState).not.toHaveBeenCalled()
    expect(pushState).not.toHaveBeenCalled()
  })

  it('does not leak state between independent createMemoryRouter instances', async () => {
    vi.stubGlobal('location', new URL('https://example.com/'))
    await flushQueuedUpdate('/?query=from-first', {
      useRouterNavigate: true
    })

    let secondQuery: string | null = 'unset'
    function SecondTest() {
      const [query] = useQueryState('query')
      secondQuery = query
      return <span>{query ?? 'empty'}</span>
    }

    const secondRouter = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <SecondTest />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/'] }
    )

    const html = renderToString(<RouterProvider router={secondRouter} />)
    expect(secondQuery).toBeNull()
    expect(html).toContain('empty')
  })

  it('reads initialEntries search params with react-router/v6 NuqsAdapter', () => {
    vi.stubGlobal('location', new URL('https://example.com/?query=browser'))
    let renderedQuery: string | null = null

    function Test() {
      const [query] = useQueryState('query')
      renderedQuery = query
      return <span>{query}</span>
    }

    const router = createMemoryRouterV6(
      [
        {
          path: '/',
          element: (
            <NuqsAdapterV6>
              <Test />
            </NuqsAdapterV6>
          )
        }
      ],
      { initialEntries: ['/?query=memory-v6'] }
    )

    const html = renderToString(<RouterProviderV6 router={router} />)
    expect(renderedQuery).toBe('memory-v6')
    expect(html).toContain('memory-v6')
  })
})
