/**
 * The object the app uses as `db`. It has the same shape as a Prisma client, so
 * `db.payout.findMany({ where, include })` and `db.$transaction(...)` work as
 * before, but everything runs on Firestore (see engine.ts).
 */
import { Firestore } from '@google-cloud/firestore';
import { Ctx, dbError, isUniqueError } from './engine.js';
import { MODEL } from './model.js';

/** Like Prisma's own promises: nothing runs until awaited, or handed to `$transaction([...])`. */
export interface Lazy<T> extends PromiseLike<T> {
  catch<R = never>(onrejected: (reason: any) => R | PromiseLike<R>): Promise<T | R>;
  finally(onfinally: () => void): Promise<T>;
  run(ctx: Ctx): Promise<T>;
}

function lazy<T>(start: () => Promise<T>, run: (ctx: Ctx) => Promise<T>): Lazy<T> {
  let started: Promise<T> | undefined;
  const go = () => (started ??= start());
  return {
    then: (ok, fail) => go().then(ok, fail),
    catch: (fail) => go().catch(fail),
    finally: (done) => go().finally(done),
    run,
  };
}

async function runTx<T>(fs: Firestore, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  try {
    return await fs.runTransaction(
      async (tx) => {
        const ctx = new Ctx(fs, tx);
        const result = await fn(ctx);
        ctx.flush();
        return result;
      },
      { maxAttempts: 10 },
    );
  } catch (error: any) {
    // Firestore's ALREADY_EXISTS: another request created the same row or key first.
    if (error?.code === 6) throw dbError('P2002', 'Unique constraint failed');
    throw error;
  }
}

type Method = 'findUnique' | 'findUniqueOrThrow' | 'findFirst' | 'findFirstOrThrow' | 'findMany' | 'count' | 'aggregate'
  | 'create' | 'createMany' | 'update' | 'updateMany' | 'upsert' | 'delete' | 'deleteMany';
const READS: Method[] = ['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate'];
const WRITES: Method[] = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'];

interface Executor {
  read<T>(fn: (ctx: Ctx) => Promise<T>): Lazy<T>;
  write<T>(fn: (ctx: Ctx) => Promise<T>, retryOnClash: boolean): Lazy<T>;
}

function delegates(exec: Executor) {
  const out: Record<string, any> = {};
  for (const model of Object.keys(MODEL)) {
    const delegate: Record<string, (args?: any) => Lazy<any>> = {};
    for (const method of READS) delegate[method] = (args) => exec.read((ctx) => (ctx as any)[method](model, args ?? {}));
    for (const method of WRITES) {
      delegate[method] = (args) => exec.write((ctx) => (ctx as any)[method](model, args ?? {}), method === 'upsert');
    }
    out[model[0]!.toLowerCase() + model.slice(1)] = delegate;
  }
  return out;
}

export function createFirestoreDb() {
  const projectId = process.env.FIRESTORE_PROJECT_ID;
  if (!projectId) throw new Error('FIRESTORE_PROJECT_ID is not set');
  // With FIRESTORE_EMULATOR_HOST set the library talks to the emulator; otherwise to Google.
  const fs = new Firestore({ projectId, ignoreUndefinedProperties: true });

  const standalone: Executor = {
    read: (fn) => lazy(() => fn(new Ctx(fs)), (ctx) => fn(ctx)),
    write: (fn, retryOnClash) =>
      lazy(
        async () => {
          try {
            return await runTx(fs, fn);
          } catch (error) {
            // Two upserts of a new row at once: the loser now finds it and updates.
            if (retryOnClash && isUniqueError(error)) return runTx(fs, fn);
            throw error;
          }
        },
        (ctx) => fn(ctx),
      ),
  };
  const inside = (ctx: Ctx): Executor => ({
    read: (fn) => lazy(() => fn(ctx), fn),
    write: (fn) => lazy(() => fn(ctx), fn),
  });

  return {
    ...delegates(standalone),

    $transaction(work: ((tx: any) => Promise<unknown>) | Lazy<unknown>[], _options?: unknown) {
      if (Array.isArray(work)) {
        return runTx(fs, async (ctx) => {
          const results: unknown[] = [];
          for (const operation of work) results.push(await operation.run(ctx));
          return results;
        });
      }
      return runTx(fs, (ctx) => work({ ...delegates(inside(ctx)), $lock: (name: string) => ctx.lock(name) }));
    },

    $disconnect: () => fs.terminate(),

    /** Tests only: empties the emulator. Refuses to touch a real database. */
    async $reset() {
      const host = process.env.FIRESTORE_EMULATOR_HOST;
      if (!host) throw new Error('Refusing to wipe a database that is not the emulator');
      const url = `http://${host}/emulator/v1/projects/${projectId}/databases/(default)/documents`;
      const response = await fetch(url, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Could not reset the emulator (${response.status})`);
    },
  };
}
