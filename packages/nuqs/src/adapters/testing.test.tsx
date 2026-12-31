import React from 'react'
import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { useAdapter } from './lib/context'
import type { AdapterInterface } from './lib/defs'
import { NuqsTestingAdapter } from './testing'

// useQueryStates falls back to the global `location` when the adapter has no
// pathname, which crashes in tests without one (#1689). The read happens in an
// effect, so this checks the adapter instead of rendering a hook.
it('provides a pathname (#1689)', () => {
  let adapter: AdapterInterface | undefined
  function Probe() {
    adapter = useAdapter([])
    return null
  }
  renderToString(
    <NuqsTestingAdapter>
      <Probe />
    </NuqsTestingAdapter>
  )
  expect(adapter?.pathname).toBe('/')
})
