import { testRepro1677 } from 'e2e-shared/specs/repro-1677.spec.ts'

testRepro1677({
  path: '/app/repro-1677',
  router: 'next-app'
})

testRepro1677({
  path: '/pages/repro-1677',
  router: 'next-pages'
})
