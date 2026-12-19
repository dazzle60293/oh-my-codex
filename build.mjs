import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

const shared = { bundle: true, target: 'es2022', legalComments: 'inline' };
const webview = await build({
  ...shared, entryPoints: ['src/view.tsx'], write: false, minify: true,
  platform: 'browser', outdir: 'dist',
});
const asset = ext => JSON.stringify(webview.outputFiles.find(file => file.path.endsWith(ext)).text);
await mkdir('dist', { recursive: true });
await Promise.all([
  build({
    ...shared, platform: 'node', entryPoints: ['src/extension.ts'],
    external: ['vscode'], outfile: 'dist/extension.js',
    define: { WEBVIEW_JS: asset('.js'), WEBVIEW_CSS: asset('.css') },
  }),
  build({
    ...shared, platform: 'node', outdir: 'dist', outExtension: { '.js': '.cjs' },
    entryPoints: (await readdir('test')).filter(f => f.endsWith('.test.ts')).map(f => 'test/' + f),
  }),
]);

const notices = await Promise.all(['preact', 'marked', 'dompurify'].map(async name => {
  const directory = 'node_modules/' + name + '/';
  const license = (await readdir(directory)).find(file => /^license(\.md|\.txt)?$/i.test(file));
  return name + '\n\n' + await readFile(directory + license, 'utf8');
}));
await writeFile('dist/ThirdPartyNotices.txt', notices.join('\n\n'));
