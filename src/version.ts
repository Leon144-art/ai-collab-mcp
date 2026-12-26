import { createRequire } from 'node:module';

declare const __PROJECT_VERSION__: string;

// esbuild inlines the value. Only unbundled TypeScript test output needs
// the source manifest, resolved relative to this module regardless of cwd.
export const projectVersion: string = typeof __PROJECT_VERSION__ === 'undefined'
  ? createRequire(import.meta.url)('../package.json').version
  : __PROJECT_VERSION__;
