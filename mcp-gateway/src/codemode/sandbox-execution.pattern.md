# Sandboxed execution in the MCP gateway

How `search` + `execute` works, what happens to a script, and what the sandbox does and does not protect.

## 1. The problem

A gateway that lists every upstream tool sends every name, description and JSON Schema to the model before it does anything. Every intermediate result also passes through the model's context.

Code mode changes both:

- The model sees two tools, however many the registry holds.
- The model writes a script. Data moves between tools inside a sandbox, and only the returned value reaches the model.

In a test with 50 made-up tools, `tools/list` went from 20,231 to 837 characters.

## 2. The pattern

```text
 LLM                         GATEWAY                              UPSTREAM
  │                             │                                     │
  │ search("status")            │                                     │
  ├────────────────────────────>│ rank tools, print TS signatures     │
  │<────────────────────────────┤                                     │
  │                             │                                     │
  │ execute(code)               │                                     │
  ├────────────────────────────>│ run code in a sandbox               │
  │                             │   codemode.x() ── registry.call ───>│
  │                             │   <──────────────── result ─────────┤
  │<────────────────────────────┤ only the returned value             │
```

`search` runs no code. It scores tools by keywords in their names, descriptions and parameter names. The rest of this document is about `execute`.

### Design principles

1. **Deny by default.** The script gets no network, files or environment. It only gets what the host hands it.
2. **One narrow door.** The only way out is a function that says "call tool X with these arguments".
3. **Plain data at the boundary.** Only strings (mostly JSON) cross between sandbox and host.
4. **Budget everything.** Time, CPU, memory, calls, concurrency and output size all have limits.
5. **Disposable runtime.** Each script gets a new one, which is thrown away afterwards.
6. **Distrust what comes back.** The script controls its own output, so the host validates it.

## 3. The parts

| File | Runs on | Job |
|---|---|---|
| `codemode/index.ts` | main thread | Defines the two tools, calls the registry, formats results |
| `codemode/catalog.ts` | main thread | Tool names, search, TypeScript signatures |
| `codemode/sandbox.ts` | main thread | Prepares the script, starts the worker, enforces the hard timeout |
| `codemode/sandbox-worker.mjs` | worker thread | Runs the script inside QuickJS |

Two libraries are involved:

- **quickjs-emscripten** is a small JavaScript engine compiled to WebAssembly. It runs the script.
- **acorn** is a parser. It reads the script's structure and runs nothing.

## 4. One `execute` call, step by step

```text
 main thread                                worker thread (QuickJS)
 ───────────                                ───────────────────────
 1. validate input, map names
 2. prepare the script (acorn)
 3. start worker ─────────────────────────> 4. create VM, set limits
                                            5. install codemode + console
                                               run script
                      <── {type:'call'} ─── 6. codemode.x() then await
 registry.call(...)
 reply ───────────────── {id, ok, payload} ─> resolve promise, resume
                      <── {type:'done'} ─── 7. return value
 8. terminate worker, format result
```

### Step 1: validate and map names

`code` must be a string. Registry names are turned into valid JavaScript identifiers:

- Any character outside `A-Z a-z 0-9 _ $` becomes `_`, so `py-api-server__py_status` becomes `py_api_server__py_status`.
- A leading digit gets a `_` prefix.
- Collisions get `_2`, `_3` and so on.

Names are sorted first, so `search` and `execute` agree even though each request builds a new server.

### Step 2: prepare the script

Models write code in many shapes. `sandbox.ts` uses acorn to make them behave the same: if the last statement is an expression, it gets a `return`.

The script is then wrapped:

```js
(async () => {
return (await codemode.py_api_server__py_status())
})()
  .then((v) => typeof v === 'function' ? v() : v)
  .then((v) => typeof v === 'function' ? v() : v)
  .then((v) => JSON.stringify(v) ?? 'null')
```

A function left as the value gets called, which covers arrow functions and bare tool names.

| The model sends | What happens |
|---|---|
| `return await codemode.x()` | Runs as written |
| `await codemode.x()` | `return` is added |
| `codemode.x` | The function is returned, then called with `{}` |
| `async () => { return 1 }` | The arrow is returned, then called |
| `async function main() {...}` | `return main` is added, then it is called |
| Code inside Markdown fences | Fences are removed |
| `const x = 1` | Nothing called or returned, so the model gets an error |

If acorn cannot parse the script, it is passed through unchanged and QuickJS reports the syntax error.

### Step 3: start a worker

```ts
new Worker(WORKER_URL, {
  workerData: { script: wrap(code), ...limits },
  env: {},       // no gateway secrets in this thread
  execArgv: [],  // no inherited Node flags
})
```

A wall-clock timer starts at the same moment. If it fires, the thread is terminated, whatever it is doing.

### Step 4: build the VM

Inside the worker, a QuickJS runtime and context are created with:

- a memory limit (64 MB),
- a maximum stack size (512 KB),
- an interrupt handler that stops code running for more than 1 s without pausing.

### Step 5: install the bridge

QuickJS starts with only the language built-ins. A small prelude adds two globals.

`codemode` is a `Proxy`: any property name becomes an async function, so no per-tool code is generated.

```js
globalThis.codemode = new Proxy({}, {
  get: (_, name) => typeof name !== 'string' || name === 'then'
    ? undefined
    : async (args) => JSON.parse(await callHost(name, JSON.stringify(args ?? {}))),
})
```

`console` forwards lines to the host. The two host functions, `callHost` and `logHost`, are passed to the prelude as arguments and are never globals, so the script cannot call them directly.

### Step 6: call a tool

This is the core of the pattern. The script looks like it calls your API, but it only asks the host to.

1. `callHost` creates a pending QuickJS promise and stores it under an id.
2. It posts `{ type: 'call', id, name, args }` to the main thread.
3. The script's `await` pauses it.
4. The main thread looks up the real tool name and runs `registry.call`.
5. It posts back `{ id, ok, payload }`.
6. The worker resolves or rejects the promise.
7. The worker calls `executePendingJobs()`, which resumes the script. QuickJS does not do this by itself.

Because step 2 does not block, `Promise.all` runs tool calls in parallel.

The MCP result is simplified before the script sees it:

| Upstream result | The script receives |
|---|---|
| `isError: true` | A thrown `Error` |
| Has `structuredContent` | That object |
| Text starting with `{` or `[` that parses | The parsed JSON |
| Other text | A string |
| Images, resources or mixed content | The content array |

### Step 7: finish and format

The value is turned into JSON and posted as `{ type: 'done' }`. The main thread then terminates the worker and builds the reply:

- A string is returned as it is. Other values are returned as compact JSON.
- `console` output is appended after `--- logs ---`.
- Output is cut at 24,000 characters.
- On error, the reply lists the calls already sent, so a retry does not blindly repeat them.

## 5. Why two layers of isolation

| Layer | Protects | Against |
|---|---|---|
| QuickJS in WebAssembly | Your data and host | Script access to Node, files, network, environment |
| Worker thread | Availability | Scripts that never yield or that crash the engine |

The second layer is necessary. QuickJS checks for interrupts between its own instructions, but not inside some native built-ins. This line ignored the CPU limit and ran until killed:

```js
return Array.prototype.indexOf.call({ length: 2 ** 40 }, 1)
```

In the main thread, it would have frozen the whole gateway.

## 6. Limits

| Limit | Default | Where to change it |
|---|---|---|
| Wall-clock time, tool calls included | 30 s | `sandbox.ts`, `timeoutMs` |
| Uninterrupted CPU time (soft) | 1 s | `sandbox.ts`, `cpuSliceMs` |
| Script memory | 64 MB | `sandbox.ts`, `memoryBytes` |
| Tool calls per script | 50 | `sandbox.ts`, `maxToolCalls` |
| Scripts running at once, per process | 8 | `sandbox.ts`, `maxConcurrent` |
| Stack size | 512 KB | `sandbox-worker.mjs` |
| Log output | about 4,000 characters | `sandbox-worker.mjs` |
| Reply size | 24,000 characters | `index.ts`, `MAX_OUTPUT_CHARS` |

Extra scripts beyond the concurrency limit are rejected, not queued.

You can also override the first five per call, as the third argument of `runInSandbox` in `index.ts`:

```ts
{ timeoutMs: 60_000, maxToolCalls: 100 }
```

## 7. Security model

**The script can** run JavaScript, call any tool in the registry, and write log lines.

**The script cannot** use `fetch`, `process`, `require`, `import` of Node modules or timers. It keeps no state between runs and cannot raise its own limits.

### What the sandbox does not protect

- **Your tools.** The sandbox limits what code can do to the gateway, not what a tool does. If a tool deletes data, a script can call it.
- **Per-tool approval.** MCP clients see only `execute`, so their per-tool prompts no longer apply. Enforce permissions in `registry.call`.
- **Prompt injection.** Text returned by a tool can influence the next script the model writes.
- **Calls in flight.** Killing a script does not cancel requests already sent upstream.
- **Process separation.** The worker is a thread in the same process. For hostile multi-tenant use, consider a separate process or container.

### Untrusted output

A script can overwrite built-ins such as `JSON.stringify`, so anything it sends back may be malformed. An earlier version parsed the final result without a `try`, and this line could crash the gateway:

```js
JSON.stringify = () => 'oops'; return 1
```

It now returns `Script result is not valid JSON`. Keep this rule when you extend the code: **validate every message from the worker**.

## 8. Errors and what they mean

| Message contains | Meaning |
|---|---|
| `Sandbox busy` | The concurrency limit is reached |
| `Timed out after` | Wall-clock limit: slow upstream, endless wait or stuck script |
| `CPU time limit exceeded` | A loop ran too long without awaiting a tool |
| `out of memory`, `stack overflow` | Memory or stack limit |
| `Tool call limit` | More than 50 calls in one script |
| `Unknown tool codemode.x` | Wrong name. Use `search` |
| `expects an object argument` | Pass `{ key: value }`, not a bare value |
| `No tool was called` | The script did nothing observable |
| `not valid JSON` | The script altered `JSON` or the arguments were malformed |
| `is not defined` | The script used something the sandbox lacks, such as `fetch` |
| `reading 'trim'` | `sandbox.ts` and `sandbox-worker.mjs` are from different versions |
| `Sandbox crashed` | The worker died. The rest of the message says why |

## 9. Worked example

Assume a tool `py_test_route_1_param` that takes a string called `param`. Check the real name with `search` first.

```js
const status = await codemode.py_api_server__py_status()
console.log('status', status)

const results = await Promise.all(
  ['a', 'b', 'c'].map((param) =>
    codemode.py_api_server__py_test_route_1_param({ param })
      .then((data) => ({ param, ok: true, data }))
      .catch((error) => ({ param, ok: false, error: error.message })),
  ),
)

return { calls: results.length, failed: results.filter((r) => !r.ok) }
```

This makes four upstream requests in one `execute` call. The model receives the status log, a count and the failures only.

## 10. Auditing

An audit at the MCP request level sees only `execute`. To record the real calls, add your logging in `codemode/index.ts` next to `sent.push(alias)`, or inside `registry.call`.