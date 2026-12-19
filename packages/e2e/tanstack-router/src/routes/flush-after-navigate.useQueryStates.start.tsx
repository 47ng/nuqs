import { createFileRoute } from '@tanstack/react-router'
import { FlushAfterNavigateUseQueryStatesStart } from 'e2e-shared/specs/flush-after-navigate'

export const Route = createFileRoute(
  '/flush-after-navigate/useQueryStates/start'
)({
  component: Page
})

function Page() {
  return (
    <FlushAfterNavigateUseQueryStatesStart path="/flush-after-navigate/useQueryStates" />
  )
}
