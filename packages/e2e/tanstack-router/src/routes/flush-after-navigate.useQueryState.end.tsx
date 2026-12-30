import { createFileRoute } from '@tanstack/react-router'
import { FlushAfterNavigateEnd } from 'e2e-shared/specs/flush-after-navigate'

export const Route = createFileRoute('/flush-after-navigate/useQueryState/end')(
  {
    component: FlushAfterNavigateEnd
  }
)
