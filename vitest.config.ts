import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: '@rvr/core',
          root: resolve(import.meta.dirname, 'packages/core'),
          environment: 'node',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: '@rvr/contracts',
          root: resolve(import.meta.dirname, 'packages/contracts'),
          environment: 'node',
          include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: { '@': resolve(import.meta.dirname, 'apps/web/src') } },
        test: {
          name: '@rvr/web',
          root: resolve(import.meta.dirname, 'apps/web'),
          environment: 'jsdom',
          server: { deps: { inline: ['@excalidraw/excalidraw'] } },
          include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
