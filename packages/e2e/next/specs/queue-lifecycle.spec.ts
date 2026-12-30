import { expect, test } from '@playwright/test'
import { navigateTo } from 'e2e-shared/playwright/navigate.ts'
import { testQueueLifecycle } from 'e2e-shared/specs/queue-lifecycle.spec.ts'

testQueueLifecycle({ path: '/app/queue-lifecycle', router: 'next-app' })
testQueueLifecycle({ path: '/pages/queue-lifecycle', router: 'next-pages' })

test('Back clears a shallow push while the App Router subscriber stays mounted', async ({
  page
}) => {
  await navigateTo(page, '/app/queue-lifecycle')
  const value = page.locator('#client-query-value').first()
  await page.getByRole('button', { name: 'Create history entry' }).click()
  await expect(page).toHaveURL(url => url.search === '?test=current')
  await expect(value).toHaveText('current')
  await page.goBack()
  await expect(page).toHaveURL(url => url.search === '')
  await expect(value).toHaveText('')
})
