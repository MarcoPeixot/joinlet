// About 5% above what was measured. Raise these only for a measured reason: on a 400 kbps connection every 50 KB is another second of blank screen.
/** What `dist/app/index.html` references, uncompressed (`src/bundle.test.ts`). */
export const INITIAL_JS_BYTES = 1_520_000;
/** Every script a cold editor requests, workers and lazy chunks included (`e2e/production-loading.spec.ts`). */
export const EDITOR_JS_BYTES = 2_120_000;
export const INITIAL_JS_REQUESTS = 58;
