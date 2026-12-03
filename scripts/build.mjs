import { build } from 'esbuild'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
await mkdir(resolve(root, 'lib'), { recursive: true })

// 1. Build Host (Node ESM)
await build({
  entryPoints: [resolve(root, 'src/host/index.ts')],
  outfile: resolve(root, 'lib/index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: false,
  external: [
    'node:*',
    'zod',
    '@deepseek-ai/*',
  ],
})

// 2. Build Client (Browser CJS wrapped in window.__ModuleLoader__.load)
const clientTmp = resolve(root, 'lib/client.cjs')
await build({
  entryPoints: [resolve(root, 'src/client/index.ts')],
  outfile: clientTmp,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  jsx: 'automatic',
  loader: {
    '.css': 'text',
  },
  sourcemap: false,
  external: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    '@deepseek-ai/*',
  ],
})

const cjsBody = await readFile(clientTmp, 'utf8')
await rm(clientTmp, { force: true })
const wrapped = `window.__ModuleLoader__.load({
  id: "dsh-workbench-hub",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${cjsBody}
    return module.exports;
  }
});
`
await writeFile(resolve(root, 'lib/client.js'), wrapped, 'utf8')
console.log('Built lib/index.js and lib/client.js successfully.')
