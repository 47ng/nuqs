import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  compareMutationReports,
  formatIgnoredMutants,
  formatSummary,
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
      excludedMutations: [] as string[],
      ignorePatterns: [],
      executedTests: ['src/example.test.ts\0test']
    },
    browser: {
      mutationFiles: ['src/browser.ts'],
      excludedMutations: [] as string[],
      ignorePatterns: [],
      executedTests: ['src/browser.test.ts\0test']
    }
  }
}

const excludedMutations = [
  'ArrayDeclaration',
  'ArrowFunction',
  'BlockStatement',
  'BooleanLiteral',
  'ObjectLiteral',
  'StringLiteral'
]

function excludedConfig(): MutationReport['config'] {
  const config = structuredClone(defaultConfig)
  config.scope.node.excludedMutations = [...excludedMutations]
  config.scope.browser.excludedMutations = [...excludedMutations]
  return config
}

type Mutant = MutationReport['files'][string]['mutants'][number]

function reportWith(
  mutants: Mutant[],
  config: MutationReport['config'] = excludedConfig()
): MutationReport {
  const result = report([], config)
  result.files['src/example.ts']!.mutants = mutants
  return result
}

function ignored(
  id: string,
  mutatorName?: string,
  statusReason = `Ignored because of excluded mutation "${mutatorName}"`
): Mutant {
  return {
    id,
    status: 'Ignored',
    statusReason,
    ...(mutatorName !== undefined && { mutatorName })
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
      excluded: 0,
      ignored: 1,
      killed: 1,
      noCoverage: 1,
      survived: 1,
      timeout: 1,
      total: 5,
      undetected: 2
    })
  })

  it.each(['node', 'browser'])(
    'exempts ignored %s mutants of globally excluded mutators from debt',
    runtime => {
      const summary = summarizeMutationReport(
        reportWith(
          excludedMutations.map((mutator, index) =>
            ignored(`${runtime}:${index}`, mutator)
          )
        )
      )
      expect(summary).toMatchObject({
        debt: 0,
        excluded: excludedMutations.length,
        ignored: 0,
        total: excludedMutations.length
      })
    }
  )

  it('counts disable comments even when they mimic the excluded wording', () => {
    expect(
      summarizeMutationReport(
        reportWith([
          ignored(
            'node:0',
            'ConditionalExpression',
            'Ignored because of excluded mutation "BooleanLiteral"'
          )
        ])
      )
    ).toMatchObject({ debt: 1, excluded: 0, ignored: 1 })
  })

  it('counts static mutants', () => {
    expect(
      summarizeMutationReport(
        reportWith([
          ignored(
            'browser:0',
            'EqualityOperator',
            'Static mutant (and "ignoreStatic" was enabled)'
          )
        ])
      )
    ).toMatchObject({ debt: 1, excluded: 0, ignored: 1 })
  })

  it('counts ignored mutants without a mutator name', () => {
    expect(
      summarizeMutationReport(
        reportWith([
          ignored(
            'node:0',
            undefined,
            'Ignored because of excluded mutation "BooleanLiteral"'
          )
        ])
      )
    ).toMatchObject({ debt: 1, excluded: 0, ignored: 1 })
  })

  it.each([
    ['without a status reason', undefined],
    ['with any status reason', 'Some other reason']
  ])('exempts excluded-mutator mutants %s', (_, statusReason) => {
    expect(
      summarizeMutationReport(
        reportWith([
          {
            id: 'node:0',
            status: 'Ignored',
            mutatorName: 'BooleanLiteral',
            ...(statusReason !== undefined && { statusReason })
          }
        ])
      )
    ).toMatchObject({ debt: 0, excluded: 1, ignored: 0 })
  })

  it.each([
    '0',
    'deno:0',
    'node-0',
    ':0',
    'Node:0',
    'nodeX:0',
    'browsers:0',
    'x-node:0',
    'deno:node:0'
  ])('counts excluded-mutator mutants with unrecognised id %j', id => {
    expect(
      summarizeMutationReport(reportWith([ignored(id, 'BooleanLiteral')]))
    ).toMatchObject({ debt: 1, excluded: 0, ignored: 1 })
  })

  it.each([
    ['node:0', 'BooleanLiteral', { debt: 0, excluded: 1, ignored: 0 }],
    ['node:0', 'StringLiteral', { debt: 1, excluded: 0, ignored: 1 }],
    ['browser:0', 'BooleanLiteral', { debt: 1, excluded: 0, ignored: 1 }],
    ['browser:0', 'StringLiteral', { debt: 0, excluded: 1, ignored: 0 }]
  ])(
    'judges %s %s against its own runtime exclusions',
    (id, mutatorName, expected) => {
      const config = structuredClone(defaultConfig)
      config.scope.node.excludedMutations = ['BooleanLiteral']
      config.scope.browser.excludedMutations = ['StringLiteral']

      expect(
        summarizeMutationReport(reportWith([ignored(id, mutatorName)], config))
      ).toMatchObject(expected)
    }
  )

  it('passes when the candidate only adds ignored mutants of excluded mutators', () => {
    const baseline = reportWith([
      { id: 'node:0', status: 'Survived' },
      ignored('node:1', 'ConditionalExpression', 'Reason')
    ])
    const candidate = reportWith([
      { id: 'node:0', status: 'Survived' },
      ignored('node:1', 'ConditionalExpression', 'Reason'),
      ignored('node:2', 'ArrowFunction'),
      ignored('node:3', 'ArrayDeclaration'),
      ignored('browser:4', 'BlockStatement')
    ])

    const result = compareMutationReports(baseline, candidate)
    expect(result).toMatchObject({
      pass: true,
      delta: 0,
      baseline: { debt: 2, excluded: 0, ignored: 1, total: 2 },
      candidate: { debt: 2, excluded: 3, ignored: 1, total: 5 }
    })
    expect(result.candidateIgnored.map(mutant => mutant.id)).toEqual(['node:1'])
  })

  it('lists counted ignored mutants when a disable comment adds debt', () => {
    const baseline = reportWith([{ id: 'node:0', status: 'Killed' }])
    const candidate = reportWith([
      {
        ...ignored(
          'node:0',
          'ConditionalExpression',
          'Ignored because of excluded mutation "BooleanLiteral"'
        ),
        location: {
          end: { line: 2, column: 12 },
          start: { line: 2, column: 3 }
        },
        replacement: 'true'
      },
      ignored('node:1', 'BooleanLiteral')
    ])
    candidate.files['src/example.ts']!.source = '\n  value > 0\n'

    const result = compareMutationReports(baseline, candidate)
    expect(result).toMatchObject({ pass: false, delta: 1 })
    expect(result.candidateUndetected).toEqual([])
    expect(result.candidateIgnored).toStrictEqual([
      {
        file: 'src/example.ts',
        id: 'node:0',
        location: {
          end: { line: 2, column: 12 },
          start: { line: 2, column: 3 }
        },
        mutatorName: 'ConditionalExpression',
        original: 'value > 0',
        replacement: 'true',
        status: 'Ignored',
        statusReason: 'Ignored because of excluded mutation "BooleanLiteral"'
      }
    ])
    const formatted = formatIgnoredMutants(
      result.candidateIgnored,
      'https://github.com/47ng/nuqs/blob/deadbeef',
      'packages/nuqs'
    )
    expect(formatted).toBe(
      [
        'Candidate ignored mutants counted as debt:',
        '::error file=packages/nuqs/src/example.ts,line=2,col=3,title=Ignored mutant::ConditionalExpression Ignored%0AReason: Ignored because of excluded mutation "BooleanLiteral"%0AOriginal: value > 0%0AMutated: true',
        '- src/example.ts:2:3 [ConditionalExpression] Ignored mutant (counted as debt)',
        '  Source: https://github.com/47ng/nuqs/blob/deadbeef/packages/nuqs/src/example.ts#L2',
        '  Reason: Ignored because of excluded mutation "BooleanLiteral"',
        '  Original: value > 0',
        '  Mutated: true',
        ''
      ].join('\n')
    )
  })

  it('reports counted and exempt ignored totals separately', () => {
    const result = compareMutationReports(
      reportWith([
        { id: 'node:0', status: 'Survived' },
        ignored('node:1', 'BooleanLiteral')
      ]),
      reportWith([
        { id: 'node:0', status: 'NoCoverage' },
        ignored('node:1', 'BooleanLiteral'),
        ignored('node:2', 'ObjectLiteral'),
        ignored('node:3', 'LogicalOperator', 'Disabled on purpose')
      ])
    )

    expect(formatSummary(result, 'increased by 1')).toBe(
      [
        'Mutation debt increased by 1: 1 → 2 survived, uncovered, or counted ignored mutants.',
        'Undetected mutants: 1 → 1.',
        'Ignored mutants counted as debt: 0 → 1.',
        'Ignored mutants of excluded mutators (not counted): 1 → 2.',
        ''
      ].join('\n')
    )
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

  it.each(['node', 'browser'] as const)(
    'rejects excluding another mutator in the %s runtime',
    runtime => {
      // Excluded mutators are exempt from debt, so widening the list must fail.
      const baseline = reportWith([
        { id: `${runtime}:0`, status: 'Survived', mutatorName: 'Regex' }
      ])
      const candidateConfig = excludedConfig()
      candidateConfig.scope[runtime].excludedMutations.push('Regex')
      const candidate = reportWith(
        [ignored(`${runtime}:0`, 'Regex')],
        candidateConfig
      )

      expect(() => compareMutationReports(baseline, candidate)).toThrow(
        'mutation scope changed'
      )
    }
  )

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

  it('fails closed on unknown statuses of excluded mutators', () => {
    const mutant = { ...ignored('node:0', 'BooleanLiteral'), status: 'Pending' }

    expect(() => summarizeMutationReport(reportWith([mutant]))).toThrow(
      'unknown mutant status: Pending'
    )
  })

  it('exits successfully when mutation debt does not increase', () => {
    const result = runGate(report(['Killed']), report(['Killed']))
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Mutation debt stayed identical')
  })

  it('prints ignored totals and lists counted ignored mutants on failure', () => {
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      reportWith([
        { id: 'node:0', status: 'Survived' },
        ignored('browser:1', 'StringLiteral'),
        ignored('browser:2', 'EqualityOperator', 'Static mutant')
      ])
    )

    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Mutation debt increased by 2: 0 → 2')
    expect(result.stderr).toContain('Ignored mutants counted as debt: 0 → 1.')
    expect(result.stderr).toContain(
      'Ignored mutants of excluded mutators (not counted): 0 → 1.'
    )
    expect(result.stderr).toContain(
      'Candidate undetected mutants:\n- src/example.ts [Unknown mutation] Undetected mutant (survived)'
    )
    expect(result.stderr).toContain(
      'Candidate ignored mutants counted as debt:\n- src/example.ts [EqualityOperator] Ignored mutant (counted as debt)\n  Reason: Static mutant'
    )
    expect(result.stderr).not.toContain('StringLiteral')
    // GitHub keeps only the first annotations: the short list comes first.
    expect(
      result.stderr.indexOf('Candidate ignored mutants counted as debt:')
    ).toBeLessThan(result.stderr.indexOf('Candidate undetected mutants:'))
  })

  it('annotates counted ignored mutants before undetected ones', () => {
    const location = {
      start: { line: 1, column: 1 },
      end: { line: 1, column: 2 }
    }
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      reportWith([
        { id: 'node:0', status: 'Survived', location },
        {
          ...ignored('browser:1', 'EqualityOperator', 'Static mutant'),
          location
        }
      ])
    )

    expect(result.status).toBe(1)
    const annotations = result.stderr
      .split('\n')
      .filter(line => line.startsWith('::error'))
    expect(annotations).toHaveLength(2)
    expect(annotations[0]).toContain('title=Ignored mutant')
    expect(annotations[1]).toContain('title=Undetected mutant')
  })

  it('keeps report file names on one log line', () => {
    const candidate = reportWith([
      { id: 'node:0', status: 'Killed' },
      {
        ...ignored('node:1', 'ConditionalExpression', 'Reason'),
        location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }
      }
    ])
    candidate.files['src/a\n::warning::spoofed.ts'] =
      candidate.files['src/example.ts']!
    delete candidate.files['src/example.ts']
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      candidate
    )

    expect(result.status).toBe(1)
    // The annotation keeps the exact path, escaped as a command property.
    expect(result.stderr).toContain(
      '::error file=src/a%0A%3A%3Awarning%3A%3Aspoofed.ts,line=1,col=1,'
    )
    expect(result.stderr).toContain('- src/a ::warning::spoofed.ts:1:1')
    expect(
      result.stderr.split('\n').some(line => line.startsWith('::warning'))
    ).toBe(false)
  })

  it('skips the annotation of a file path spelling a legacy command', () => {
    const candidate = reportWith([
      { id: 'node:0', status: 'Killed' },
      {
        ...ignored('node:1', 'ConditionalExpression', 'Reason'),
        location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }
      }
    ])
    candidate.files['src/a##[tag].ts'] = candidate.files['src/example.ts']!
    delete candidate.files['src/example.ts']
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      candidate
    )

    expect(result.status).toBe(1)
    expect(result.stderr).not.toContain('::error')
    expect(result.stderr).not.toContain('##[')
    expect(result.stderr).toContain('- src/a#\u200b#[tag].ts:1:1')
  })

  it('does not echo workflow commands from report errors', () => {
    const candidate = report(['Killed'])
    candidate.files['src/example.ts']!.mutants[0]!.status =
      'Pending\n::warning::##[error]spoofed'
    const result = runGate(report(['Killed']), candidate)

    expect(result.status).toBe(2)
    expect(result.stderr).toContain('unknown mutant status: Pending')
    expect(result.stderr).not.toContain('##[')
    expect(
      result.stderr.split('\n').some(line => line.startsWith('::warning'))
    ).toBe(false)
  })

  it('does not echo workflow commands from free-text mutant fields', () => {
    const reason = 'Quoting ##[warning]spoofed in a disable comment'
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      reportWith([
        { id: 'node:0', status: 'Killed' },
        {
          ...ignored('node:1', 'ConditionalExpression', reason),
          location: {
            start: { line: 1, column: 1 },
            end: { line: 1, column: 2 }
          },
          replacement: '"##[error]spoofed"'
        }
      ])
    )

    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('::error file=src/example.ts')
    expect(result.stderr).toContain('Reason: Quoting #')
    expect(result.stdout).not.toContain('##[')
    expect(result.stderr).not.toContain('##[')
    const json = JSON.parse(result.stdout)
    expect(json.candidateIgnored[0].statusReason).toBe(reason)
    expect(json.candidateIgnored[0].replacement).toBe('"##[error]spoofed"')
  })

  it('prints ignored totals when mutation debt does not increase', () => {
    const result = runGate(
      reportWith([{ id: 'node:0', status: 'Killed' }]),
      reportWith([
        { id: 'node:0', status: 'Killed' },
        ignored('node:1', 'ArrowFunction')
      ])
    )

    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Mutation debt stayed identical: 0 → 0')
    expect(result.stdout).toContain(
      'Ignored mutants of excluded mutators (not counted): 0 → 1.'
    )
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
