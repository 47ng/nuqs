import { expect, test as it } from '@playwright/test'
import { defineTest } from '../define-test'
import { setupLogSpy } from '../playwright/log-spy'
import { navigateTo } from '../playwright/navigate'

export const testRepro1677 = defineTest('repro-1677', ({ path }) => {
  it('keeps a key cleared when a hook that does not watch it updates', async ({
    page
  }) => {
    using logSpy = setupLogSpy(page)
    await navigateTo(page, path, '?b=old')
    await expect(page.locator('#b')).toHaveText('old')
    logSpy.logs.length = 0

    await page.getByRole('button', { name: 'clear' }).click()
    await expect(page).toHaveURL(url => url.search === '?c=typed')
    await expect(page.locator('#c')).toHaveText('typed')
    // The bug ends on the correct state after an extra commit of the old value,
    // so wait for those logs before asserting
    await page.waitForTimeout(300)

    const sequence = logSpy.logs.filter(log => log.startsWith('commit:'))
    expect(sequence).toEqual(['commit:<null>'])
  })
})
