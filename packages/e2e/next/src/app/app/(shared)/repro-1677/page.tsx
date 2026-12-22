import { Repro1677 } from 'e2e-shared/specs/repro-1677'
import { Suspense } from 'react'

export default function Page() {
  return (
    <Suspense>
      <Repro1677 />
    </Suspense>
  )
}
