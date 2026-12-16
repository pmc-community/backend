import { build } from 'esbuild'
import { rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const entryPoint = 'src/index.ts'
const outputDirectory = 'dist'

await rm(outputDirectory, {
  recursive: true,
  force: true
})

// TypeScript validation
execFileSync(
  'npx',
  ['tsc', '--noEmit'],
  { stdio: 'inherit' }
)

// Bundle application and dependencies
await build({
  entryPoints: [entryPoint],
  //outfile: `${outputDirectory}/index.js`,
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  packages: 'bundle',
  sourcemap: false,
  metafile: true,
  // Enable separate files for dynamic imports
  splitting: true,
  outdir: 'dist',
  // CommonJS dependencies (google-auth-library) call require(), which ESM output lacks.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
})

console.log('Build completed successfully.')