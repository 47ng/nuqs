import { createFileRoute } from '@tanstack/react-router'
import { FlushAfterNavigateUseQueryStateStart } from 'e2e-shared/specs/flush-after-navigate'

export const Route = createFileRoute(
  '/flush-after-navigate/useQueryState/start'
)({
  component: Page
})

function Page() {
  return (
    <FlushAfterNavigateUseQueryStateStart path="/flush-after-navigate/useQueryState" />
  )
}
