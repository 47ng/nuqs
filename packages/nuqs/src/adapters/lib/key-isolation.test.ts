import { describe, expect, it } from 'vitest'
import { applyChange, filterSearchParams } from './key-isolation'

describe('applyChange', () => {
  it('returns the same instance when watched keys are unchanged', () => {
    const oldValue = new URLSearchParams('keep=5&other=1')
    const newValue = new URLSearchParams('keep=5&other=2')
    const result = applyChange(newValue, ['keep'])(oldValue)
    expect(result).toBe(oldValue)
  })

  it('returns the filtered new value when watched keys changed', () => {
    const oldValue = new URLSearchParams('keep=5')
    const newValue = new URLSearchParams('a=1&b=2&c=3&d=4&keep=6&e=6')
    const result = applyChange(newValue, ['keep'])(oldValue)
    expect(result.toString()).toBe('keep=6')
  })
})

describe('filterSearchParams', () => {
  it('removes unwatched keys without leaking entries past a deleted key', () => {
    const search = new URLSearchParams('a=1&b=2&c=3&d=4&keep=5&e=6')
    const filtered = filterSearchParams(search, ['keep'])
    expect(filtered.toString()).toBe('keep=5')
  })

  it('leaves the original untouched', () => {
    const search = new URLSearchParams('a=1&b=2&c=3&d=4&keep=5&e=6')
    const filtered = filterSearchParams(search, ['keep'])
    expect(filtered.toString()).toBe('keep=5')
    expect(search.toString()).toBe('a=1&b=2&c=3&d=4&keep=5&e=6')
  })

  it('returns the same instance untouched when no keys are watched', () => {
    const search = new URLSearchParams('a=1&b=2')
    const filtered = filterSearchParams(search, [])
    expect(filtered).toBe(search)
    expect(filtered.toString()).toBe('a=1&b=2')
  })

  it('keeps all values of a multi-value watched key and drops unwatched ones', () => {
    const search = new URLSearchParams('tag=a&x=1&tag=b')
    const filtered = filterSearchParams(search, ['tag'])
    expect(filtered.getAll('tag')).toEqual(['a', 'b'])
    expect(filtered.has('x')).toBe(false)
  })

  it('keeps the original order of interleaved multi-value watched keys', () => {
    const search = new URLSearchParams('tag=a&sort=x&ignored=1&tag=b&sort=y')
    const filtered = filterSearchParams(search, ['tag', 'sort'])
    expect(filtered.toString()).toBe('tag=a&sort=x&tag=b&sort=y')
  })
})
