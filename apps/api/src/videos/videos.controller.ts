import {
  BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put,
  Req, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { entitlement } from '../billing/billing.js';
import type { Db } from '../db.js';
import { AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { AI, DB, QUEUE, STORAGE } from '../http/tokens.js';
import { Zod } from '../http/validation.js';
import { AiError, type AiClient, type Brief, type ScriptContent } from './ai-client.js';
import { MODEL_MAX_SECONDS, createRender, creditRate, maxVoiceoverWords, pipelineConfig, resolutionName, sceneLengths, wordCount } from './pipeline.js';
import type { VideoModel } from '../generated/prisma/client.js';
import type { RenderQueue } from './queue.js';
import type { Storage } from './storage.js';

const text = (max: number) => z.string().trim().max(max);
const projectBody = z.object({
  businessName: text(100).min(2),
  businessType: text(100).min(2),
  offer: text(600).min(10),
  audience: text(300).default(''),
  callToAction: text(200).default(''),
  contact: text(80).default(''),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1F3A5F'),
  endCard: z.boolean().default(true),
  tone: text(60).default('friendly'),
  language: z.enum(['en', 'hi', 'mr']),
  targetSeconds: z.union([z.literal(15), z.literal(20), z.literal(25), z.literal(30)]),
  aspectRatio: z.enum(['9:16', '16:9']),
  assetIds: z.array(z.uuid()).max(3).default([]),
});
const scriptBody = z.object({
  style: text(1000).min(3),
  scenes: z.array(z.object({ visual: text(1500).min(3), voiceover: text(600), overlayText: text(80) })).min(1).max(6),
});
const renderBody = z.object({ resolution: z.enum(['720p', '1080p']) });

const IMAGE_TYPES = [
  { mime: 'image/jpeg', extension: 'jpg', matches: (b: Buffer) => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
  { mime: 'image/png', extension: 'png', matches: (b: Buffer) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
  {
    mime: 'image/webp',
    extension: 'webp',
    matches: (b: Buffer) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
];

@Controller()
@UseGuards(AuthGuard)
export class VideosController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AI) private readonly ai: AiClient,
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(QUEUE) private readonly queue: RenderQueue,
  ) {}

  @Get('videos/options')
  async options(@CurrentUser() { id }: Principal) {
    const config = await pipelineConfig(this.db);
    const current = await entitlement(this.db, id);
    return {
      enabled: config.enabled,
      maxResolution: current?.plan.maxResolution === '1080p' || !current ? '1080p' : '720p',
      creditsPerSecond: {
        '720p': creditRate(config, '720p'),
        '1080p': creditRate(config, '1080p'),
      },
    };
  }

  /** Body is the image itself (see the raw parser in app.ts). */
  @Post('assets')
  async upload(@CurrentUser() { id }: Principal, @Req() request: Request) {
    const body = request.body as unknown;
    const type = Buffer.isBuffer(body) ? IMAGE_TYPES.find((t) => t.matches(body)) : undefined;
    if (!type) throw new BadRequestException('Upload a JPG, PNG or WebP image up to 5 MB');
    if ((await this.db.asset.count({ where: { userId: id } })) >= 100) {
      throw new BadRequestException('Image limit reached');
    }
    const key = `assets/${id}/${randomUUID()}.${type.extension}`;
    await this.storage.put(key, body as Buffer, type.mime);
    const asset = await this.db.asset.create({
      data: { userId: id, r2Key: key, contentType: type.mime, sizeBytes: (body as Buffer).length },
    });
    return { id: asset.id };
  }

  @Get('projects')
  async list(@CurrentUser() { id }: Principal) {
    const projects = await this.db.videoProject.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, title: true, targetSeconds: true, language: true, createdAt: true },
    });
    return projects;
  }

  @Post('projects')
  async create(@CurrentUser() { id }: Principal, @Body(new Zod(projectBody)) body: z.infer<typeof projectBody>) {
    const { language, targetSeconds, aspectRatio, assetIds, ...brief } = body;
    const owned = await this.db.asset.count({ where: { id: { in: assetIds }, userId: id } });
    if (owned !== assetIds.length) throw new BadRequestException('Unknown image');
    const project = await this.db.videoProject.create({
      data: { userId: id, title: brief.businessName, brief, language, targetSeconds, aspectRatio, assetIds },
    });
    return { id: project.id };
  }

  @Get('projects/:id')
  async detail(@CurrentUser() { id: userId }: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const project = await this.owned(userId, id);
    const script = await this.latestScript(id);
    const renders = await this.db.renderJob.findMany({
      where: { script: { projectId: id } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: { clips: { select: { status: true } } },
    });
    return {
      id,
      title: project.title,
      language: project.language,
      aspectRatio: project.aspectRatio,
      targetSeconds: project.targetSeconds,
      script: script && {
        id: script.id,
        version: script.version,
        approved: script.approvedAt !== null,
        ...(script.scenes as unknown as ScriptContent),
      },
      renders: await Promise.all(
        renders.map(async (r) => ({
          id: r.id,
          scriptId: r.scriptId,
          resolution: resolutionName(r.resolution),
          status: r.status,
          creditCost: r.creditCost,
          clipsDone: r.clips.filter((c) => c.status === 'COMPLETED').length,
          clipsTotal: r.clips.length,
          createdAt: r.createdAt,
          // Provider messages are for admins; customers get a plain reason.
          message:
            r.status === 'BLOCKED'
              ? 'The content filter refused this script. Change the wording and try again.'
              : r.status === 'FAILED'
                ? 'This video could not be made. Your credits were returned.'
                : null,
          videoUrl: r.outputKey && (await this.storage.url(r.outputKey)),
          downloadUrl: r.outputKey && (await this.storage.url(r.outputKey, `video-${resolutionName(r.resolution)}.mp4`)),
        })),
      ),
    };
  }

  @Post('projects/:id/script')
  async generate(@CurrentUser() { id: userId }: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const project = await this.owned(userId, id);
    const config = await pipelineConfig(this.db);
    if (!config.enabled) throw new BadRequestException('Video generation is paused. Please try again later.');
    const recent = await this.db.script.count({
      where: { project: { userId }, createdAt: { gte: new Date(Date.now() - 86_400_000) } },
    });
    if (recent >= config.dailyScriptLimit) throw new BadRequestException('You have reached today’s script limit');

    let content: ScriptContent;
    try {
      content = await this.ai.script(
        project.brief as unknown as Brief,
        project.language,
        sceneLengths(project.targetSeconds, MODEL_MAX_SECONDS[config.videoModel]),
      );
    } catch (error) {
      if (error instanceof AiError && error.code === 'BLOCKED') {
        throw new BadRequestException('The content filter refused this brief. Please reword it.');
      }
      if (error instanceof AiError) throw new ServiceUnavailableException('Script writing is busy. Try again shortly.');
      throw error;
    }
    await this.saveVersion(id, content, config.videoModel);
    return { ok: true };
  }

  /** The customer's edits become a new, unapproved version. */
  @Put('projects/:id/script')
  async edit(
    @CurrentUser() { id: userId }: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(scriptBody)) body: z.infer<typeof scriptBody>,
  ) {
    const project = await this.owned(userId, id);
    const latest = await this.latestScript(id);
    if (!latest) throw new BadRequestException('Write the script first');
    // Edits keep the model the script was written for, so scene lengths stay valid.
    const lengths = sceneLengths(project.targetSeconds, MODEL_MAX_SECONDS[latest.videoModel]);
    if (body.scenes.length !== lengths.length) throw new BadRequestException(`This video has ${lengths.length} scenes`);
    body.scenes.forEach((scene, i) => {
      const limit = maxVoiceoverWords(lengths[i]!);
      if (wordCount(scene.voiceover) > limit) {
        throw new BadRequestException(`Scene ${i + 1}: the voiceover is too long for ${lengths[i]} seconds. Use ${limit} words or fewer.`);
      }
    });
    await this.saveVersion(
      id,
      { style: body.style, scenes: body.scenes.map((s, i) => ({ ...s, seconds: lengths[i]! })) },
      latest.videoModel,
    );
    return { ok: true };
  }

  @Post('projects/:id/script/approve')
  @HttpCode(200)
  async approve(@CurrentUser() { id: userId }: Principal, @Param('id', ParseUUIDPipe) id: string) {
    await this.owned(userId, id);
    const script = await this.latestScript(id);
    if (!script) throw new BadRequestException('Write the script first');
    await this.db.script.update({ where: { id: script.id }, data: { approvedAt: new Date() } });
    return { ok: true };
  }

  @Post('projects/:id/renders')
  async render(
    @CurrentUser() { id: userId }: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(renderBody)) body: z.infer<typeof renderBody>,
  ) {
    await this.owned(userId, id);
    const script = await this.latestScript(id);
    if (!script) throw new BadRequestException('Write the script first');
    const job = await createRender(this.db, userId, script.id, body.resolution);
    // If this fails the job stays QUEUED and the sweeper picks it up.
    await this.queue.enqueue(job.id).catch((error) => console.error(`could not queue ${job.id}`, error));
    return { id: job.id, creditCost: job.creditCost };
  }

  private async owned(userId: string, id: string) {
    const project = await this.db.videoProject.findFirst({ where: { id, userId } });
    if (!project) throw new NotFoundException('Video not found');
    return project;
  }

  private latestScript(projectId: string) {
    return this.db.script.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
  }

  private async saveVersion(projectId: string, content: ScriptContent, videoModel: VideoModel) {
    const latest = await this.latestScript(projectId);
    await this.db.script.create({
      data: { projectId, version: (latest?.version ?? 0) + 1, scenes: content as object, videoModel },
    });
  }
}
