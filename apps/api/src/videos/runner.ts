import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Db } from '../db.js';
import { AI, DB, QUEUE } from '../http/tokens.js';
import type { AiClient } from './ai-client.js';
import { ACTIVE, advanceRender } from './pipeline.js';
import { LocalQueue, type RenderQueue } from './queue.js';

@Injectable()
export class RenderRunner implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AI) private readonly ai: AiClient,
    @Inject(QUEUE) private readonly queue: RenderQueue,
  ) {}

  async onApplicationBootstrap() {
    if (!(this.queue instanceof LocalQueue)) return;
    this.queue.start((jobId) => this.step(jobId));
    // In-memory timers die with the process: pick unfinished work back up.
    await this.db.renderJob.updateMany({ where: { status: { in: ACTIVE } }, data: { leaseUntil: null } });
    const pending = await this.db.renderJob.findMany({ where: { status: { in: ACTIVE } }, select: { id: true } });
    for (const { id } of pending) await this.queue.enqueue(id);
  }

  onModuleDestroy() {
    if (this.queue instanceof LocalQueue) this.queue.stop();
  }

  async step(jobId: string) {
    const next = await advanceRender(this.db, this.ai, jobId);
    if (next !== null) await this.queue.enqueue(jobId, next);
  }

  /** Jobs nobody has touched for an hour have lost their queue task. */
  async sweep() {
    const stale = await this.db.$queryRaw<{ id: string }[]>`
      SELECT j.id FROM "RenderJob" j
      WHERE j.status IN ('QUEUED', 'GENERATING', 'STITCHING')
        AND (j."leaseUntil" IS NULL OR j."leaseUntil" < now() AT TIME ZONE 'UTC')
        AND GREATEST(j."createdAt", COALESCE((SELECT max(c."requestedAt") FROM "Clip" c WHERE c."jobId" = j.id), j."createdAt"))
            < (now() AT TIME ZONE 'UTC') - interval '1 hour'
      LIMIT 100`;
    for (const { id } of stale) await this.queue.enqueue(id);
    return stale.length;
  }
}
