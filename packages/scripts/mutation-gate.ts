#!/usr/bin/env -S node --no-warnings

import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

const DETECTED_STATUSES = new Set(['Killed', 'Timeout'])
const UNDETECTED_STATUSES = new Set(['Survived', 'NoCoverage'])
const ERROR_STATUSES = new Set(['CompileError', 'RuntimeError'])
const RUNTIMES = ['node', 'browser'] as const

export type MutantStatus =
  | 'Killed'
  | 'Timeout'
  | 'Survived'
  | 'NoCoverage'
  | 'CompileError'
  | 'RuntimeError'
  | string

type RuntimeMutationScope = {
  mutationFiles: string[]
  excludedMutations: string[]
  ignorePatterns: string[]
  executedTests: string[]
}

type MutationScope = {
  strategy: string
  command: string
  sourceFiles: string[]
  node: RuntimeMutationScope
  browser: RuntimeMutationScope
}

export type MutationReport = {
  files: Record<
    string,
    {
      source: string
      mutants: Array<{
        id: string
        location?: {
          end: { line: number; column: number }
          start: { line: number; column: number }
        }
        mutatorName?: string
        replacement?: string
        status: MutantStatus
        statusReason?: string
      }>
    }
  >
  config: Record<string, unknown> & { scope: MutationScope }
  framework: {
    name: string
    version: string
    dependencies?: Record<string, string>
  }
  schemaVersion: string
}

const runtimeMutationScopeSchema = z.object({
  mutationFiles: z.array(z.string()),
  excludedMutations: z.array(z.string()),
  ignorePatterns: z.array(z.string()),
  executedTests: z.array(z.string())
})

const mutationScopeSchema = z.object({
  strategy: z.string(),
  command: z.string(),
  sourceFiles: z.array(z.string()),
  node: runtimeMutationScopeSchema,
  browser: runtimeMutationScopeSchema
})

const mutationReportSchema: z.ZodType<MutationReport> = z.object({
  files: z.record(
    z.string(),
    z.object({
      source: z.string(),
      mutants: z.array(
        z.object({
          id: z.string(),
          location: z
            .object({
              end: z.object({ line: z.number(), column: z.number() }),
              start: z.object({ line: z.number(), column: z.number() })
            })
            .optional(),
          mutatorName: z.string().optional(),
          replacement: z.string().optional(),
          status: z.string(),
          // Display only: disable comments can put any text here.
          statusReason: z.string().optional()
        })
      )
    })
  ),
  config: z
    .record(z.string(), z.unknown())
    .and(z.object({ scope: mutationScopeSchema })),
  framework: z.object({
    name: z.string(),
    version: z.string(),
    dependencies: z.record(z.string(), z.string()).optional()
  }),
  schemaVersion: z.string()
})

type MutationSummary = {
  debt: number
  detected: number
  errors: number
  /** Ignored mutants of globally excluded mutators, exempt from debt. */
  excluded: number
  /** Ignored mutants counted as debt (disable comments, static mutants…). */
  ignored: number
  killed: number
  noCoverage: number
  survived: number
  timeout: number
  total: number
  undetected: number
}

export type DebtMutant = {
  file: string
  id: string
  location?: {
    end: { line: number; column: number }
    start: { line: number; column: number }
  }
  mutatorName?: string
  original?: string
  replacement?: string
  status: MutantStatus
  statusReason?: string
}

type ReportMutant = MutationReport['files'][string]['mutants'][number]

/**
 * Stryker never runs mutants of globally excluded mutators, so no test can
 * kill them. The exclusion list is pinned by the compared scope settings.
 * The decision deliberately ignores `statusReason`: a disable comment's
 * reason is free text and could mimic Stryker's excluded-mutation wording.
 */
function isExcludedMutant(mutant: ReportMutant, scope: MutationScope): boolean {
  if (mutant.status !== 'Ignored' || mutant.mutatorName === undefined) {
    return false
  }
  const runtime = RUNTIMES.find(runtime => mutant.id.startsWith(`${runtime}:`))
  return (
    runtime !== undefined &&
    scope[runtime].excludedMutations.includes(mutant.mutatorName)
  )
}

function countsAsDebt(mutant: ReportMutant, scope: MutationScope): boolean {
  return (
    UNDETECTED_STATUSES.has(mutant.status) ||
    (mutant.status === 'Ignored' && !isExcludedMutant(mutant, scope))
  )
}

export function summarizeMutationReport(
  report: MutationReport
): MutationSummary {
  const summary: MutationSummary = {
    debt: 0,
    detected: 0,
    errors: 0,
    excluded: 0,
    ignored: 0,
    killed: 0,
    noCoverage: 0,
    survived: 0,
    timeout: 0,
    total: 0,
    undetected: 0
  }

  if (!report.files || typeof report.files !== 'object') {
    throw new Error('invalid mutation report: missing files')
  }

  for (const file of Object.values(report.files)) {
    if (!Array.isArray(file.mutants)) {
      throw new Error('invalid mutation report: missing mutants')
    }
    for (const mutant of file.mutants) {
      summary.total++
      if (DETECTED_STATUSES.has(mutant.status)) {
        summary.detected++
      } else if (UNDETECTED_STATUSES.has(mutant.status)) {
        summary.undetected++
      } else if (ERROR_STATUSES.has(mutant.status)) {
        summary.errors++
      } else if (isExcludedMutant(mutant, report.config.scope)) {
        summary.excluded++
      } else if (mutant.status === 'Ignored') {
        summary.ignored++
      } else {
        throw new Error(`unknown mutant status: ${mutant.status}`)
      }

      switch (mutant.status) {
        case 'Killed':
          summary.killed++
          break
        case 'Timeout':
          summary.timeout++
          break
        case 'Survived':
          summary.survived++
          break
        case 'NoCoverage':
          summary.noCoverage++
          break
      }
    }
  }

  summary.debt = summary.undetected + summary.ignored

  return summary
}

export function mergeBaselineReports(
  baseline: MutationReport,
  retry: MutationReport
): MutationReport {
  const baselineFiles = Object.keys(baseline.files)
  const sameCode =
    JSON.stringify(baseline.config.scope) ===
      JSON.stringify(retry.config.scope) &&
    baselineFiles.length === Object.keys(retry.files).length &&
    baselineFiles.every(file => {
      const { source, mutants } = baseline.files[file]!
      const retried = retry.files[file]
      return (
        retried?.source === source &&
        retried.mutants.length === mutants.length &&
        mutants.every(({ id }) => retried.mutants.some(m => m.id === id))
      )
    })
  if (!sameCode) {
    throw new Error('baseline retry does not match the baseline')
  }
  return {
    ...baseline,
    files: Object.fromEntries(
      Object.entries(baseline.files).map(([file, entry]) => [
        file,
        {
          ...entry,
          mutants: entry.mutants.map(mutant => {
            const retried = retry.files[file]!.mutants.find(
              ({ id }) => id === mutant.id
            )!
            return UNDETECTED_STATUSES.has(retried.status) &&
              !UNDETECTED_STATUSES.has(mutant.status)
              ? retried
              : mutant
          })
        }
      ])
    )
  }
}

function sourceAtLocation(
  source: string,
  location?: DebtMutant['location']
): string | undefined {
  if (!location) {
    return undefined
  }
  const lines = source.split('\n')
  const { start, end } = location
  if (start.line === end.line) {
    return lines[start.line - 1]?.slice(start.column - 1, end.column - 1)
  }
  return [
    lines[start.line - 1]?.slice(start.column - 1),
    ...lines.slice(start.line, end.line - 1),
    lines[end.line - 1]?.slice(0, end.column - 1)
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n')
}

function scopeSettings(scope: MutationScope): unknown {
  const withoutExecutedTests = (runtime: RuntimeMutationScope) => {
    const { executedTests: _, mutationFiles: __, ...settings } = runtime
    return settings
  }
  return {
    strategy: scope.strategy,
    command: scope.command,
    node: withoutExecutedTests(scope.node),
    browser: withoutExecutedTests(scope.browser)
  }
}

function mutationFiles(scope: MutationScope): string[] {
  return [...scope.node.mutationFiles, ...scope.browser.mutationFiles]
}

function executedTestFiles(tests: string[]): string[] {
  return tests.map(test => {
    const separator = test.indexOf('\0')
    if (separator <= 0) {
      throw new Error(
        `invalid executed test identifier: ${JSON.stringify(test)}`
      )
    }
    return test.slice(0, separator)
  })
}

function difference(baseline: string[], candidate: string[]): string[] {
  const remaining = new Map<string, number>()
  for (const value of candidate) {
    remaining.set(value, (remaining.get(value) ?? 0) + 1)
  }
  return baseline.filter(value => {
    const count = remaining.get(value) ?? 0
    if (count === 0) {
      return true
    }
    remaining.set(value, count - 1)
    return false
  })
}

type ComparisonResult = {
  baseline: MutationSummary
  candidate: MutationSummary
  delta: number
  candidateUndetected: DebtMutant[]
  candidateIgnored: DebtMutant[]
  pass: boolean
}

export function compareMutationReports(
  baselineReport: MutationReport,
  candidateReport: MutationReport
): ComparisonResult {
  const baseline = summarizeMutationReport(baselineReport)
  const candidate = summarizeMutationReport(candidateReport)
  if (baselineReport.schemaVersion !== candidateReport.schemaVersion) {
    throw new Error('mutation report schema changed')
  }
  if (
    JSON.stringify(scopeSettings(baselineReport.config.scope)) !==
    JSON.stringify(scopeSettings(candidateReport.config.scope))
  ) {
    throw new Error('mutation scope changed')
  }
  // Source files may move between runtimes, but must stay mutated in one.
  const candidateMutationFiles = new Set(
    mutationFiles(candidateReport.config.scope)
  )
  const missingMutationFiles = new Set(
    mutationFiles(baselineReport.config.scope).filter(
      file =>
        !candidateMutationFiles.has(file) &&
        candidateReport.config.scope.sourceFiles.includes(file)
    )
  )
  if (missingMutationFiles.size > 0) {
    throw new Error(
      `mutation scope lost ${missingMutationFiles.size} existing source file(s)`
    )
  }
  for (const runtime of RUNTIMES) {
    const missingTests = difference(
      executedTestFiles(baselineReport.config.scope[runtime].executedTests),
      executedTestFiles(candidateReport.config.scope[runtime].executedTests)
    ).filter(file => candidateReport.config.scope.sourceFiles.includes(file))
    if (missingTests.length > 0) {
      throw new Error(
        `${runtime} mutation scope lost ${missingTests.length} executed test(s)`
      )
    }
  }
  if (baseline.total === 0) {
    throw new Error('baseline report contains no mutants')
  }
  if (candidate.total === 0) {
    throw new Error('candidate report contains no mutants')
  }
  if (baseline.errors > 0) {
    throw new Error(
      `baseline report contains ${baseline.errors} mutation error(s)`
    )
  }
  if (candidate.errors > 0) {
    throw new Error(
      `candidate report contains ${candidate.errors} mutation error(s)`
    )
  }

  const delta = candidate.debt - baseline.debt
  const candidateDebt = Object.entries(candidateReport.files)
    .flatMap(([file, { mutants, source }]) =>
      mutants
        .filter(mutant => countsAsDebt(mutant, candidateReport.config.scope))
        .map((mutant): DebtMutant => ({
          file,
          id: mutant.id,
          location: mutant.location,
          mutatorName: mutant.mutatorName,
          original: sourceAtLocation(source, mutant.location),
          replacement: mutant.replacement,
          status: mutant.status,
          ...(mutant.statusReason !== undefined && {
            statusReason: mutant.statusReason
          })
        }))
    )
    .sort(
      (left, right) =>
        left.file.localeCompare(right.file) ||
        (left.location?.start.line ?? 0) - (right.location?.start.line ?? 0) ||
        (left.location?.start.column ?? 0) -
          (right.location?.start.column ?? 0) ||
        left.id.localeCompare(right.id)
    )
  return {
    baseline,
    candidate,
    candidateUndetected: candidateDebt.filter(mutant =>
      UNDETECTED_STATUSES.has(mutant.status)
    ),
    candidateIgnored: candidateDebt.filter(
      mutant => mutant.status === 'Ignored'
    ),
    delta,
    pass: delta <= 0
  }
}

export function formatUndetectedMutants(
  mutants: DebtMutant[],
  sourceBaseUrl?: string,
  sourceRoot?: string
): string {
  return formatDebtMutants(
    'Candidate undetected mutants',
    'Undetected mutant',
    mutants,
    sourceBaseUrl,
    sourceRoot
  )
}

export function formatIgnoredMutants(
  mutants: DebtMutant[],
  sourceBaseUrl?: string,
  sourceRoot?: string
): string {
  return formatDebtMutants(
    'Candidate ignored mutants counted as debt',
    'Ignored mutant',
    mutants,
    sourceBaseUrl,
    sourceRoot
  )
}

function formatDebtMutants(
  heading: string,
  title: string,
  mutants: DebtMutant[],
  sourceBaseUrl?: string,
  sourceRoot?: string
): string {
  const lines = mutants.flatMap(mutant => {
    const line = mutant.location?.start.line
    const column = mutant.location?.start.column
    const file = logText(mutant.file)
    const location = line ? `${file}:${line}:${column}` : file
    const mutator = logText(mutant.mutatorName) || 'Unknown mutation'
    const original = logText(mutant.original) || '(source unavailable)'
    const replacement = logText(mutant.replacement) || '(empty)'
    const explanation = `${title} (${
      mutant.status === 'Ignored'
        ? 'counted as debt'
        : mutant.status.toLowerCase()
    })`
    const reason = logText(mutant.statusReason)
    const repositoryPath = [sourceRoot, mutant.file].filter(Boolean).join('/')
    const source =
      sourceBaseUrl && line
        ? `${sourceBaseUrl}/${repositoryPath
            .split('/')
            .map(encodeURIComponent)
            .join('/')}#L${line}`
        : undefined
    // The file property can't be altered without breaking the annotation, so
    // a path spelling a legacy command only gets the plain listing below.
    const annotation =
      line && !repositoryPath.includes('##[')
        ? `::error file=${escapeCommandProperty(repositoryPath)},line=${line},col=${column},title=${title}::${escapeCommandData(`${mutator} ${mutant.status}${reason ? `\nReason: ${reason}` : ''}\nOriginal: ${original}\nMutated: ${replacement}`)}`
        : undefined
    return [
      annotation,
      `- ${location} [${mutator}] ${explanation}${source ? `\n  Source: ${source}` : ''}${reason ? `\n  Reason: ${reason}` : ''}\n  Original: ${original}\n  Mutated: ${replacement}`
    ].filter((value): value is string => value !== undefined)
  })
  return `${heading}:\n${lines.join('\n')}\n`
}

function oneLine(value?: string): string {
  return value?.replaceAll(/\s+/g, ' ').trim() ?? ''
}

// Report text (file names, disable comment reasons, mutated source) must not
// start a new log line, nor spell the legacy `##[command]` syntax that the
// Actions runner reads anywhere in a line.
function logText(value?: string): string {
  return oneLine(value).replaceAll('##[', '#\u200b#[')
}

function escapeCommandData(value: string): string {
  return value
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
}

function escapeCommandProperty(value: string): string {
  return escapeCommandData(value).replaceAll(':', '%3A').replaceAll(',', '%2C')
}

export function formatSummary(
  { baseline, candidate }: Pick<ComparisonResult, 'baseline' | 'candidate'>,
  outcome: string
): string {
  return (
    `Mutation debt ${outcome}: ${baseline.debt} → ${candidate.debt} ` +
    `survived, uncovered, or counted ignored mutants.\n` +
    `Undetected mutants: ${baseline.undetected} → ${candidate.undetected}.\n` +
    `Ignored mutants counted as debt: ${baseline.ignored} → ${candidate.ignored}.\n` +
    `Ignored mutants of excluded mutators (not counted): ${baseline.excluded} → ${candidate.excluded}.\n`
  )
}

async function readReport(path: string): Promise<MutationReport> {
  try {
    return mutationReportSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    throw new Error(`invalid mutation report ${path}`, { cause: error })
  }
}

async function main(): Promise<void> {
  const [baselinePath, candidatePath, ...baselineRetryPaths] =
    process.argv.slice(2)
  if (!baselinePath || !candidatePath) {
    throw new Error(
      'usage: mutation-gate.ts <baseline-report.json> <candidate-report.json> [baseline-retry-report.json...]'
    )
  }

  let baseline = await readReport(baselinePath)
  for (const retryPath of baselineRetryPaths) {
    baseline = mergeBaselineReports(baseline, await readReport(retryPath))
  }
  const result = compareMutationReports(
    baseline,
    await readReport(candidatePath)
  )
  // `#` is `#`: the JSON parses the same, but can't be read as `##[`.
  process.stdout.write(
    JSON.stringify(result, null, 2).replaceAll('##[', '#\\u0023[') + '\n'
  )

  const output = result.pass ? process.stdout : process.stderr
  const outcome =
    result.delta > 0
      ? `increased by ${result.delta}`
      : result.delta === 0
        ? 'stayed identical'
        : `decreased by ${Math.abs(result.delta)}`
  output.write(formatSummary(result, outcome))
  if (!result.pass) {
    const sourceBaseUrl = process.env.MUTATION_SOURCE_URL
    const sourceRoot = process.env.MUTATION_SOURCE_ROOT
    // GitHub keeps the first 10 error annotations per step: list the few
    // counted ignored mutants before the long tail of undetected ones.
    if (result.candidateIgnored.length > 0) {
      output.write(
        formatIgnoredMutants(result.candidateIgnored, sourceBaseUrl, sourceRoot)
      )
    }
    if (result.candidateUndetected.length > 0) {
      output.write(
        formatUndetectedMutants(
          result.candidateUndetected,
          sourceBaseUrl,
          sourceRoot
        )
      )
    }
    process.exitCode = 1
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(error => {
    process.stderr.write(`${logText((error as Error).message)}\n`)
    process.exitCode = 2
  })
}
