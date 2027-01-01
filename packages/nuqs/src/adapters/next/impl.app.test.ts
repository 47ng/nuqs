import { describe, expect, it, vi } from 'vitest'
import { isNavigationClick } from './impl.app'

vi.mock('next/navigation.js', () => ({
  default: {},
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams()
}))

const origin = 'https://example.com'
const plainClick = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false
}

describe('next/app: navigation click detection (#1652)', () => {
  it('detects a plain same-origin link click', () => {
    expect(
      isNavigationClick(
        plainClick,
        { href: `${origin}/destination`, target: '' },
        origin
      )
    ).toBe(true)
  })
  it('ignores modified, middle, new-tab, download and cross-origin clicks', () => {
    const anchor = { href: `${origin}/destination`, target: '' }
    expect(
      isNavigationClick({ ...plainClick, metaKey: true }, anchor, origin)
    ).toBe(false)
    expect(
      isNavigationClick({ ...plainClick, ctrlKey: true }, anchor, origin)
    ).toBe(false)
    expect(
      isNavigationClick({ ...plainClick, button: 1 }, anchor, origin)
    ).toBe(false)
    expect(
      isNavigationClick(plainClick, { ...anchor, target: '_blank' }, origin)
    ).toBe(false)
    expect(
      isNavigationClick(plainClick, { ...anchor, download: true }, origin)
    ).toBe(false)
    expect(
      isNavigationClick(
        plainClick,
        { href: 'https://other.example/destination', target: '' },
        origin
      )
    ).toBe(false)
    expect(isNavigationClick(plainClick, null, origin)).toBe(false)
  })
})
