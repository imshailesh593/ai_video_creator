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
    const idle = await this.db.renderJob.findMany({
      where: { status: { in: ACTIVE }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
      include: { clips: { select: { requestedAt: true } } },
    });
    const cutoff = Date.now() - 3_600_000;
    const stale = idle
      .filter((job) => Math.max(job.createdAt.getTime(), ...job.clips.map((c) => c.requestedAt?.getTime() ?? 0)) < cutoff)
      .slice(0, 100);
    for (const { id } of stale) await this.queue.enqueue(id);
    return stale.length;
  }
}
