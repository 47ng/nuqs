import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  compareMutationReports,
  formatUndetectedMutants,
  mergeBaselineReports,
  summarizeMutationReport,
  type MutationReport
} from './mutation-gate'

function report(
  statuses: Array<
    | 'Killed'
    | 'Timeout'
    | 'Survived'
    | 'NoCoverage'
    | 'Ignored'
    | 'RuntimeError'
  >,
  config: MutationReport['config'] = structuredClone(defaultConfig)
): MutationReport {
  return {
    files: {
      'src/example.ts': {
        mutants: statuses.map((status, id) => ({ id: String(id), status })),
        source: ''
      }
    },
    config,
    framework: {
      name: 'StrykerJS',
      version: '9.6.1',
      dependencies: { typescript: '7.0.2' }
    },
    schemaVersion: '2'
  }
}

const defaultConfig = {
  mutate: ['src/**/*.ts'],
  testRunner: 'vitest',
  timeoutMS: 5000,
  vitest: { related: true },
  scope: {
    strategy: 'runtime-ownership-v1',
    command: 'node scripts/mutation.mjs',
    sourceFiles: [
      'src/browser.test.ts',
      'src/browser.ts',
      'src/example.test.ts',
      'src/example.ts'
    ],
    node: {
      mutationFiles: ['src/example.ts'],
      excludedMutations: [],
      ignorePatterns: [],
      executedTests: ['src/example.test.ts\0test']
    },
    browser: {
      mutationFiles: ['src/browser.ts'],
      excludedMutations: [],
      ignorePatterns: [],
      executedTests: ['src/browser.test.ts\0test']
    }
  }
}

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
})

function runGate(
  baseline: unknown,
  candidate: unknown,
  env: Record<string, string> = {},
  baselineRetries: unknown[] = []
) {
  const directory = mkdtempSync(join(tmpdir(), 'nuqs-mutation-gate-'))
  temporaryDirectories.push(directory)
  const baselinePath = join(directory, 'baseline.json')
  const candidatePath = join(directory, 'candidate.json')
  const baselineRetryPaths = baselineRetries.map((retry, index) => {
    const path = join(directory, `baseline-retry-${index}.json`)
    writeFileSync(path, JSON.stringify(retry))
    return path
  })
  writeFileSync(baselinePath, JSON.stringify(baseline))
  writeFileSync(candidatePath, JSON.stringify(candidate))
  return spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./mutation-gate.ts', import.meta.url)),
      baselinePath,
      candidatePath,
      ...baselineRetryPaths
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 10_000
    }
  )
}

describe('mutation gate', () => {
  it('classifies killed and timed-out mutants as detected', () => {
    expect(
      summarizeMutationReport(
        report(['Killed', 'Timeout', 'Survived', 'NoCoverage', 'Ignored'])
      )
    ).toStrictEqual({
      debt: 3,
      detected: 2,
      errors: 0,
      ignored: 1,
      killed: 1,
      noCoverage: 1,
      survived: 1,
      timeout: 1,
      total: 5,
      undetected: 2
    })
  })

  it('fails when a timed-out mutant starts surviving', () => {
    const baseline = report(['Timeout'])
    const candidate = report(['Survived'])
    const identity = {
      mutatorName: 'ConditionalExpression',
      replacement: 'false',
      location: {
        end: { line: 1, column: 4 },
        start: { line: 1, column: 0 }
      }
    }
    baseline.files['src/example.ts']!.source = 'true'
    candidate.files['src/example.ts']!.source = 'true'
    Object.assign(baseline.files['src/example.ts']!.mutants[0]!, identity)
    Object.assign(candidate.files['src/example.ts']!.mutants[0]!, identity)

    expect(compareMutationReports(baseline, candidate)).toMatchObject({
      pass: false,
      delta: 1
    })
  })

  it('passes when mutation debt is stable or decreases', () => {
    expect(
      compareMutationReports(
        report(['Killed', 'Survived', 'NoCoverage']),
        report(['Killed', 'Killed', 'NoCoverage'])
      )
    ).toMatchObject({ pass: true, delta: -1 })

    expect(
      compareMutationReports(
        report(['Killed', 'Survived']),
        report(['Killed', 'NoCoverage'])
      )
    ).toMatchObject({ pass: true, delta: 0 })
  })

  it('fails when mutation debt increases', () => {
    const baseline = report(['Killed', 'Survived'])
    const candidate = report(['Survived', 'NoCoverage'])
    const identity = {
      mutatorName: 'ConditionalExpression',
      replacement: 'false',
      location: {
        end: { line: 12, column: 14 },
        start: { line: 12, column: 5 }
      }
    }
    Object.assign(baseline.files['src/example.ts']!.mutants[0]!, identity)
    Object.assign(candidate.files['src/example.ts']!.mutants[0]!, identity)
    candidate.files['src/example.ts']!.source =
      '\n'.repeat(11) + '    value > 0\n'

    const result = compareMutationReports(baseline, candidate)
    expect(result).toMatchObject({ pass: false, delta: 1 })
    expect(
      result.candidateUndetected.find(mutant => mutant.id === '0')
    ).toStrictEqual({
      file: 'src/example.ts',
      id: '0',
      location: {
        end: { line: 12, column: 14 },
        start: { line: 12, column: 5 }
      },
      mutatorName: 'ConditionalExpression',
      original: 'value > 0',
      replacement: 'false',
      status: 'Survived'
    })
    const formatted = formatUndetectedMutants(
      result.candidateUndetected,
      'https://github.com/47ng/nuqs/blob/deadbeef',
      'packages/nuqs'
    )
    expect(formatted).toContain(
      '::error file=packages/nuqs/src/example.ts,line=12,col=5,title=Undetected mutant::ConditionalExpression Survived%0AOriginal: value > 0%0AMutated: false'
    )
    expect(formatted).toContain(
      'https://github.com/47ng/nuqs/blob/deadbeef/packages/nuqs/src/example.ts#L12'
    )
    expect(formatted).toContain(
      '- src/example.ts:12:5 [ConditionalExpression] Undetected mutant (survived)'
    )
    expect(formatted).toContain('Original: value > 0')
    expect(formatted).toContain('Mutated: false')
  })

  it('fails closed on mutation errors', () => {
    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed', 'RuntimeError'])
      )
    ).toThrow('candidate report contains 1 mutation error')
    expect(() =>
      compareMutationReports(
        report(['Killed', 'RuntimeError']),
        report(['Killed'])
      )
    ).toThrow('baseline report contains 1 mutation error')
  })

  it('fails closed when the candidate report loses all mutants', () => {
    const candidate = report([])

    expect(() => compareMutationReports(report(['Killed']), candidate)).toThrow(
      'candidate report contains no mutants'
    )
  })

  it('rejects mutation scope changes', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.command = 'node scripts/other-mutation.mjs'

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Survived'], candidateConfig)
      )
    ).toThrow('mutation scope changed')
  })

  it.each([
    ['node', 'browser', 'src/example.ts'],
    ['browser', 'node', 'src/browser.ts']
  ] as const)(
    'allows moving a mutation file from %s to %s',
    (from, to, file) => {
      const candidateConfig = structuredClone(defaultConfig)
      candidateConfig.scope[from].mutationFiles = []
      candidateConfig.scope[to].mutationFiles.push(file)

      expect(
        compareMutationReports(
          report(['Killed']),
          report(['Killed'], candidateConfig)
        )
      ).toMatchObject({ pass: true, delta: 0 })
    }
  )

  it('counts debt on a mutation file moved to another runtime', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.node.mutationFiles = []
    candidateConfig.scope.browser.mutationFiles.push('src/example.ts')
    // CI prefixes mutant ids with their runtime, so the ids change too.
    const baseline = report(['Killed'])
    baseline.files['src/example.ts']!.mutants[0]!.id = 'node:0'
    const candidate = report(['Survived'], candidateConfig)
    candidate.files['src/example.ts']!.mutants[0]!.id = 'browser:0'

    expect(compareMutationReports(baseline, candidate)).toMatchObject({
      pass: false,
      delta: 1
    })
  })

  it.each(['node', 'browser'] as const)(
    'rejects dropping an existing %s mutation file from both runtimes',
    runtime => {
      const candidateConfig = structuredClone(defaultConfig)
      candidateConfig.scope[runtime].mutationFiles = []

      expect(() =>
        compareMutationReports(
          report(['Killed']),
          report(['Killed'], candidateConfig)
        )
      ).toThrow(/^mutation scope lost 1 existing source file\(s\)$/)
    }
  )

  it('rejects swapping a dropped mutation file for a new one', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.sourceFiles.push('src/new.ts')
    candidateConfig.scope.node.mutationFiles = []
    candidateConfig.scope.browser.mutationFiles.push('src/new.ts')

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toThrow(/^mutation scope lost 1 existing source file\(s\)$/)
  })

  it('allows mutation files to disappear with a deleted source file', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.sourceFiles =
      candidateConfig.scope.sourceFiles.filter(
        file => file !== 'src/browser.ts'
      )
    candidateConfig.scope.browser.mutationFiles = []

    expect(
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toMatchObject({ pass: true, delta: 0 })
  })

  it('allows tests to be renamed or added within an executed test file', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.node.executedTests = [
      'src/example.test.ts\0renamed test',
      'src/example.test.ts\0additional test'
    ]

    expect(
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toMatchObject({ pass: true, delta: 0 })
  })

  it('allows executed tests to disappear with a deleted test file', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.sourceFiles =
      candidateConfig.scope.sourceFiles.filter(
        file => file !== 'src/example.test.ts'
      )
    candidateConfig.scope.node.executedTests = []

    expect(
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toMatchObject({ pass: true, delta: 0 })
  })

  it('rejects losing an executed test file that still exists', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.node.executedTests = []

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toThrow('node mutation scope lost 1 executed test')
  })

  it('checks executed test loss for the browser runtime', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.browser.executedTests = []

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toThrow('browser mutation scope lost 1 executed test')
  })

  it('rejects moving an executed test file to another runtime', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.browser.executedTests.push(
      ...candidateConfig.scope.node.executedTests
    )
    candidateConfig.scope.node.executedTests = []

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toThrow('node mutation scope lost 1 executed test')
  })

  it('rejects losing one of several tests in an existing file', () => {
    const baselineConfig = structuredClone(defaultConfig)
    baselineConfig.scope.node.executedTests.push(
      'src/example.test.ts\0second test'
    )

    expect(() =>
      compareMutationReports(
        report(['Killed'], baselineConfig),
        report(['Killed'])
      )
    ).toThrow('node mutation scope lost 1 executed test')
  })

  it('rejects moving a test to another file without reducing the total', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.node.executedTests = [
      'src/browser.test.ts\0moved test'
    ]

    expect(() =>
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toThrow('node mutation scope lost 1 executed test')
  })

  it.each(['src/example.test.ts', '\0test'])(
    'rejects malformed executed test identifier %j',
    executedTest => {
      const candidateConfig = structuredClone(defaultConfig)
      candidateConfig.scope.node.executedTests = [executedTest]

      expect(() =>
        compareMutationReports(
          report(['Killed']),
          report(['Killed'], candidateConfig)
        )
      ).toThrow('invalid executed test identifier')
    }
  )

  it('allows an empty test name', () => {
    const candidateConfig = structuredClone(defaultConfig)
    candidateConfig.scope.node.executedTests = ['src/example.test.ts\0']

    expect(
      compareMutationReports(
        report(['Killed']),
        report(['Killed'], candidateConfig)
      )
    ).toMatchObject({ pass: true, delta: 0 })
  })

  it('compares mutation debt across toolchain changes', () => {
    const candidate = report(['Killed'])
    candidate.framework.version = '10.0.0'

    expect(compareMutationReports(report(['Killed']), candidate)).toMatchObject(
      {
        pass: true,
        delta: 0
      }
    )
  })

  it('fails closed on unknown mutant statuses', () => {
    const candidate = report(['Killed'])
    candidate.files['src/example.ts']!.mutants[0]!.status = 'Pending'

    expect(() => summarizeMutationReport(candidate)).toThrow(
      'unknown mutant status: Pending'
    )
  })

  it('exits successfully when mutation debt does not increase', () => {
    const result = runGate(report(['Killed']), report(['Killed']))
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Mutation debt stayed identical')
  })

  it('exits with failure and forwards source-link settings for new debt', () => {
    const baseline = report(['Killed'])
    const candidate = report(['Survived'])
    Object.assign(candidate.files['src/example.ts']!.mutants[0]!, {
      location: {
        start: { line: 1, column: 1 },
        end: { line: 1, column: 5 }
      },
      mutatorName: 'BooleanLiteral',
      replacement: 'false'
    })
    candidate.files['src/example.ts']!.source = 'true'
    const result = runGate(baseline, candidate, {
      MUTATION_SOURCE_URL: 'https://github.com/47ng/nuqs/blob/deadbeef',
      MUTATION_SOURCE_ROOT: 'packages/nuqs'
    })

    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Mutation debt increased by 1')
    expect(result.stderr).toContain(
      'https://github.com/47ng/nuqs/blob/deadbeef/packages/nuqs/src/example.ts#L1'
    )
  })

  it('counts a mutant as undetected when either baseline run left it undetected', () => {
    const merged = mergeBaselineReports(
      report(['Killed', 'Survived', 'Killed', 'NoCoverage']),
      report(['Survived', 'Killed', 'Timeout', 'NoCoverage'])
    )

    expect(
      merged.files['src/example.ts']!.mutants.map(mutant => mutant.status)
    ).toEqual(['Survived', 'Survived', 'Killed', 'NoCoverage'])
  })

  it('rejects a baseline retry of different code', () => {
    const retry = report(['Killed'])
    retry.files['src/example.ts']!.source = 'changed'

    expect(() => mergeBaselineReports(report(['Killed']), retry)).toThrow(
      'baseline retry does not match the baseline'
    )
    expect(() =>
      mergeBaselineReports(report(['Killed']), report(['Killed', 'Killed']))
    ).toThrow('baseline retry does not match the baseline')

    const renamed = report(['Killed', 'Killed'])
    renamed.files['src/example.ts']!.mutants[1]!.id = '2'
    expect(() =>
      mergeBaselineReports(report(['Killed', 'Killed']), renamed)
    ).toThrow('baseline retry does not match the baseline')

    const missingFile = report(['Killed'])
    missingFile.files = { 'src/other.ts': missingFile.files['src/example.ts']! }
    expect(() => mergeBaselineReports(report(['Killed']), missingFile)).toThrow(
      'baseline retry does not match the baseline'
    )

    const fewerTests = report(['Killed'])
    fewerTests.config.scope.node.executedTests = []
    expect(() => mergeBaselineReports(report(['Killed']), fewerTests)).toThrow(
      'baseline retry does not match the baseline'
    )
  })

  it('passes when the baseline retry shows a spurious baseline kill', () => {
    const result = runGate(report(['Killed']), report(['Survived']), {}, [
      report(['Survived'])
    ])
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Mutation debt stayed identical')
  })

  it('merges every baseline retry', () => {
    const result = runGate(
      report(['Killed', 'Killed']),
      report(['Survived', 'Survived']),
      {},
      [report(['Survived', 'Killed']), report(['Killed', 'Survived'])]
    )
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Mutation debt stayed identical')
  })

  it('still fails with a baseline retry when the candidate adds debt', () => {
    const result = runGate(report(['Killed']), report(['Survived']), {}, [
      report(['Killed']),
      report(['Killed'])
    ])
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Mutation debt increased by 1')
  })

  it('exits with an error for malformed reports', () => {
    const result = runGate({}, report(['Killed']))
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('invalid mutation report')
  })
})
