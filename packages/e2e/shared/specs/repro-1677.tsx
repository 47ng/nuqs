'use client'

import { parseAsString, useQueryState, useQueryStates } from 'nuqs'
import { useEffect } from 'react'

let setC: (value: string) => void

// Rendered before the Watcher, so that this hook's acknowledge effect
// (watching only `c`) runs first. It used to drop the cleared `b` with key
// isolation (#1677).
function Sibling() {
  const [, set] = useQueryState('c', parseAsString)
  useEffect(() => {
    setC = value => void set(value)
  }, [set])
  return null
}

// Also watches `c`, so writing it renders this hook again while the router
// may still show `b=old`.
function Watcher() {
  const [{ b, c }, set] = useQueryStates({ b: parseAsString, c: parseAsString })
  useEffect(() => {
    console.log(`commit:${b ?? '<null>'}`)
  }, [b])
  return (
    <>
      <button
        onClick={async () => {
          await set({ b: null })
          setC('typed')
        }}
      >
        clear
      </button>
      <pre id="b">{String(b)}</pre>
      <pre id="c">{String(c)}</pre>
    </>
  )
}

export function Repro1677() {
  return (
    <>
      <Sibling />
      <Watcher />
    </>
  )
}
