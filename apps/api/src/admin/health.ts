import type { AiClient } from '../videos/ai-client.js';
import type { Db } from '../db.js';
import { isProduction } from '../config.js';
import { ACTIVE, pipelineConfig } from '../videos/pipeline.js';
import { EXPECTED_TASKS } from './tasks.js';

export type Level = 'ok' | 'warn' | 'fail';
export interface Check { name: string; level: Level; detail: string }

const MINUTE = 60_000;
const ago = (date: Date, now: Date) => {
  const minutes = Math.round((now.getTime() - date.getTime()) / MINUTE);
  return minutes < 90 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};

/** Everything an admin needs to see at a glance. Each check stands alone: one failing does not hide the rest. */
export async function systemHealth(db: Db, ai: AiClient, now = new Date()): Promise<{ level: Level; checks: Check[] }> {
  const checks: Check[] = [];
  const check = async (name: string, work: () => Promise<[Level, string]>) => {
    try {
      const [level, detail] = await work();
      checks.push({ name, level, detail });
    } catch (error) {
      checks.push({ name, level: 'fail', detail: String((error as Error).message ?? error).slice(0, 200) });
    }
  };

  await check('Database', async () => {
    await db.$queryRaw`SELECT 1`;
    return ['ok', 'Answering'];
  });

  await check('AI service', async () => {
    if (!ai.health) return ['warn', 'Not checked in this setup'];
    const { provider } = await ai.health();
    return provider === 'fake' && isProduction() ? ['fail', 'Using the fake provider'] : ['ok', `Answering (${provider})`];
  });

  await check('Video pipeline', async () => {
    const config = await pipelineConfig(db);
    const stuckBefore = new Date(now.getTime() - 2 * 60 * MINUTE);
    const dayAgo = new Date(now.getTime() - 24 * 60 * MINUTE);
    const [active, stuck, failed, made, today] = await Promise.all([
      db.renderJob.count({ where: { status: { in: ACTIVE } } }),
      db.renderJob.count({ where: { status: { in: ACTIVE }, createdAt: { lt: stuckBefore } } }),
      db.renderJob.count({ where: { status: { in: ['FAILED', 'BLOCKED'] }, createdAt: { gte: dayAgo } } }),
      db.renderJob.count({ where: { status: 'COMPLETED', createdAt: { gte: dayAgo } } }),
      db.generationRequest.count({ where: { createdAt: { gte: dayAgo } } }),
    ]);
    const detail = `${active} in progress, ${made} finished and ${failed} failed in 24 h, ${today} of ${config.providerDailyLimit} model calls used`;
    if (!config.enabled) return ['warn', `Paused by an admin. ${detail}`];
    if (stuck > 0) return ['warn', `${stuck} video(s) running for over 2 hours. ${detail}`];
    if (failed >= 3 && failed > made) return ['warn', `More failures than successes. ${detail}`];
    return ['ok', detail];
  });

  await check('Email', async () => {
    const [waiting, dead, oldest] = await Promise.all([
      db.email.count({ where: { sentAt: null, attempts: { lt: 5 } } }),
      db.email.count({ where: { sentAt: null, attempts: { gte: 5 }, createdAt: { gte: new Date(now.getTime() - 2 * 1440 * MINUTE) } } }),
      db.email.findFirst({ where: { sentAt: null, attempts: { lt: 5 } }, orderBy: { createdAt: 'asc' } }),
    ]);
    if (dead > 0) return ['fail', `${dead} email(s) could not be sent after 5 tries`];
    if (oldest && now.getTime() - oldest.createdAt.getTime() > 15 * MINUTE) return ['warn', `${waiting} waiting, the oldest for ${ago(oldest.createdAt, now)}`];
    return ['ok', `${waiting} waiting`];
  });

  await check('Payouts', async () => {
    const stuck = await db.payout.count({
      where: { status: 'PROCESSING', sentAt: { lt: new Date(now.getTime() - 1440 * MINUTE) } },
    });
    return stuck ? ['warn', `${stuck} payout(s) processing for over a day`] : ['ok', 'Nothing stuck'];
  });

  await check('Scheduled jobs', async () => {
    const runs = await db.taskRun.findMany();
    const late: string[] = [];
    const failing: string[] = [];
    const never: string[] = [];
    for (const [name, every] of Object.entries(EXPECTED_TASKS)) {
      const run = runs.find((r) => r.name === name);
      if (!run) never.push(name);
      else if (now.getTime() - run.lastRunAt.getTime() > every * 2 * MINUTE) late.push(`${name} (last ${ago(run.lastRunAt, now)})`);
      else if (run.lastError) failing.push(`${name}: ${run.lastError}`);
    }
    if (late.length || failing.length) return ['fail', [...late.map((l) => `${l} is late`), ...failing].join('; ')];
    if (never.length) return [isProduction() ? 'fail' : 'warn', `Not seen yet: ${never.join(', ')}`];
    return ['ok', 'All running on time'];
  });

  await check('Database backup', async () => {
    const last = await db.backupRun.findFirst({ orderBy: { createdAt: 'desc' } });
    if (!last) return [isProduction() ? 'fail' : 'warn', 'No backup has been recorded'];
    const hours = (now.getTime() - last.createdAt.getTime()) / (60 * MINUTE);
    if (hours > 26) return ['fail', `Last backup ${ago(last.createdAt, now)}`];
    return ['ok', `Last backup ${ago(last.createdAt, now)} (${(last.bytes / 1_048_576).toFixed(1)} MB)`];
  });

  const order: Level[] = ['ok', 'warn', 'fail'];
  const level = checks.reduce<Level>((worst, c) => (order.indexOf(c.level) > order.indexOf(worst) ? c.level : worst), 'ok');
  return { level, checks };
}
