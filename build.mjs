import { build } from 'esbuild'; import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('dist', { recursive: true });
await build({ entryPoints: ['src/main.ts'], bundle: true, minify: true, format: 'cjs', target: 'es2020', external: ['obsidian'], outfile: 'dist/main.js', logLevel: 'info' });
for (const f of ['manifest.json', 'styles.css']) copyFileSync(f, 'dist/' + f);
