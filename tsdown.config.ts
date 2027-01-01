import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/cli.ts'],
  format: 'esm',
  platform: 'node',
  dts: false,
  // tui is a dev dependency so users do not download its native compiler; the bundled copy needs its license.
  copy: [{ from: 'node_modules/tui/LICENSE', to: 'dist', rename: 'LICENSE.tui' }],
});
