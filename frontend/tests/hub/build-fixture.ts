import { resolve, sep } from 'node:path';
import { build } from 'vite';

export default async function buildFixture() {
  const root = resolve(process.cwd()), parent = resolve(root, 'node_modules/.cache'), outDir = resolve(parent, 'hub-browser');
  if (!outDir.startsWith(parent + sep)) throw new Error('Browser fixture output must stay inside the project cache');
  await build({
    root,
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), 'import.meta.env.VITE_API_URL': JSON.stringify('https://hub-api.test'), 'import.meta.env.VITE_SOCKET_URL': JSON.stringify('https://hub-api.test'), 'import.meta.env.VITE_MAPBOX_TOKEN': JSON.stringify('') },
    build: { outDir, emptyOutDir: true, cssCodeSplit: false, lib: { entry: resolve(root, 'src/main.tsx'), name: 'HubUiTest', formats: ['iife'], fileName: () => 'app.js', cssFileName: 'style' } },
  });
}
