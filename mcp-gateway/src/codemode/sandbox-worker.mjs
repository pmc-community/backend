// Runs one script in its own thread and WASM instance. The parent terminates the
// thread afterwards, so QuickJS handles do not need to be tracked and disposed.

import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'

const { script, cpuSliceMs, memoryBytes, maxToolCalls } = workerData

// Host functions arrive as arguments, so guest code cannot reach them directly.
const PRELUDE = `(callHost, logHost) => {
  globalThis.codemode = new Proxy({}, {
    get: (_, name) => typeof name !== 'string' || name === 'then'
      ? undefined
      : async (args) => JSON.parse(await callHost(name, JSON.stringify(args ?? {}))),
  })
  const show = (v) => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)
  const log = (...args) => logHost(args.map(show).join(' '))
  globalThis.console = { log, info: log, warn: log, error: log, debug: log }
}`

const runtime = (await getQuickJS()).newRuntime()
runtime.setMemoryLimit(memoryBytes)
runtime.setMaxStackSize(512 * 1024)
let sliceEnd = 0
const startSlice = () => (sliceEnd = Date.now() + cpuSliceMs)
runtime.setInterruptHandler(() => Date.now() > sliceEnd)
const context = runtime.newContext()

const done = (outcome) => parentPort.postMessage({ type: 'done', ...outcome })

function fail(handle) {
  const error = context.dump(handle)
  const { name, message } = error ?? {}
  if (message === 'interrupted') return done({ error: 'CPU time limit exceeded' })
  if (!message) return done({ error: `Thrown: ${JSON.stringify(error)}` })
  done({ error: name && name !== 'Error' ? `${name}: ${message}` : message })
}

/** Drives guest promises forward. QuickJS never does this on its own. */
function pump() {
  startSlice()
  const jobs = runtime.executePendingJobs()
  if (jobs.error) fail(jobs.error)
}

const waiting = new Map()
let calls = 0
const callHost = context.newFunction('callHost', (name, args) => {
  if (++calls > maxToolCalls) {
    return { error: context.newError(`Tool call limit (${maxToolCalls}) reached`) }
  }
  const deferred = context.newPromise()
  waiting.set(calls, deferred)
  parentPort.postMessage({
    type: 'call',
    id: calls,
    name: context.getString(name),
    args: context.getString(args),
  })
  return deferred.handle
})

let logChars = 0
const logHost = context.newFunction('logHost', (handle) => {
  if (logChars >= 4000) return
  const line = context.getString(handle).slice(0, 2000)
  logChars += line.length
  parentPort.postMessage({ type: 'log', line })
})

parentPort.on('message', ({ id, ok, payload }) => {
  const deferred = waiting.get(id)
  waiting.delete(id)
  const handle = ok ? context.newString(payload) : context.newError(payload)
  if (ok) deferred.resolve(handle)
  else deferred.reject(handle)
  handle.dispose()
  pump()
})

startSlice()
const prelude = context.unwrapResult(context.evalCode(PRELUDE))
context.unwrapResult(context.callFunction(prelude, context.undefined, callHost, logHost))

startSlice()
const evaluated = context.evalCode(script)
if (evaluated.error) {
  fail(evaluated.error)
} else {
  context.resolvePromise(evaluated.value).then((outcome) => {
    if (outcome.error) fail(outcome.error)
    else done({ json: context.getString(outcome.value) })
  })
  pump()
}