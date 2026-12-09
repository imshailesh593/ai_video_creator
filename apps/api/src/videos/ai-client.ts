import { Agent, fetch } from 'undici';

export type AiErrorCode = 'BLOCKED' | 'REJECTED' | 'QUOTA' | 'TRANSIENT';

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface Brief {
  businessName: string;
  businessType: string;
  offer: string;
  audience: string;
  callToAction: string;
  tone: string;
  // For the closing card. Projects made before it existed have none of these.
  contact?: string;
  brandColor?: string;
  endCard?: boolean;
}

export interface EndCard {
  title: string;
  tagline: string;
  contact: string;
  color: string;
}

export interface ScriptContent {
  style: string;
  scenes: { visual: string; voiceover: string; overlayText: string; seconds: number }[];
}

export type VideoModelName = 'veo' | 'omni';

export interface ClipInput {
  model: VideoModelName;
  style: string;
  visual: string;
  language: string;
  seconds: number;
  resolution: string;
  aspectRatio: string;
  referenceKeys: string[];
  outputKey: string;
}

export interface StitchInput {
  clips: { key: string; overlayText: string; voiceover: string }[];
  language: string;
  endCard: EndCard | null;
  resolution: string;
  aspectRatio: string;
  outputKey: string;
}

export interface AiClient {
  script(brief: Brief, language: string, sceneSeconds: number[]): Promise<ScriptContent>;
  clip(input: ClipInput): Promise<{ providerRef: string | null }>;
  stitch(input: StitchInput): Promise<void>;
  /** Asks the service whether it is up. Optional so test doubles need not have it. */
  health?(): Promise<{ provider: string }>;
}

/** Talks to the Python service. */
export class HttpAiClient implements AiClient {
  // Video generation can outlast fetch's default 5-minute header timeout.
  private readonly dispatcher = new Agent({ headersTimeout: 25 * 60_000, bodyTimeout: 25 * 60_000 });

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  async script(brief: Brief, language: string, sceneSeconds: number[]): Promise<ScriptContent> {
    const body = await this.post<{ style: string; scenes: { visual: string; voiceover: string; overlay_text: string }[] }>(
      '/v1/script',
      {
        brief: {
          business_name: brief.businessName,
          business_type: brief.businessType,
          offer: brief.offer,
          audience: brief.audience,
          call_to_action: brief.callToAction,
          tone: brief.tone,
        },
        language,
        scene_seconds: sceneSeconds,
      },
    );
    return {
      style: body.style,
      scenes: body.scenes.map((s, i) => ({
        visual: s.visual,
        voiceover: s.voiceover,
        overlayText: s.overlay_text,
        seconds: sceneSeconds[i]!,
      })),
    };
  }

  async clip(input: ClipInput) {
    const body = await this.post<{ provider_ref: string | null }>('/v1/clips', {
      model: input.model,
      style: input.style,
      visual: input.visual,
      language: input.language,
      seconds: input.seconds,
      resolution: input.resolution,
      aspect_ratio: input.aspectRatio,
      reference_keys: input.referenceKeys,
      output_key: input.outputKey,
    });
    return { providerRef: body.provider_ref };
  }

  async stitch(input: StitchInput) {
    await this.post('/v1/stitch', {
      language: input.language,
      end_card: input.endCard,
      clips: input.clips.map((c) => ({ key: c.key, overlay_text: c.overlayText, voiceover: c.voiceover })),
      resolution: input.resolution,
      aspect_ratio: input.aspectRatio,
      output_key: input.outputKey,
    });
  }

  async health() {
    let response;
    try {
      response = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(4000) });
    } catch (error) {
      throw new Error(`AI service unreachable: ${(error as Error).message}`);
    }
    if (!response.ok) throw new Error(`AI service returned ${response.status}`);
    return (await response.json()) as { provider: string };
  }

  private async post<T>(path: string, body: object): Promise<T> {
    let response;
    try {
      response = await fetch(this.baseUrl + path, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        dispatcher: this.dispatcher,
      });
    } catch (error) {
      throw new AiError('TRANSIENT', `AI service unreachable: ${(error as Error).message}`);
    }
    if (response.ok) return (await response.json()) as T;

    const detail = ((await response.json().catch(() => null)) as { detail?: { code?: string; message?: string } } | null)
      ?.detail;
    const known = ['BLOCKED', 'REJECTED', 'QUOTA'] as const;
    const code = known.find((c) => c === detail?.code) ?? 'TRANSIENT';
    throw new AiError(code, detail?.message ?? `AI service returned ${response.status}`);
  }
}
