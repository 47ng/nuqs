import React, { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { unstable_createAdapterProvider } from './adapters/custom'
import { filterSearchParams } from './adapters/lib/key-isolation'
import { renderQueryString } from './lib/url-encoding'
import { resetQueues } from './lib/queues/reset'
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
const useLaggingAdapter = () => ({
  searchParams: useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => adapterSearchParams
  ),
  updateUrl(search: URLSearchParams) {
    history.replaceState(
      null,
      '',
      renderQueryString(search) || location.pathname
    )
  },
  autoResetQueueOnUpdate: false
})
const LaggingAdapter = unstable_createAdapterProvider(useLaggingAdapter)

// Same, but each hook only gets the keys it watches.
const LaggingIsolatedAdapter = unstable_createAdapterProvider(watchKeys => {
  const adapter = useLaggingAdapter()
  return {
    ...adapter,
    searchParams: filterSearchParams(adapter.searchParams, watchKeys)
  }
})

const urlValue = (key: string) => new URLSearchParams(location.search).get(key)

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

function Sibling() {
  const [, setC] = useQueryState('c')
  return <button data-testid="write-c" onClick={() => void setC('x')} />
}

function ClearProbe() {
  const [{ b }, setValues] = useQueryStates({
    b: parseAsString,
    c: parseAsString
  })
  return (
    <>
      <button
        data-testid="clear-b"
        onClick={() => void setValues({ b: null })}
      />
      <output data-testid="b">{b ?? 'null'}</output>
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

  // Regression for https://github.com/47ng/nuqs/issues/1677
  it('keeps a key cleared when a hook that does not watch it syncs', async () => {
    history.replaceState(null, '', '?b=old')
    catchUpWithUrl()
    await render(
      <LaggingIsolatedAdapter>
        <Sibling />
        <ClearProbe />
      </LaggingIsolatedAdapter>
    )
    await expect.element(page.getByTestId('b')).toHaveTextContent('old')
    await click('clear-b')
    await expect.poll(() => urlValue('b')).toBeNull()
    await click('write-c')
    await expect.poll(() => urlValue('c')).toBe('x')
    await expect.element(page.getByTestId('b')).toHaveTextContent('null')
    catchUpWithUrl()
    await expect.element(page.getByTestId('b')).toHaveTextContent('null')
  })
})
