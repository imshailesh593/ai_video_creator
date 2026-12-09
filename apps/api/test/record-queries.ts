/** After each test file, remembers the query shapes it sent, for scripts/gen-indexes.mjs. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll } from 'vitest';
import { seenQueries } from '../src/firestore/engine.js';

const file = new URL('../.firestore-queries.json', import.meta.url);

afterAll(() => {
  const all = new Set<string>(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []);
  for (const shape of seenQueries) all.add(shape);
  writeFileSync(file, JSON.stringify([...all].sort(), null, 1));
});
