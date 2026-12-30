import { usePathname } from 'next/navigation.js'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, renderHook } from 'vitest-browser-react'
import { globalThrottleQueue } from '../../lib/queues/throttle'
import { NuqsAdapter } from './app'
import { useNuqsNextAppRouterAdapter } from './impl.app'

// `useSearchParams()` returns `null` when rendered outside a SearchParamsContext
// provider (e.g. `app/global-error` before Next 15.2, or isolated mounts/tests).
// nuqs builds without a `pages/` dir, so it only sees the non-null app-router
// overload — this null path can't surface from types, only by forcing it here.
// The adapter must still expose a non-null `searchParams` (AdapterInterface).
vi.mock('next/navigation.js', () => ({
  default: {},
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: vi.fn(() => '/'),
  useSearchParams: () => null
}))

describe('Next App Router Adapter', () => {
  afterEach(() => {
    vi.mocked(usePathname).mockReset()
    globalThrottleQueue.reset()
  })

  it('clears flushed queries on popstate while NavigationSpy is suspended', async () => {
    const pending = new Promise(() => {})
    vi.mocked(usePathname).mockImplementation(() => {
      throw pending
    })
    await render(<NuqsAdapter>{null}</NuqsAdapter>)

    globalThrottleQueue.push({
      key: 'tab',
      query: 'b',
      options: { history: 'push', shallow: true }
    })
    await globalThrottleQueue.flush({
      updateUrl: vi.fn(),
      autoResetQueueOnUpdate: false
    })
    expect(globalThrottleQueue.getQueuedQuery('tab')).toBe('b')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(globalThrottleQueue.getQueuedQuery('tab')).toBeUndefined()
  })

  it('coalesces a null `useSearchParams()` into a non-null URLSearchParams', async () => {
    const { result } = await renderHook(() => useNuqsNextAppRouterAdapter())
    expect(result.current.searchParams).toBeInstanceOf(URLSearchParams)
    expect(result.current.searchParams.size).toBe(0)
  })
})
