import React, { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { unstable_createAdapterProvider } from './adapters/custom'
import { filterSearchParams } from './adapters/lib/key-isolation'
import { renderQueryString } from './lib/url-encoding'
import { resetQueues } from './lib/queues/reset'
import { globalThrottleQueue } from './lib/queues/throttle'
import { parseAsString } from './parsers'
import { useQueryState } from './useQueryState'
import { useQueryStates } from './useQueryStates'

// Adapter whose search params only follow the URL when told to,
// like routers that apply URL updates in a transition.
let adapterSearchParams = new URLSearchParams()
const listeners = new Set<() => void>()
function catchUpWithUrl() {
  adapterSearchParams = new URLSearchParams(location.search)
  listeners.forEach(listener => listener())
}
function useLaggingAdapter() {
  return {
    searchParams: useSyncExternalStore(
      listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      () => adapterSearchParams
    ),
    updateUrl(search: URLSearchParams) {
      const url = new URL(location.href)
      url.search = renderQueryString(search)
      history.replaceState(null, '', url)
    },
    autoResetQueueOnUpdate: false
  }
}
// Hooks see every key, like the Next.js adapters
const LaggingAdapter = unstable_createAdapterProvider(() => ({
  ...useLaggingAdapter(),
  keyIsolation: false
}))

// Same, but hooks only see the keys they watch (key isolation, the default)
const IsolatedLaggingAdapter = unstable_createAdapterProvider(watchKeys => {
  const adapter = useLaggingAdapter()
  return {
    ...adapter,
    searchParams: filterSearchParams(adapter.searchParams, watchKeys)
  }
})

const urlValue = (key: string) => new URLSearchParams(location.search).get(key)

// Lets React commit and run effects before the next step
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

const click = (testId: string) =>
  page
    .getByTestId(testId)
    .element()
    .dispatchEvent(new MouseEvent('click', { bubbles: true }))

function Probe() {
  const [{ a }, setValues] = useQueryStates({
    a: parseAsString,
    b: parseAsString
  })
  return (
    <>
      <button
        data-testid="write-a"
        onClick={() => void setValues({ a: 'item-1' })}
      />
      <button
        data-testid="write-b"
        onClick={() => void setValues({ b: 'x' })}
      />
      <output data-testid="a">{a}</output>
    </>
  )
}

describe('useQueryStates: adapter lagging behind the URL', () => {
  const originalUrl = location.href

  afterEach(async () => {
    await cleanup()
    resetQueues()
    history.replaceState(history.state, '', originalUrl)
  })

  async function writeAThenB() {
    catchUpWithUrl()
    await render(
      <LaggingAdapter>
        <Probe />
      </LaggingAdapter>
    )
    await click('write-a')
    await expect.poll(() => urlValue('a')).toBe('item-1')
    await click('write-b')
    await expect.poll(() => urlValue('b')).toBe('x')
  }

  // Regression for https://github.com/47ng/nuqs/issues/1612
  it('keeps a flushed value while the adapter has not caught up', async () => {
    await writeAThenB()
    await expect.element(page.getByTestId('a')).toHaveTextContent('item-1')
    catchUpWithUrl()
    await expect.element(page.getByTestId('a')).toHaveTextContent('item-1')
  })

  it('syncs to an external URL change once the adapter catches up', async () => {
    await writeAThenB()
    const search = new URLSearchParams(location.search)
    search.set('a', 'other')
    history.replaceState(null, '', `?${search}`)
    catchUpWithUrl()
    await expect.element(page.getByTestId('a')).toHaveTextContent('other')
  })

  it('lets a hook that does not watch a key drop it once the adapter shows it', async () => {
    const committed: Array<string | null> = []
    function Watcher({ onCleared }: { onCleared: () => void }) {
      const [a, setA] = useQueryState('a', parseAsString)
      useLayoutEffect(() => {
        committed.push(a)
      }, [a])
      return (
        <button
          data-testid="clear-a"
          onClick={() => void setA(null).then(onCleared)}
        />
      )
    }
    function Sibling() {
      const [, setB] = useQueryState('b', parseAsString)
      return <button data-testid="write-b" onClick={() => void setB('x')} />
    }
    function App() {
      const [showWatcher, setShowWatcher] = useState(true)
      return (
        <>
          <Sibling />
          {showWatcher && <Watcher onCleared={() => setShowWatcher(false)} />}
          <button data-testid="show" onClick={() => setShowWatcher(true)} />
        </>
      )
    }
    history.replaceState(null, '', '?a=old')
    catchUpWithUrl()
    await render(
      <LaggingAdapter>
        <App />
      </LaggingAdapter>
    )
    // The watcher unmounts before the adapter shows `a` cleared
    await click('clear-a')
    await expect.element(page.getByTestId('clear-a')).not.toBeInTheDocument()
    await click('write-b')
    await expect.poll(() => urlValue('b')).toBe('x')
    // The sibling sees all keys, so its effect can drop the cleared `a`
    catchUpWithUrl()
    await settle()
    history.replaceState(null, '', '?b=x&a=new')
    catchUpWithUrl()
    await settle()
    committed.length = 0
    await click('show')
    await expect.poll(() => committed).toEqual(['new'])
  })
})

describe('useQueryStates: lagging adapter with key isolation', () => {
  const originalUrl = location.href

  afterEach(async () => {
    await cleanup()
    resetQueues()
    history.replaceState(history.state, '', originalUrl)
  })

  let committed: Array<string | null> = []

  // Syncs before the watcher, and doesn't watch the `a` URL key.
  function Sibling() {
    const [, setB] = useQueryState('b', parseAsString)
    return (
      <>
        <button data-testid="write-b" onClick={() => void setB('x')} />
        <button data-testid="write-b-again" onClick={() => void setB('y')} />
      </>
    )
  }

  // When also watching `b`, writing it renders before the adapter catches up.
  function Watcher({ watchB = false }) {
    const [{ value }, setValues] = useQueryStates(
      watchB
        ? { value: parseAsString, b: parseAsString }
        : { value: parseAsString },
      { urlKeys: { value: 'a' } }
    )
    useLayoutEffect(() => {
      committed.push(value)
    }, [value])
    return (
      <button
        data-testid="clear-a"
        onClick={() => void setValues({ value: null })}
      />
    )
  }

  async function clearAThenWriteB(watcher: React.ReactNode) {
    const url = new URL(location.href)
    url.search = '?a=old'
    history.replaceState(null, '', url)
    catchUpWithUrl()
    committed = []
    await render(
      <IsolatedLaggingAdapter>
        <Sibling />
        {watcher}
      </IsolatedLaggingAdapter>
    )
    await click('clear-a')
    await expect.poll(() => urlValue('a')).toBeNull()
    await click('write-b')
    await expect.poll(() => urlValue('b')).toBe('x')
  }

  // Regression for https://github.com/47ng/nuqs/issues/1677
  it('keeps a key cleared when a hook that does not watch it syncs', async () => {
    await clearAThenWriteB(<Watcher watchB />)
    catchUpWithUrl()
    await click('write-b-again')
    await expect.poll(() => urlValue('b')).toBe('y')
    expect(committed).toEqual(['old', null])
    // The watcher confirmed the cleared `a` URL key once its adapter showed it
    expect(globalThrottleQueue.getQueuedQuery('a')).toBeUndefined()
  })

  it('syncs a cleared key when its value is restored in the URL', async () => {
    await clearAThenWriteB(<Watcher />)
    // The adapter never moved from `old`, so it has no change to notify.
    const search = new URLSearchParams(location.search)
    search.set('a', 'old')
    history.replaceState(null, '', `?${search}`)
    await click('write-b-again')
    await expect.poll(() => committed).toEqual(['old', null, 'old'])
  })
})
