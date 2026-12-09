// Turns the query shapes recorded by the tests into firestore.indexes.json.
// Firestore needs a composite index when a query uses two or more fields and
// sorts or filters by a range. Single-field and equality-only queries need none.
import { readFileSync, writeFileSync } from 'node:fs';

const shapes = JSON.parse(readFileSync(new URL('../.firestore-queries.json', import.meta.url), 'utf8')).map((s) => JSON.parse(s));
const specs = new Map();

for (const [model, filters, order] of shapes) {
  const equal = new Set();
  const range = new Set();
  for (const f of filters) {
    const [, field, op] = /^(\w+)(==|in|<=|>=|<|>)$/.exec(f);
    (op === '==' || op === 'in' ? equal : range).add(field);
  }
  const sorted = order.map((o) => o.split(':'));
  const fields = [...[...equal].sort().map((f) => [f, 'asc'])];
  for (const field of range) if (!equal.has(field)) fields.push([field, sorted.find(([f]) => f === field)?.[1] ?? 'asc']);
  for (const [field, dir] of sorted) if (!fields.some(([f]) => f === field)) fields.push([field, dir]);

  const sortsOrRanges = range.size > 0 || sorted.length > 0;
  if (!sortsOrRanges || fields.length < 2) continue;
  const spec = {
    collectionGroup: model,
    queryScope: 'COLLECTION',
    fields: fields.map(([fieldPath, dir]) => ({ fieldPath, order: dir === 'desc' ? 'DESCENDING' : 'ASCENDING' })),
  };
  specs.set(JSON.stringify(spec), spec);
}

const indexes = [...specs.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
writeFileSync(new URL('../firestore.indexes.json', import.meta.url), JSON.stringify({ indexes, fieldOverrides: [] }, null, 2) + '\n');
console.log(`${indexes.length} composite indexes written to firestore.indexes.json`);
