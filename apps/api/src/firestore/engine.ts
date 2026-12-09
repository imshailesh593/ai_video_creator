/**
 * Runs Prisma-shaped calls (where, include, orderBy, upsert, ...) on Firestore.
 *
 * Why: the revised SOW replaces Postgres with Firestore. The app's data calls
 * and its tests keep their shape; this file is what makes them work.
 *
 * Rules the rest of the app relies on:
 * - Inside a transaction, writes are held back and applied together when the
 *   callback ends (Firestore requires all reads before any write). Reads inside
 *   the callback see those pending writes.
 * - A filter is sent to Firestore only when it can be answered exactly there.
 *   Everything else is applied in memory after fetching, so a result is never
 *   wrong, only sometimes less efficient (see `pushdown`).
 * - Unique constraints are separate key documents, created in the same commit
 *   as the row they protect, so two requests cannot both succeed.
 */
import { randomUUID } from 'node:crypto';
import { Timestamp, type DocumentData, type Firestore, type Query, type Transaction } from '@google-cloud/firestore';
import { Prisma } from '../generated/prisma/client.js';
import { check, partialKeys } from './constraints.js';
import { MODEL, type ModelMeta, type RelationMeta } from './model.js';

export type Row = Record<string, any>;
type Where = Record<string, any> | undefined;

export function dbError(code: 'P2002' | 'P2025', message: string) {
  return new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'firestore' });
}

// A clock that never repeats, so rows made in the same millisecond keep their order.
let lastTick = 0;
const tick = () => new Date((lastTick = Math.max(Date.now(), lastTick + 1)));

const KEYS = '_unique';
const LOCKS = '_locks';

// ───────────── rows <-> documents ─────────────

function toDoc(meta: ModelMeta, row: Row): DocumentData {
  const out: DocumentData = {};
  for (const [name, field] of Object.entries(meta.fields)) {
    const value = row[name];
    if (value === undefined || value === null) out[name] = field.list ? [] : null;
    else out[name] = field.type === 'Json' ? JSON.stringify(value) : value;
  }
  return out;
}

function fromDoc(meta: ModelMeta, data: DocumentData): Row {
  const row: Row = {};
  for (const [name, field] of Object.entries(meta.fields)) {
    let value = data[name] ?? null;
    if (value instanceof Timestamp) value = value.toDate();
    else if (field.type === 'Json' && typeof value === 'string') value = JSON.parse(value);
    else if (field.list && value === null) value = [];
    row[name] = value;
  }
  return row;
}

// ───────────── comparing values ─────────────

const norm = (v: any) => (v instanceof Date ? v.getTime() : v);
const isOperators = (v: any) => v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v);
const toArray = (v: any): any[] => (Array.isArray(v) ? v : [v]);

function scalarMatches(value: any, cond: any): boolean {
  if (cond === null) return value === null || value === undefined;
  if (!isOperators(cond)) return norm(value) === norm(cond);

  const insensitive = cond.mode === 'insensitive';
  const text = (v: any) => (insensitive && typeof v === 'string' ? v.toLowerCase() : v);
  const have = norm(value);
  const present = have !== null && have !== undefined;

  for (const [op, expected] of Object.entries<any>(cond)) {
    switch (op) {
      case 'mode': break;
      case 'equals': if (!scalarMatches(value, expected)) return false; break;
      // Like SQL, "not x" does not match a missing value.
      case 'not': if (expected === null ? !present : !present || scalarMatches(value, expected)) return false; break;
      case 'in': if (!expected.some((e: any) => norm(e) === have)) return false; break;
      case 'notIn': if (!present || expected.some((e: any) => norm(e) === have)) return false; break;
      case 'lt': if (!present || !(have < norm(expected))) return false; break;
      case 'lte': if (!present || !(have <= norm(expected))) return false; break;
      case 'gt': if (!present || !(have > norm(expected))) return false; break;
      case 'gte': if (!present || !(have >= norm(expected))) return false; break;
      case 'contains': if (!present || !text(have).includes(text(expected))) return false; break;
      case 'startsWith': if (!present || !text(have).startsWith(text(expected))) return false; break;
      case 'endsWith': if (!present || !text(have).endsWith(text(expected))) return false; break;
      default: throw new Error(`Unsupported filter: ${op}`);
    }
  }
  return true;
}

/** Postgres ordering: missing values sort last going up and first going down. */
const compare = (a: any, b: any) => {
  a = norm(a);
  b = norm(b);
  if ((a ?? null) === null && (b ?? null) === null) return 0;
  if ((a ?? null) === null) return 1;
  if ((b ?? null) === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
};

interface Order { field: string; dir: 'asc' | 'desc' }

function orderOf(meta: ModelMeta, orderBy: any, fallback: boolean): Order[] {
  if (orderBy === undefined) {
    return fallback ? [{ field: 'createdAt' in meta.fields ? 'createdAt' : meta.pk, dir: 'asc' }] : [];
  }
  return toArray(orderBy).flatMap((o) =>
    Object.entries<any>(o).map(([field, dir]) => {
      if (!(field in meta.fields)) throw new Error(`Cannot order by ${field}`);
      return { field, dir: (typeof dir === 'string' ? dir : dir.sort) as 'asc' | 'desc' };
    }),
  );
}

const sorter = (order: Order[]) => (a: Row, b: Row) => {
  for (const { field, dir } of order) {
    const c = compare(a[field], b[field]);
    if (c) return dir === 'asc' ? c : -c;
  }
  return 0;
};

// ───────────── what Firestore can answer exactly ─────────────

type Filter = [string, '==' | 'in' | '<' | '<=' | '>' | '>=', any];
interface Pushdown { filters: Filter[]; exact: boolean; empty: boolean; range: string | null }

/**
 * Equality, `in` (up to 30 values) and one range field go to Firestore. A
 * negation, OR, text search or relation filter does not, so those are checked in
 * memory. `exact` says nothing was left for memory.
 */
function pushdown(meta: ModelMeta, where: Where): Pushdown {
  const plan: Pushdown = { filters: [], exact: true, empty: false, range: null };
  const RANGE = { lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

  for (const [key, cond] of Object.entries(where ?? {})) {
    if (cond === undefined) continue;
    const field = meta.fields[key];
    if (!field || field.type === 'Json' || field.list) {
      plan.exact = false; // OR, AND, NOT, relations
      continue;
    }
    if (cond === null || !isOperators(cond)) {
      plan.filters.push([key, '==', cond]);
      continue;
    }
    for (const [op, value] of Object.entries<any>(cond)) {
      if (op === 'equals' && value !== undefined) plan.filters.push([key, '==', value]);
      else if (op === 'in' && Array.isArray(value) && value.length === 0) plan.empty = true;
      else if (op === 'in' && Array.isArray(value) && value.length <= 30) plan.filters.push([key, 'in', value]);
      else if (op in RANGE && value != null && (plan.range === null || plan.range === key)) {
        plan.range = key;
        plan.filters.push([key, RANGE[op as keyof typeof RANGE], value]);
      } else plan.exact = false;
    }
  }
  return plan;
}

// Every query shape the app sends, so the indexes Firestore needs can be listed.
export const seenQueries = new Set<string>();

// ───────────── the working context ─────────────

interface Written { existed: boolean; row?: Row | null; owner?: string | null; lock?: boolean }

export class Ctx {
  private readonly written = new Map<string, Written>();

  constructor(
    readonly fs: Firestore,
    readonly tx?: Transaction,
  ) {}

  // Reads ---------------------------------------------------------------

  private async get(path: string) {
    const ref = this.fs.doc(path);
    return this.tx ? this.tx.get(ref) : ref.get();
  }

  async readRow(model: string, id: string): Promise<Row | undefined> {
    const path = `${model}/${id}`;
    const pending = this.written.get(path);
    if (pending) return pending.row ? { ...pending.row } : undefined;
    const snap = await this.get(path);
    return snap.exists ? fromDoc(MODEL[model]!, snap.data()!) : undefined;
  }

  private async readKey(id: string): Promise<string | undefined> {
    const path = `${KEYS}/${id}`;
    const pending = this.written.get(path);
    if (pending) return pending.owner ?? undefined;
    const snap = await this.get(path);
    return snap.exists ? (snap.data()!.ref as string) : undefined;
  }

  private hasWrites(model: string) {
    for (const path of this.written.keys()) if (path.startsWith(`${model}/`)) return true;
    return false;
  }

  /** Rows that match what Firestore can filter, with this transaction's own writes applied. */
  private async fetch(model: string, plan: Pushdown, limit?: { order: Order[]; skip?: number; take?: number }) {
    const meta = MODEL[model]!;
    let query: Query = this.fs.collection(model);
    for (const [field, op, value] of plan.filters) query = query.where(field, op, value);
    if (limit) {
      for (const { field, dir } of limit.order) query = query.orderBy(field, dir);
      if (limit.skip) query = query.offset(limit.skip);
      if (limit.take !== undefined) query = query.limit(limit.take);
    }
    seenQueries.add(
      JSON.stringify([model, plan.filters.map(([f, o]) => `${f}${o}`).sort(), limit?.order.map((o) => `${o.field}:${o.dir}`) ?? []]),
    );

    const snap = this.tx ? await this.tx.get(query) : await query.get();
    const rows = new Map<string, Row>();
    for (const doc of snap.docs) rows.set(doc.id, fromDoc(meta, doc.data()));
    for (const [path, w] of this.written) {
      if (!path.startsWith(`${model}/`)) continue;
      const id = path.slice(model.length + 1);
      if (w.row) rows.set(id, { ...w.row });
      else rows.delete(id);
    }
    return [...rows.values()];
  }

  // Matching --------------------------------------------------------------

  private async matches(model: string, row: Row, where: Where): Promise<boolean> {
    const meta = MODEL[model]!;
    for (const [key, cond] of Object.entries(where ?? {})) {
      if (cond === undefined) continue;
      if (key === 'AND') {
        for (const w of toArray(cond)) if (!(await this.matches(model, row, w))) return false;
      } else if (key === 'OR') {
        let any = false;
        for (const w of toArray(cond)) if ((any = await this.matches(model, row, w))) break;
        if (!any) return false;
      } else if (key === 'NOT') {
        for (const w of toArray(cond)) if (await this.matches(model, row, w)) return false;
      } else if (meta.relations[key]) {
        if (!(await this.relationMatches(model, row, meta.relations[key]!, cond))) return false;
      } else if (key in meta.fields) {
        if (!scalarMatches(row[key], cond)) return false;
      } else {
        throw new Error(`${model} has no field ${key}`);
      }
    }
    return true;
  }

  private async relationMatches(model: string, row: Row, relation: RelationMeta, cond: any): Promise<boolean> {
    const related = await this.related(model, row, relation);
    const test = async (rows: Row[], where: Where, all: boolean) => {
      const hits = await Promise.all(rows.map((r) => this.matches(relation.target, r, where)));
      return all ? hits.every(Boolean) : hits.some(Boolean);
    };
    if (relation.list) {
      if (cond.some) return test(related, cond.some, false);
      if (cond.none) return !(await test(related, cond.none, false));
      if (cond.every) return test(related, cond.every, true);
      throw new Error(`Unsupported filter on ${relation.target}`);
    }
    if (cond === null) return related.length === 0;
    if (cond.is !== undefined) return cond.is === null ? related.length === 0 : related.length > 0 && test(related, cond.is, false);
    if (cond.isNot !== undefined) return related.length === 0 || !(await test(related, cond.isNot, false));
    return related.length > 0 && test(related, cond, false);
  }

  /** The where-clause that finds the rows on the other end of a relation. */
  private link(model: string, row: Row, relation: RelationMeta): Where | null {
    let pairs: [string, string][];
    if (relation.fields.length) {
      pairs = relation.references.map((ref, i) => [ref, relation.fields[i]!]);
    } else {
      const back = Object.values(MODEL[relation.target]!.relations).find(
        (r) => r.name === relation.name && r.fields.length && r.target === model,
      );
      if (!back) throw new Error(`No back-relation for ${model}.${relation.name}`);
      pairs = back.fields.map((field, i) => [field, back.references[i]!]);
    }
    const where: Record<string, any> = {};
    for (const [targetField, ownField] of pairs) {
      if (row[ownField] === null || row[ownField] === undefined) return null;
      where[targetField] = row[ownField];
    }
    return where;
  }

  private async related(model: string, row: Row, relation: RelationMeta, extra: any = {}) {
    const link = this.link(model, row, relation);
    if (!link) return [];
    return this.find(relation.target, { where: { ...link, ...(extra.where ?? {}) }, orderBy: extra.orderBy, take: extra.take });
  }

  // Shaping results -------------------------------------------------------

  private async shape(model: string, row: Row, args: any): Promise<Row> {
    if (!args?.include && !args?.select) return { ...row };
    const meta = MODEL[model]!;
    const out: Row = {};
    const picks: Record<string, any> = args.select ?? args.include;
    if (args.include) Object.assign(out, row);

    for (const [key, spec] of Object.entries<any>(picks)) {
      if (!spec) continue;
      if (key === '_count') {
        out._count = {};
        for (const [name, countSpec] of Object.entries<any>(spec.select ?? {})) {
          const relation = meta.relations[name]!;
          const rows = await this.related(model, row, relation, countSpec === true ? {} : countSpec);
          out._count[name] = rows.length;
        }
      } else if (meta.relations[key]) {
        const relation = meta.relations[key]!;
        const opts = spec === true ? {} : spec;
        const rows = await this.related(model, row, relation, opts);
        const shaped = await Promise.all(rows.map((r) => this.shape(relation.target, r, opts)));
        out[key] = relation.list ? shaped : (shaped[0] ?? null);
      } else {
        out[key] = row[key];
      }
    }
    return out;
  }

  // Reading operations ----------------------------------------------------

  async find(model: string, args: { where?: Where; orderBy?: any; skip?: number; take?: number } = {}): Promise<Row[]> {
    const meta = MODEL[model]!;
    const plan = pushdown(meta, args.where);
    if (plan.empty) return [];

    const order = orderOf(meta, args.orderBy, false);
    const orderable = order.every((o) => meta.fields[o.field] && !meta.fields[o.field]!.optional);
    // Firestore wants the first sort field to be the range field, if there is one.
    const sortable = plan.range === null || order[0]?.field === plan.range;
    const inFirestore =
      plan.exact && args.orderBy !== undefined && orderable && sortable && args.take !== undefined && !this.hasWrites(model);
    if (inFirestore) return this.fetch(model, plan, { order, skip: args.skip, take: args.take });

    const rows = await this.fetch(model, plan);
    const hits: Row[] = [];
    for (const row of rows) if (await this.matches(model, row, args.where)) hits.push(row);
    hits.sort(sorter(orderOf(meta, args.orderBy, true)));
    return hits.slice(args.skip ?? 0, args.take === undefined ? undefined : (args.skip ?? 0) + args.take);
  }

  async findMany(model: string, args: any = {}) {
    const rows = await this.find(model, args);
    return Promise.all(rows.map((r) => this.shape(model, r, args)));
  }

  async findFirst(model: string, args: any = {}) {
    const [row] = await this.find(model, { ...args, take: 1 });
    return row ? this.shape(model, row, args) : null;
  }

  /** Finds one row by its key, a unique field, or a compound unique (`a_b`). */
  private async findOne(model: string, where: Where): Promise<Row | undefined> {
    const meta = MODEL[model]!;
    const w = { ...where };
    let row: Row | undefined;
    let used = false;

    if (w[meta.pk] !== undefined && !isOperators(w[meta.pk])) {
      row = await this.readRow(model, String(w[meta.pk]));
      delete w[meta.pk];
      used = true;
    } else {
      for (const unique of meta.uniques) {
        const compound = w[unique.name];
        const values = isOperators(compound) && unique.fields.length > 1 ? compound : w;
        if (unique.fields.every((f) => values[f] !== undefined && values[f] !== null && !isOperators(values[f]))) {
          const owner = await this.readKey(keyId(model, unique.name, unique.fields.map((f) => values[f])));
          row = owner === undefined ? undefined : await this.readRow(model, owner);
          if (values === w) unique.fields.forEach((f) => delete w[f]);
          else delete w[unique.name];
          used = true;
          break;
        }
      }
    }
    if (!used) return (await this.find(model, { where, take: 1 }))[0];
    return row && (await this.matches(model, row, w)) ? row : undefined;
  }

  async findUnique(model: string, args: any) {
    const row = await this.findOne(model, args.where);
    return row ? this.shape(model, row, args) : null;
  }

  async findUniqueOrThrow(model: string, args: any) {
    const row = await this.findUnique(model, args);
    if (!row) throw dbError('P2025', `No ${model} found`);
    return row;
  }

  async findFirstOrThrow(model: string, args: any) {
    const row = await this.findFirst(model, args);
    if (!row) throw dbError('P2025', `No ${model} found`);
    return row;
  }

  async count(model: string, args: any = {}) {
    return (await this.find(model, { where: args.where })).length;
  }

  async aggregate(model: string, args: any = {}) {
    const rows = await this.find(model, { where: args.where });
    const result: Row = {};
    if (args._count) result._count = rows.length;
    if (args._sum) {
      result._sum = {};
      for (const field of Object.keys(args._sum)) {
        const values = rows.map((r) => r[field]).filter((v) => v !== null && v !== undefined);
        result._sum[field] = values.length ? values.reduce((a, b) => a + b, 0) : null;
      }
    }
    return result;
  }

  // Writing operations ----------------------------------------------------

  private build(model: string, data: Row): Row {
    const meta = MODEL[model]!;
    for (const key of Object.keys(data)) {
      if (!(key in meta.fields)) throw new Error(`${model} has no field ${key}`);
    }
    const row: Row = {};
    for (const [name, field] of Object.entries(meta.fields)) {
      let value = data[name];
      if (value === undefined) {
        if (field.updatedAt) value = tick();
        else if (field.default && 'fn' in field.default) value = field.default.fn === 'uuid' ? randomUUID() : tick();
        else if (field.default) value = structuredClone(field.default.value);
        else if (field.list) value = [];
        else if (field.optional) value = null;
        else throw new Error(`${model}.${name} is required`);
      }
      row[name] = value;
    }
    return row;
  }

  private change(model: string, old: Row, data: Row): Row {
    const meta = MODEL[model]!;
    const next = { ...old };
    for (const [name, value] of Object.entries<any>(data)) {
      if (value === undefined) continue;
      if (!(name in meta.fields)) throw new Error(`${model} has no field ${name}`);
      if (isOperators(value) && meta.fields[name]!.type !== 'Json') {
        if ('increment' in value) next[name] = (old[name] ?? 0) + value.increment;
        else if ('decrement' in value) next[name] = (old[name] ?? 0) - value.decrement;
        else if ('set' in value) next[name] = value.set;
        else throw new Error(`Unsupported update on ${model}.${name}`);
      } else next[name] = value;
    }
    for (const [name, field] of Object.entries(meta.fields)) {
      if (field.updatedAt && data[name] === undefined) next[name] = tick();
    }
    return next;
  }

  private keysOf(model: string, row: Row): string[] {
    const meta = MODEL[model]!;
    const keys = [];
    for (const unique of meta.uniques) {
      if (unique.fields.length === 1 && unique.fields[0] === meta.pk) continue;
      if (unique.fields.some((f) => row[f] === null || row[f] === undefined)) continue; // like SQL, empty values never clash
      keys.push(keyId(model, unique.name, unique.fields.map((f) => row[f])));
    }
    return [...keys, ...partialKeys(model, row).map((k) => encodeURIComponent(k))];
  }

  /** Records a new, changed or removed row, with its unique keys. */
  private async write(model: string, old: Row | undefined, next: Row | undefined) {
    const meta = MODEL[model]!;
    const id = String((next ?? old)![meta.pk]);
    const path = `${model}/${id}`;
    const prior = this.written.get(path);

    if (next) check(model, next);
    const before = old ? this.keysOf(model, old) : [];
    const after = next ? this.keysOf(model, next) : [];

    for (const key of after) {
      if (before.includes(key)) continue;
      const owner = await this.readKey(key);
      if (owner !== undefined && owner !== id) throw dbError('P2002', `Unique constraint failed: ${decodeURIComponent(key)}`);
      this.written.set(`${KEYS}/${key}`, { existed: owner !== undefined, owner: id });
    }
    for (const key of before) {
      if (!after.includes(key)) {
        this.written.set(`${KEYS}/${key}`, { existed: this.written.get(`${KEYS}/${key}`)?.existed ?? true, owner: null });
      }
    }
    this.written.set(path, { existed: prior ? prior.existed : old !== undefined, row: next ?? null });
  }

  async create(model: string, args: any) {
    const meta = MODEL[model]!;
    // Rows to create along with this one, such as a job's clips.
    const nested: [RelationMeta, any][] = [];
    const data: Row = {};
    for (const [key, value] of Object.entries<any>(args.data)) {
      if (meta.relations[key]) nested.push([meta.relations[key]!, value]);
      else data[key] = value;
    }

    const row = this.build(model, data);
    if (await this.readRow(model, String(row[meta.pk]))) throw dbError('P2002', `Unique constraint failed: ${model}.${meta.pk}`);
    await this.write(model, undefined, row);

    for (const [relation, spec] of nested) {
      if (!relation.list || !spec?.create) throw new Error(`Unsupported nested write on ${model}`);
      const link = this.link(model, row, relation)!;
      for (const child of toArray(spec.create)) await this.create(relation.target, { data: { ...child, ...link } });
    }
    return this.shape(model, row, args);
  }

  async createMany(model: string, args: { data: Row[]; skipDuplicates?: boolean }) {
    let count = 0;
    for (const data of toArray(args.data)) {
      try {
        await this.create(model, { data });
        count++;
      } catch (error) {
        if (!(args.skipDuplicates && isUniqueError(error))) throw error;
      }
    }
    return { count };
  }

  async update(model: string, args: any) {
    const old = await this.findOne(model, args.where);
    if (!old) throw dbError('P2025', `No ${model} found`);
    const next = this.change(model, old, args.data);
    await this.write(model, old, next);
    return this.shape(model, next, args);
  }

  async updateMany(model: string, args: any) {
    const rows = await this.find(model, { where: args.where });
    for (const old of rows) await this.write(model, old, this.change(model, old, args.data));
    return { count: rows.length };
  }

  async upsert(model: string, args: any) {
    const old = await this.findOne(model, args.where);
    if (!old) return this.create(model, { data: args.create, include: args.include, select: args.select });
    const next = this.change(model, old, args.update);
    await this.write(model, old, next);
    return this.shape(model, next, args);
  }

  async delete(model: string, args: any) {
    const old = await this.findOne(model, args.where);
    if (!old) throw dbError('P2025', `No ${model} found`);
    await this.write(model, old, undefined);
    return old;
  }

  async deleteMany(model: string, args: any = {}) {
    const rows = await this.find(model, { where: args.where });
    for (const old of rows) await this.write(model, old, undefined);
    return { count: rows.length };
  }

  /** Holds a named lock until the transaction ends: reading and then writing one document makes others wait. */
  async lock(name: string) {
    if (!this.tx) throw new Error('A lock needs a transaction');
    const path = `${LOCKS}/${encodeURIComponent(name)}`;
    const snap = await this.get(path);
    this.written.set(path, { existed: snap.exists, lock: true });
  }

  /** Applies everything that was held back. Called once, after the last read. */
  flush() {
    const tx = this.tx!;
    for (const [path, w] of this.written) {
      const ref = this.fs.doc(path);
      const model = path.split('/')[0]!;
      if (w.lock) tx.set(ref, { at: new Date() });
      else if (model === KEYS) {
        if (w.owner === null) tx.delete(ref);
        else if (w.existed) tx.set(ref, { ref: w.owner });
        else tx.create(ref, { ref: w.owner });
      } else if (w.row === null || w.row === undefined) tx.delete(ref);
      else if (w.existed) tx.set(ref, toDoc(MODEL[model]!, w.row));
      else tx.create(ref, toDoc(MODEL[model]!, w.row));
    }
  }
}

function keyId(model: string, name: string, values: any[]) {
  return encodeURIComponent([model, name, ...values.map((v) => (v instanceof Date ? v.toISOString() : String(v)))].join('|'));
}

export const isUniqueError = (error: any) => error?.code === 'P2002';
