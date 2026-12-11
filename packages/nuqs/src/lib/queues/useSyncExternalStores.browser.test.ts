import { createElement, useRef } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { renderHook } from 'vitest-browser-react'
import { createEmitter } from '../emitter'
import { useSyncExternalStores } from './useSyncExternalStores'

describe('useSyncExternalStores', () => {
  it('should handle an empty array of keys', async () => {
    const useTest = () =>
      useSyncExternalStores(
        [],
        (_, callback) => callback,
        _ => 'snapshot'
      )
    const { result } = await renderHook(useTest)
    expect(result.current).toEqual({})
  })
  it('should handle a single key', async () => {
    const useTest = () =>
      useSyncExternalStores(
        ['a'],
        (_, callback) => callback,
        _ => 'snapshot'
      )
    const { result } = await renderHook(useTest)
    expect(result.current).toEqual({ a: 'snapshot' })
  })
  it('should be reactive to changes in the store', async () => {
    const emitter = createEmitter()
    const store: Record<string, string> = {
      a: '0'
    }
    const useTest = () =>
      useSyncExternalStores(
        ['a'],
        (key, callback) => {
          emitter.on(key, callback)
          return () => emitter.off(key, callback)
        },
        key => store[key]
      )
    const { result, act } = await renderHook(useTest)
    expect(result.current).toEqual({ a: '0' })
    // Update the store
    await act(() => {
      store.a = '1'
      emitter.emit('a')
    })
    expect(result.current).toEqual({ a: '1' })
  })
  it('should be reactive to changes in the keys', async () => {
    const emitter = createEmitter()
    const store: Record<string, string> = {
      a: '0',
      b: '0'
    }
    const useTest = ({ keys = ['a'] }: { keys?: string[] } = {}) =>
      useSyncExternalStores(
        keys,
        (key, callback) => {
          emitter.on(key, callback)
          return () => emitter.off(key, callback)
        },
        key => store[key]
      )
    const { result, rerender } = await renderHook(useTest)
    expect(result.current).toEqual({ a: '0' })
    await rerender({ keys: ['b'] })
    expect(result.current).toEqual({ b: '0' })
  })
  it('should not re-render when a non-listened key changes', async () => {
    const emitter = createEmitter()
    const store: Record<string, string> = {
      a: '0',
      b: '0'
    }
    const useTest = () => {
      const renderCount = useRef(0)
      const result = useSyncExternalStores(
        ['a'],
        (key, callback) => {
          emitter.on(key, callback)
          return () => emitter.off(key, callback)
        },
        key => store[key]
      )
      return {
        renderCount: ++renderCount.current,
        result
      }
    }
    const { result, act } = await renderHook(useTest)
    expect(result.current.result).toEqual({ a: '0' })
    expect(result.current.renderCount).toBe(1)
    // Update another key
    await act(() => {
      store.b = '1'
      emitter.emit('b')
    })
    expect(result.current.result).toEqual({ a: '0' })
    expect(result.current.renderCount).toBe(1)
    // Update the listened key
    await act(() => {
      store.a = '1'
      emitter.emit('a')
    })
    expect(result.current.result).toEqual({ a: '1' })
    expect(result.current.renderCount).toBe(2)
  })
  it('should render the current snapshot on the server', () => {
    function Component() {
      const { a } = useSyncExternalStores(
        ['a'],
        () => () => {},
        () => 'server'
      )
      return a
    }
    expect(renderToString(createElement(Component))).toBe('server')
  })
  it('should rebuild the record when the keys change but values are equal', async () => {
    // Nothing queued for either key: both snapshots are undefined.
    const useTest = ({ keys = ['a'] }: { keys?: string[] } = {}) =>
      useSyncExternalStores(
        keys,
        () => () => {},
        () => undefined
      )
    const { result, rerender } = await renderHook(useTest)
    expect(result.current).toStrictEqual({ a: undefined })
    await rerender({ keys: ['b'] })
    expect(result.current).toStrictEqual({ b: undefined })
  })
  it('should tell null and undefined apart for one of several keys', async () => {
    const emitter = createEmitter()
    const store: Record<string, string | null | undefined> = { a: '0' }
    const useTest = () =>
      useSyncExternalStores(
        ['a', 'b'],
        (key, callback) => {
          emitter.on(key, callback)
          return () => emitter.off(key, callback)
        },
        key => store[key]
      )
    const { result, act } = await renderHook(useTest)
    expect(result.current).toStrictEqual({ a: '0', b: undefined })
    await act(() => {
      store.b = null
      emitter.emit('b')
    })
    expect(result.current).toStrictEqual({ a: '0', b: null })
    await act(() => {
      store.b = undefined
      emitter.emit('b')
    })
    expect(result.current).toStrictEqual({ a: '0', b: undefined })
  })
  it('should not mistake keys containing commas for a different key list', async () => {
    const useTest = ({ keys = ['a,b'] }: { keys?: string[] } = {}) =>
      useSyncExternalStores(
        keys,
        () => () => {},
        () => undefined
      )
    const { result, rerender } = await renderHook(useTest)
    expect(result.current).toStrictEqual({ 'a,b': undefined })
    await rerender({ keys: ['a', 'b'] })
    expect(result.current).toStrictEqual({ a: undefined, b: undefined })
  })
})
