import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { resetQueues } from '../lib/queues/reset'
import { parseAsInteger } from '../parsers'
import { useQueryState } from '../useQueryState'
import { NuqsAdapter } from './next'

// What the Next.js app router would give us, driven by the tests
// to simulate client-side navigations.
const nextState = vi.hoisted(() => ({
  pathname: '/a',
  searchParams: new URLSearchParams(),
  // What `next/compat/router` returns: null unless the pages router is mounted
  pagesRouter: null as null | {
    query: Record<string, string>
    events: { on: (...args: unknown[]) => void; off: () => void }
  }
}))

vi.mock('next/navigation.js', () => ({
  default: {},
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => nextState.pathname,
  useSearchParams: () => nextState.searchParams
}))

vi.mock('next/compat/router.js', () => ({
  default: {},
  useRouter: () => nextState.pagesRouter
}))

// The test runner keeps its own search params on the page URL
function currentSearch() {
  return new URLSearchParams(location.search)
}

function Page() {
  const [page, setPage] = useQueryState('page', parseAsInteger.withDefault(1))
  return (
    <button data-testid="page" onClick={() => setPage(2)}>
      {page}
    </button>
  )
}

function App() {
  return (
    <NuqsAdapter>
      {/* Keyed by pathname: a navigation mounts the next page's hooks */}
      <Page key={nextState.pathname} />
    </NuqsAdapter>
  )
}

describe('adapters/next (router-agnostic)', () => {
  const initialUrl = location.href

  beforeEach(() => {
    nextState.pathname = '/a'
    nextState.searchParams = new URLSearchParams()
    nextState.pagesRouter = null
  })
  afterEach(() => {
    resetQueues()
    history.replaceState(null, '', initialUrl)
  })

  // Runs first: the app router spy patches the history methods for good.
  it('only listens to the pages router when it is mounted', async () => {
    const on = vi.fn()
    nextState.pagesRouter = { query: {}, events: { on, off: vi.fn() } }
    await render(<App />)
    // Both the adapter hook and the pages router navigation spy subscribe
    const subscriptions = (event: string) =>
      on.mock.calls.filter(([name]) => name === event)
    expect(subscriptions('routeChangeStart')).toHaveLength(2)
    expect(subscriptions('beforeHistoryChange')).toHaveLength(2)
    // The app router spy would react to the pages router's own history calls
    expect(history.pushState.name).not.toBe('nuqs_pushState')
  })

  // https://github.com/47ng/nuqs/issues/1622
  it('does not carry a value over to the next page in the app router', async () => {
    const screen = await render(<App />)
    await expect.element(screen.getByTestId('page')).toHaveTextContent('1')

    await screen.getByTestId('page').click()
    await expect.element(screen.getByTestId('page')).toHaveTextContent('2')
    await expect.poll(() => currentSearch().get('page')).toBe('2')
    // useSearchParams is reactive to shallow URL updates
    nextState.searchParams = new URLSearchParams('page=2')
    await screen.rerender(<App />)
    await expect.element(screen.getByTestId('page')).toHaveTextContent('2')

    // Following a <Link> to another page, which has no search params
    const nextUrl = new URL(location.href)
    nextUrl.searchParams.delete('page')
    history.pushState(null, '', nextUrl)
    nextState.pathname = '/b'
    nextState.searchParams = new URLSearchParams()
    await screen.rerender(<App />)
    await expect.element(screen.getByTestId('page')).toHaveTextContent('1')
  })
})
