import { Worker } from 'node:worker_threads'
import { parse, type Program } from 'acorn'

export interface SandboxResult {
  result?: unknown
  error?: string
  logs: string[]
}

export interface SandboxLimits {
  /** Hard wall-clock limit, tool calls included. The worker thread is killed. */
  timeoutMs: number
  /** Longest uninterrupted run of guest code (soft limit enforced by QuickJS). */
  cpuSliceMs: number
  memoryBytes: number
  maxToolCalls: number
  maxConcurrent: number
}

const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 30_000,
  cpuSliceMs: 1_000,
  memoryBytes: 64 * 1024 * 1024,
  maxToolCalls: 50,
  maxConcurrent: 8,
}

type WorkerMessage =
  | { type: 'call'; id: number; name: string; args: string }
  | { type: 'log'; line: string }
  | { type: 'done'; json?: string; error?: string }

const WORKER_URL = new URL('./sandbox-worker.mjs', import.meta.url)
let active = 0

/** Makes the last expression the script's value, so `await codemode.x()` needs no `return`. */
function returnLastValue(source: string): string {
  let ast: Program
  try {
    ast = parse(source, {
      ecmaVersion: 'latest',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
    })
  } catch {
    return source // QuickJS reports the syntax error.
  }
  const last = ast.body.at(-1)
  if (last?.type === 'ExpressionStatement') {
    const { start, end } = last.expression
    return `${source.slice(0, last.start)}return (${source.slice(start, end)})`
  }
  if (ast.body.length === 1 && last?.type === 'FunctionDeclaration') {
    return `${source}\nreturn ${last.id?.name}`
  }
  return source
}

/**
 * Models write many shapes: a body, `async () => {}`, or just `codemode.x`.
 * A function left as the value was meant to run, so it gets called.
 */
function wrap(source: string): string {
  const body = returnLastValue(source.trim().replace(/^```[\w-]*\n?|\n?```$/g, ''))
  return `(async () => {
${body}
})()
  .then((v) => typeof v === 'function' ? v() : v)
  .then((v) => typeof v === 'function' ? v() : v)
  .then((v) => JSON.stringify(v) ?? 'null')`
}

/**
 * Runs untrusted code in QuickJS inside a throwaway worker thread. Never rejects.
 * The thread matters: some QuickJS built-ins cannot be interrupted and would
 * otherwise freeze the gateway's event loop.
 */
export function runInSandbox(
  code: string,
  call: (name: string, args: unknown) => Promise<unknown>,
  overrides: Partial<SandboxLimits> = {},
): Promise<SandboxResult> {
  const limits = { ...DEFAULT_LIMITS, ...overrides }
  if (active >= limits.maxConcurrent) {
    return Promise.resolve({ error: 'Sandbox busy, retry shortly', logs: [] })
  }
  active++

  return new Promise((resolve) => {
    const logs: string[] = []
    let finished = false
    // env: {} keeps the gateway's secrets out of the sandbox thread.
    const worker = new Worker(WORKER_URL, {
      workerData: { script: wrap(code), ...limits },
      env: {},
      execArgv: [],
    })

    const finish = (outcome: Omit<SandboxResult, 'logs'>) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      void worker.terminate().finally(() => active--)
      resolve({ ...outcome, logs })
    }
    const timer = setTimeout(
      () => finish({ error: `Timed out after ${limits.timeoutMs} ms` }),
      limits.timeoutMs,
    )

    worker.on('message', async (message: WorkerMessage) => {
      if (finished) return
      if (message.type === 'log') {
        logs.push(message.line)
      } else if (message.type === 'done') {
        finish(
          message.error !== undefined
            ? { error: message.error }
            : { result: JSON.parse(message.json ?? 'null') },
        )
      } else {
        const { id, name, args } = message
        let reply: { id: number; ok: boolean; payload: string }
        try {
          const value = await call(name, JSON.parse(args))
          reply = { id, ok: true, payload: JSON.stringify(value) ?? 'null' }
        } catch (error) {
          reply = { id, ok: false, payload: error instanceof Error ? error.message : String(error) }
        }
        if (!finished) worker.postMessage(reply)
      }
    })
    worker.on('error', (error) => finish({ error: `Sandbox crashed: ${String(error)}` }))
    worker.on('exit', () => finish({ error: 'Sandbox exited unexpectedly' }))
  })
}