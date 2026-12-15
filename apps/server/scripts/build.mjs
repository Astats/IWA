// Bundles the server into dist/server.mjs. Workspace packages (@budget/*) export TypeScript sources,
// so they are bundled; every other package stays external and is installed in the image (Step 5.5).
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

/** @type {import('esbuild').Plugin} */
const externalNodeModules = {
  name: 'external-node-modules',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith('@budget/') ? undefined : { path: args.path, external: true },
    );
  },
};

const result = await build({
  // server.mjs: the API; migrate.mjs: the one-shot `migrate` command (owner credentials).
  entryPoints: { server: 'src/server.ts', migrate: 'src/migrate.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  metafile: true,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  legalComments: 'none',
  plugins: [externalNodeModules],
  logLevel: 'info',
});

// Every package the bundle imports must be a dependency of this package, so the image installs it.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const declared = new Set(Object.keys(pkg.dependencies ?? {}));
const missing = new Set();
for (const output of Object.values(result.metafile.outputs)) {
  for (const imp of output.imports) {
    if (!imp.external || imp.path.startsWith('node:')) continue;
    const name = imp.path.startsWith('@')
      ? imp.path.split('/').slice(0, 2).join('/')
      : imp.path.split('/')[0];
    if (!declared.has(name)) missing.add(name);
  }
}
if (missing.size > 0) {
  console.error(`Bundle imports packages missing from dependencies: ${[...missing].join(', ')}`);
  process.exit(1);
}
