import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

/**
 * Makes the bundled font packages fit this app: "Inter Variable" goes back to
 * the "Inter" that maps store, the .woff copies for long-gone browsers are left
 * out, and the fonts' licences ship with them, as the OFL asks.
 */
function plainFontNames(): Plugin {
  return {
    name: 'plain-font-names',
    enforce: 'pre',
    transform(code, id) {
      if (!/node_modules\/@fontsource.*\.css$/.test(id)) return;
      return code.replace(/ Variable'/g, "'").replace(/, url\([^)]+\.woff\) format\('woff'\)/g, '');
    },
    generateBundle() {
      const source = ['@fontsource', '@fontsource-variable']
        .flatMap((scope) => readdirSync(`node_modules/${scope}`).map((p) => `${scope}/${p}`))
        .map((p) => `${p}\n\n${readFileSync(`node_modules/${p}/LICENSE`, 'utf8')}`)
        .join('\n\n');
      this.emitFile({ type: 'asset', fileName: 'font-licenses.txt', source });
    }
  };
}

// Frontend (web UI) build. The Tauri shell loads this; it also runs standalone in
// a plain browser for development/testing without Rust.
export default defineConfig({
  plugins: [plainFontNames(), svelte()],
  // Serve the bundled example .vmm files at the web root (e.g. /rich.vmm) so the
  // "examples" buttons can fetch them in dev and in the built app.
  publicDir: 'examples',
  // Use a fixed dev port so the Tauri config can point at it.
  server: { port: 5183, strictPort: true },
  build: {
    outDir: 'dist-app',
    emptyOutDir: true,
    target: 'es2022'
  }
});
