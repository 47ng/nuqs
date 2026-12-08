import { setTimeout } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateUrlFunction } from '../../adapters/lib/defs'
import { DebounceController, DebouncedPromiseQueue } from './debounce'
import { ThrottledQueue, type UpdateQueueAdapterContext } from './throttle'

async function passThrough<T>(value: T): Promise<T> {
  return value
}

describe('debounce: DebouncedPromiseQueue', () => {
  it('calls the callback after the timer expired', () => {
    vi.useFakeTimers()
    const spy = vi.fn().mockResolvedValue('output')
    const queue = new DebouncedPromiseQueue<string, string>()
    queue.push('value', 100, spy)
    vi.advanceTimersToNextTimer()
    expect(spy).toHaveBeenCalledExactlyOnceWith('value')
  })
  it('debounces the queue', () => {
    vi.useFakeTimers()
    const spy = vi.fn().mockResolvedValue('output')
    const queue = new DebouncedPromiseQueue<string, string>()
    queue.push('a', 100, spy)
    queue.push('b', 100, spy)
    queue.push('c', 100, spy)
    vi.advanceTimersToNextTimer()
    expect(spy).toHaveBeenCalledExactlyOnceWith('c')
  })
  it('calls the callback of the most recent push', () => {
    vi.useFakeTimers()
    const stale = vi.fn().mockResolvedValue('stale')
    const latest = vi.fn().mockResolvedValue('latest')
    const queue = new DebouncedPromiseQueue<string, string>()
    queue.push('a', 100, stale)
    queue.push('b', 100, latest)
    vi.advanceTimersToNextTimer()
    expect(stale).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledExactlyOnceWith('b')
  })
  it('returns a stable promise to the next time the callback is called', async () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    const p1 = queue.push('a', 100, passThrough)
    const p2 = queue.push('b', 100, passThrough)
    expect(p1).toBe(p2)
    vi.advanceTimersToNextTimer()
    await expect(p1).resolves.toBe('b')
  })
  it('returns a new Promise once the callback is called', async () => {
    vi.useFakeTimers()
    let count = 0
    const callback = () => Promise.resolve(count++)
    const queue = new DebouncedPromiseQueue<string, number>()
    const p1 = queue.push('value', 100, callback)
    vi.advanceTimersToNextTimer()
    await expect(p1).resolves.toBe(0)
    const p2 = queue.push('value', 100, callback)
    expect(p2).not.toBe(p1)
    vi.advanceTimersToNextTimer()
    await expect(p2).resolves.toBe(1)
  })
  it('keeps a record of the last queued value', async () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    const p = queue.push('a', 100, passThrough)
    expect(queue.queuedValue).toBe('a')
    vi.advanceTimersToNextTimer()
    await expect(p).resolves.toBe('a')
    expect(queue.queuedValue).toBeUndefined()
  })
  it('clears the queued value when the callback returns its promise (not when it resolves)', () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    queue.push('a', 100, async input => {
      await setTimeout(100)
      return input
    })
    vi.advanceTimersByTime(100)
    expect(queue.queuedValue).toBeUndefined()
  })
  it('clears the queued value when the callback throws an error synchronously', async () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    const p = queue.push('a', 100, () => {
      throw new Error('error')
    })
    vi.advanceTimersToNextTimer()
    expect(queue.queuedValue).toBeUndefined()
    await expect(p).rejects.toThrowError('error')
  })
  it('clears the queued value when the callback rejects', async () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    const p = queue.push('a', 100, () => Promise.reject(new Error('error')))
    vi.advanceTimersToNextTimer()
    expect(queue.queuedValue).toBeUndefined()
    await expect(p).rejects.toThrowError('error')
  })
  it('recovers after the callback throws synchronously', async () => {
    vi.useFakeTimers()
    const queue = new DebouncedPromiseQueue<string, string>()
    const failed = queue.push('a', 100, () => {
      throw new Error('error')
    })
    vi.advanceTimersToNextTimer()
    await expect(failed).rejects.toThrowError('error')

    const next = queue.push('b', 100, passThrough)
    expect(next).not.toBe(failed)
    vi.advanceTimersToNextTimer()
    await expect(next).resolves.toBe('b')
  })
  it('returns a new Promise when an update is pushed while the callback is pending', async () => {
    vi.useFakeTimers()
    const callback = async (input: string) => {
      await setTimeout(100)
      return input
    }
    const queue = new DebouncedPromiseQueue<string, string>()
    const p1 = queue.push('a', 100, callback)
    vi.advanceTimersByTime(150) // 100ms debounce + half the callback settle time
    const p2 = queue.push('b', 100, callback)
    expect(p1).not.toBe(p2)
    vi.advanceTimersToNextTimer()
    await expect(p1).resolves.toBe('a')
    await expect(p2).resolves.toBe('b')
  })
})

describe('debounce: DebounceController', () => {
  it('schedules an update and calls the adapter with it', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const controller = new DebounceController()
    const promise = controller.push(
      {
        key: 'key',
        query: 'value',
        options: {}
      },
      100,
      fakeAdapter
    )
    expect(controller.entries['key']?.[0].query).toEqual('value')
    vi.runAllTimers()
    await expect(promise).resolves.toEqual(new URLSearchParams('?key=value'))
    expect(fakeAdapter.updateUrl).toHaveBeenCalledExactlyOnceWith(
      new URLSearchParams('?key=value'),
      {
        history: 'replace',
        scroll: false,
        shallow: true
      }
    )
  })
  it('isolates debounce queues per key', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const controller = new DebounceController()
    const promise1 = controller.push(
      {
        key: 'a',
        query: 'a',
        options: {}
      },
      100,
      fakeAdapter
    )
    const promise2 = controller.push(
      {
        key: 'b',
        query: 'b',
        options: {}
      },
      200,
      fakeAdapter
    )
    expect(promise1).not.toBe(promise2)
    vi.runAllTimers()
    await expect(promise1).resolves.toEqual(new URLSearchParams('?a=a'))
    await expect(promise2).resolves.toEqual(new URLSearchParams('?b=b'))
    expect(fakeAdapter.updateUrl).toHaveBeenCalledTimes(2)
  })
  it('flushes keys pushed together in a single update', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const controller = new DebounceController()
    const token = {}
    const promise = controller.push(
      { key: 'a', query: 'a', options: {} },
      100,
      fakeAdapter,
      undefined,
      token
    )
    controller.push(
      { key: 'b', query: 'b', options: {} },
      100,
      fakeAdapter,
      undefined,
      token
    )
    expect(controller.getQueuedQuery('a')).toEqual('a')
    expect(controller.getQueuedQuery('b')).toEqual('b')
    vi.runAllTimers()
    await expect(promise).resolves.toEqual(new URLSearchParams('?a=a&b=b'))
    expect(fakeAdapter.updateUrl).toHaveBeenCalledExactlyOnceWith(
      new URLSearchParams('?a=a&b=b'),
      {
        history: 'replace',
        scroll: false,
        shallow: true
      }
    )
  })
  it('lets a later single-key update take over only that key', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const controller = new DebounceController()
    // Avoid the throttle queue adding its own delay to the first flush.
    controller.throttle.lastFlushedAt = performance.now() - 1_000
    const token = {}
    const firstPromise = controller.push(
      { key: 'a', query: 'a1', options: {} },
      100,
      fakeAdapter,
      undefined,
      token
    )
    controller.push(
      { key: 'b', query: 'b1', options: {} },
      100,
      fakeAdapter,
      undefined,
      token
    )
    vi.advanceTimersByTime(50)
    const secondPromise = controller.push(
      { key: 'a', query: 'a2', options: {} },
      100,
      fakeAdapter
    )
    vi.advanceTimersByTime(50)
    await vi.advanceTimersByTimeAsync(1)
    // b kept its original deadline, a is still debouncing.
    expect(fakeAdapter.updateUrl).toHaveBeenCalledExactlyOnceWith(
      new URLSearchParams('?b=b1'),
      {
        history: 'replace',
        scroll: false,
        shallow: true
      }
    )
    expect(controller.getQueuedQuery('a')).toEqual('a2')
    vi.advanceTimersByTime(50)
    await vi.advanceTimersByTimeAsync(1)
    await expect(secondPromise).resolves.toEqual(new URLSearchParams('?a=a2'))
    await expect(firstPromise).resolves.toEqual(new URLSearchParams('?a=a2'))
    expect(fakeAdapter.updateUrl).toHaveBeenCalledTimes(2)
    expect(fakeAdapter.updateUrl).toHaveBeenLastCalledWith(
      new URLSearchParams('?a=a2'),
      {
        history: 'replace',
        scroll: false,
        shallow: true
      }
    )
  })
  it('flushes with the adapter of the most recent push', async () => {
    vi.useFakeTimers()
    const makeAdapter = (): UpdateQueueAdapterContext => ({
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    })
    const stale = makeAdapter()
    const latest = makeAdapter()
    const controller = new DebounceController()
    const update = { key: 'key', query: 'value', options: {} }
    controller.push(update, 100, stale, search => {
      search.set('config', 'stale')
      return search
    })
    const promise = controller.push(update, 100, latest, search => {
      search.set('config', 'latest')
      return search
    })
    vi.runAllTimers()
    await expect(promise).resolves.toEqual(
      new URLSearchParams('?key=value&config=latest')
    )
    expect(stale.updateUrl).not.toHaveBeenCalled()
    expect(latest.updateUrl).toHaveBeenCalledOnce()
  })
  it('keeps a record of pending updates', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const throttleQueue = new ThrottledQueue()
    const controller = new DebounceController(throttleQueue)
    controller.push(
      {
        key: 'key',
        query: 'value',
        options: {}
      },
      100,
      fakeAdapter
    )
    expect(controller.getQueuedQuery('key')).toEqual('value')
    vi.runAllTimers()
    expect(controller.getQueuedQuery('key')).toBeUndefined()
    throttleQueue.reset()
    expect(controller.getQueuedQuery('key')).toBeUndefined()
  })
  it('notifies when a queued query appears and when it settles', async () => {
    vi.useFakeTimers()
    const adapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot: () => new URLSearchParams()
    }
    const controller = new DebounceController()
    const queuedValues: Array<ReturnType<typeof controller.getQueuedQuery>> = []
    const subscriber = vi.fn(() => {
      queuedValues.push(controller.getQueuedQuery('key'))
    })
    controller.queuedQuerySync.on('key', subscriber)
    const promise = controller.push(
      { key: 'key', query: 'value', options: {} },
      100,
      adapter
    )
    expect(subscriber).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(99)
    expect(queuedValues).toStrictEqual(['value'])
    vi.advanceTimersByTime(1)
    await vi.runAllTimersAsync()
    await promise
    expect(subscriber).toHaveBeenCalledTimes(2)
    expect(queuedValues).toStrictEqual(['value', undefined])
  })
  it('keeps a restarted debounce while the previous flush settles', async () => {
    vi.useFakeTimers()
    const { promise: pendingFirstFlush, resolve: completeFirstFlush } =
      Promise.withResolvers<URLSearchParams>()
    const throttleQueue = new ThrottledQueue()
    vi.spyOn(throttleQueue, 'flush').mockReturnValueOnce(pendingFirstFlush)
    const adapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn(),
      getSearchParamsSnapshot: () => new URLSearchParams()
    }
    const controller = new DebounceController(throttleQueue)
    const first = controller.push(
      { key: 'key', query: 'first', options: {} },
      100,
      adapter
    )
    // Start the first flush, but keep it pending while the same key is queued again.
    vi.advanceTimersByTime(100)
    const second = controller.push(
      { key: 'key', query: 'second', options: {} },
      100,
      adapter
    )

    // Settling the old flush must not remove the replacement debounce.
    completeFirstFlush(new URLSearchParams('?key=first'))
    await first
    expect(controller.getQueuedQuery('key')).toBe('second')

    // Aborting the replacement still redirects its result to the next update.
    const replacement = Promise.resolve(new URLSearchParams('?key=replacement'))
    const attach = controller.abort('key')
    expect(attach(replacement)).toBe(replacement)
    await expect(second).resolves.toEqual(
      new URLSearchParams('?key=replacement')
    )
  })
  it('does not retain settled debounces for later aborts', async () => {
    vi.useFakeTimers()
    const adapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot: () => new URLSearchParams()
    }
    const controller = new DebounceController()
    const subscriber = vi.fn()
    controller.queuedQuerySync.on('key', subscriber)
    const promise = controller.push(
      { key: 'key', query: 'value', options: {} },
      100,
      adapter
    )
    vi.runAllTimers()
    await promise
    expect(subscriber).toHaveBeenCalledTimes(2)
    controller.abortAll()
    expect(subscriber).toHaveBeenCalledTimes(2)
  })
  it('falls back to the throttle queue pending values if nothing is debounced', () => {
    const throttleQueue = new ThrottledQueue()
    throttleQueue.push({
      key: 'key',
      query: 'value',
      options: {}
    })
    const controller = new DebounceController(throttleQueue)
    expect(controller.getQueuedQuery('key')).toEqual('value')
  })
  it('aborts an update and chains the Promise onto another one that overrides it', async () => {
    vi.useFakeTimers()
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams()
      }
    }
    const controller = new DebounceController()
    const debouncedPromise = controller.push(
      {
        key: 'key',
        query: 'value',
        options: {}
      },
      100,
      fakeAdapter
    )
    const attach = controller.abort('key')
    expect(attach).toBeInstanceOf(Function)
    vi.runAllTimers()
    const resolvedPromise = Promise.resolve(
      new URLSearchParams('?key=override')
    )
    const attachedPromise = attach(resolvedPromise)
    expect(attachedPromise).toBe(resolvedPromise) // Referential equality
    await expect(debouncedPromise).resolves.toEqual(
      new URLSearchParams('?key=override')
    )
  })
  it('passes a replacement promise through when aborting an unknown key', async () => {
    const controller = new DebounceController()
    const attach = controller.abort('missing')
    const replacement = Promise.resolve(new URLSearchParams('?key=value'))
    expect(attach(replacement)).toBe(replacement)
  })
  it('does not queue an update with a timeout of Infinity', async () => {
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams('?test=init')
      }
    }
    const controller = new DebounceController()
    const promise = controller.push(
      {
        key: 'key',
        query: 'value',
        options: {}
      },
      Infinity,
      fakeAdapter
    )
    expect(controller.getQueuedQuery('key')).toBeUndefined()
    await expect(promise).resolves.toEqual(new URLSearchParams('?test=init'))
  })
  it('aborts all pending queues', async () => {
    const fakeAdapter: UpdateQueueAdapterContext = {
      updateUrl: vi.fn<UpdateUrlFunction>(),
      getSearchParamsSnapshot() {
        return new URLSearchParams('?test=init')
      }
    }
    const throttleQueue = new ThrottledQueue()
    const controller = new DebounceController(throttleQueue)
    const promise = controller.push(
      {
        key: 'key',
        query: 'value',
        options: {}
      },
      100,
      fakeAdapter
    )
    const entry = controller.entries['key']
    expect(entry?.[2]).not.toBeNull()
    controller.abortAll()
    expect(Object.keys(controller.entries)).toHaveLength(0)
    expect(entry![2]).toBeNull()
    await expect(promise).resolves.toEqual(new URLSearchParams())
    await expect(entry![1].promise).resolves.toEqual(new URLSearchParams())
  })
})
