import React from 'react'
import {
  createBrowserRouter,
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  useLocation
} from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'
import { resetQueues } from '../lib/queues/reset'
import { parseAsString } from '../parsers'
import { useQueryState } from '../useQueryState'
import { useQueryStates } from '../useQueryStates'
import { NuqsAdapter, useOptimisticSearchParams } from './react-router/v7'

const originalUrl = location.href

afterEach(() => {
  resetQueues()
  history.replaceState(null, '', originalUrl)
})

describe('adapters/react-router: memory router (browser)', () => {
  it('reads initialEntries search params and ignores window.location.search', async () => {
    history.replaceState(null, '', '/?query=browser&browserOnly=ignored')

    function Test() {
      const [query] = useQueryState('query')
      const [browserOnly] = useQueryState('browserOnly')
      const optimistic = useOptimisticSearchParams()
      return (
        <div>
          <span data-testid="query">{query ?? 'null'}</span>
          <span data-testid="browserOnly">{browserOnly ?? 'null'}</span>
          <span data-testid="optimistic">{optimistic.toString()}</span>
        </div>
      )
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
      { initialEntries: ['/?query=memory&routerOnly=preserved'] }
    )

    await render(<RouterProvider router={router} />)
    await expect.element(page.getByTestId('query')).toHaveTextContent('memory')
    await expect
      .element(page.getByTestId('browserOnly'))
      .toHaveTextContent('null')
    await expect
      .element(page.getByTestId('optimistic'))
      .toHaveTextContent('query=memory&routerOnly=preserved')
  })

  it('updates memory router location.search without mutating window.location.search', async () => {
    history.replaceState(null, '', '/?browserOnly=ignored')

    function Test() {
      const [query, setQuery] = useQueryState('query')
      const optimistic = useOptimisticSearchParams()
      return (
        <div>
          <button
            data-testid="update"
            onClick={() => {
              void setQuery('updated')
            }}
          >
            {query ?? 'null'}
          </button>
          <button
            data-testid="push"
            onClick={() => {
              void setQuery('pushed', { history: 'push' })
            }}
          >
            push
          </button>
          <span data-testid="optimistic">{optimistic.toString()}</span>
        </div>
      )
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
      { initialEntries: ['/?routerOnly=preserved'] }
    )

    await render(<RouterProvider router={router} />)
    const user = userEvent.setup()
    await user.click(page.getByTestId('update'))

    await expect
      .element(page.getByTestId('update'))
      .toHaveTextContent('updated')
    await expect
      .element(page.getByTestId('optimistic'))
      .toHaveTextContent('routerOnly=preserved&query=updated')
    expect(router.state.location.search).toBe(
      '?routerOnly=preserved&query=updated'
    )
    expect(location.search).toBe('?browserOnly=ignored')

    await user.click(page.getByTestId('push'))
    await expect.element(page.getByTestId('update')).toHaveTextContent('pushed')
    expect(router.state.location.search).toBe(
      '?routerOnly=preserved&query=pushed'
    )
    expect(location.search).toBe('?browserOnly=ignored')
  })

  it('updates memory router when initialEntries matches window.location', async () => {
    history.replaceState(null, '', '/')

    function Test() {
      const [query, setQuery] = useQueryState('query')
      return (
        <button
          data-testid="update"
          onClick={() => {
            void setQuery('hello')
          }}
        >
          {query ?? 'null'}
        </button>
      )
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
      { initialEntries: ['/'] }
    )

    await render(<RouterProvider router={router} />)
    const user = userEvent.setup()
    await user.click(page.getByTestId('update'))

    await expect.element(page.getByTestId('update')).toHaveTextContent('hello')
    expect(router.state.location.search).toBe('?query=hello')
    expect(location.search).toBe('')
  })

  it('preserves router-only search params on batched queued updates', async () => {
    history.replaceState(null, '', '/?browserOnly=ignored')

    function Test() {
      const [{ a, b }, setValues] = useQueryStates({
        a: parseAsString,
        b: parseAsString
      })
      return (
        <button
          data-testid="batch"
          onClick={() => {
            void setValues({ a: '1', b: '2' })
          }}
        >
          {`${a ?? 'null'}|${b ?? 'null'}`}
        </button>
      )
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
      { initialEntries: ['/?routerOnly=preserved'] }
    )

    await render(<RouterProvider router={router} />)
    const user = userEvent.setup()
    await user.click(page.getByTestId('batch'))

    await expect.element(page.getByTestId('batch')).toHaveTextContent('1|2')
    await vi.waitFor(() => {
      expect(router.state.location.search).toBe('?routerOnly=preserved&a=1&b=2')
    })
    expect(location.search).toBe('?browserOnly=ignored')
  })

  it('does not leak state across remounted or simultaneous createMemoryRouter instances', async () => {
    history.replaceState(null, '', '/')

    function Instance({ id }: { id: string }) {
      const [query, setQuery] = useQueryState('query')
      const optimistic = useOptimisticSearchParams()
      return (
        <div>
          <button
            data-testid={`set-${id}`}
            onClick={() => {
              void setQuery(`from-${id}`)
            }}
          >
            {query ?? 'empty'}
          </button>
          <span data-testid={`opt-${id}`}>{optimistic.toString()}</span>
        </div>
      )
    }

    const router1 = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <Instance id="1" />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/'] }
    )

    const first = await render(<RouterProvider router={router1} />)
    const user = userEvent.setup()
    await user.click(page.getByTestId('set-1'))
    await expect.element(page.getByTestId('set-1')).toHaveTextContent('from-1')
    expect(router1.state.location.search).toBe('?query=from-1')
    await first.unmount()

    const router2 = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <Instance id="2" />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/'] }
    )

    const second = await render(<RouterProvider router={router2} />)
    await expect.element(page.getByTestId('set-2')).toHaveTextContent('empty')
    expect(router2.state.location.search).toBe('')
    await second.unmount()

    // Simultaneous independent memory routers do not cross-talk via history emitter
    const routerA = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <Instance id="a" />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/?query=init-a'] }
    )
    const routerB = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <NuqsAdapter>
              <Instance id="b" />
            </NuqsAdapter>
          )
        }
      ],
      { initialEntries: ['/?query=init-b'] }
    )

    await render(
      <>
        <RouterProvider router={routerA} />
        <RouterProvider router={routerB} />
      </>
    )
    await user.click(page.getByTestId('set-a'))
    await expect
      .element(page.getByTestId('opt-a'))
      .toHaveTextContent('query=from-a')
    await expect
      .element(page.getByTestId('opt-b'))
      .toHaveTextContent('query=init-b')
    expect(routerB.state.location.search).toBe('?query=init-b')
  })

  it('works with declarative MemoryRouter', async () => {
    history.replaceState(null, '', '/?query=browser')

    function Test() {
      const loc = useLocation()
      const [query, setQuery] = useQueryState('query')
      return (
        <div>
          <button
            data-testid="mem-btn"
            onClick={() => {
              void setQuery('mem-updated')
            }}
          >
            {query ?? 'null'}
          </button>
          <span data-testid="mem-loc">{loc.search}</span>
        </div>
      )
    }

    const rendered = await render(
      <MemoryRouter initialEntries={['/?query=mem-init']}>
        <NuqsAdapter>
          <Test />
        </NuqsAdapter>
      </MemoryRouter>
    )
    const user = userEvent.setup()
    await expect
      .element(page.getByTestId('mem-btn'))
      .toHaveTextContent('mem-init')
    await user.click(page.getByTestId('mem-btn'))
    await expect
      .element(page.getByTestId('mem-btn'))
      .toHaveTextContent('mem-updated')
    await expect
      .element(page.getByTestId('mem-loc'))
      .toHaveTextContent('?query=mem-updated')
    expect(location.search).toBe('?query=browser')
    await rendered.unmount()
  })
})

describe('adapters/react-router: browser router shallow behavior', () => {
  it('uses shallow history updates without re-running loaders and keeps late-mounted hooks in sync', async () => {
    history.replaceState(null, '', '/')
    const loader = vi.fn(() => null)

    function LateChild() {
      const [query] = useQueryState('query')
      return <span data-testid="late">{query ?? 'null'}</span>
    }

    function Test() {
      const [query, setQuery] = useQueryState('query')
      const optimistic = useOptimisticSearchParams()
      const [showLate, setShowLate] = React.useState(false)
      return (
        <div>
          <button
            data-testid="shallow-set"
            onClick={() => {
              void setQuery('shallow-val')
            }}
          >
            {query ?? 'null'}
          </button>
          <button data-testid="mount-late" onClick={() => setShowLate(true)}>
            mount
          </button>
          <span data-testid="opt">{optimistic.toString()}</span>
          {showLate ? <LateChild /> : null}
        </div>
      )
    }

    const router = createBrowserRouter([
      {
        path: '*',
        loader,
        element: (
          <NuqsAdapter>
            <Test />
          </NuqsAdapter>
        )
      }
    ])

    await render(<RouterProvider router={router} />)
    expect(loader).toHaveBeenCalledTimes(1)

    const user = userEvent.setup()
    await user.click(page.getByTestId('shallow-set'))
    await expect
      .element(page.getByTestId('shallow-set'))
      .toHaveTextContent('shallow-val')
    await expect
      .element(page.getByTestId('opt'))
      .toHaveTextContent('query=shallow-val')
    expect(location.search).toBe('?query=shallow-val')
    expect(loader).toHaveBeenCalledTimes(1)

    await user.click(page.getByTestId('mount-late'))
    await expect
      .element(page.getByTestId('late'))
      .toHaveTextContent('shallow-val')
  })
})
