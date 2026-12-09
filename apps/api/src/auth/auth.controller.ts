import { Body, Controller, Headers, HttpCode, Inject, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { isProduction } from '../config.js';
import { AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { Zod } from '../http/validation.js';
import { AuthService, type Tokens } from './auth.service.js';

const email = z.email().max(200).transform((v) => v.toLowerCase());
const registerBody = z.object({
  email,
  name: z.string().trim().min(2).max(80),
  password: z.string().min(10).max(128),
  referralCode: z.string().trim().max(16).optional(),
});
const loginBody = z.object({ email, password: z.string().max(128), totp: z.string().max(6).optional() });
const forgotBody = z.object({ email });
const resetBody = z.object({ token: z.string().max(200), password: z.string().min(10).max(128) });
const verifyBody = z.object({ token: z.string().max(200) });
const refreshBody = z.object({ refreshToken: z.string().max(200).optional() });
const codeBody = z.object({ code: z.string().length(6) });

/**
 * Mobile sends no x-client header and receives the refresh token in the body.
 * Browsers send x-client and receive it only as an HttpOnly cookie.
 */
const cookieName = (client?: string) => (client === 'web' || client === 'admin' ? `rt_${client}` : null);

@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('register')
  async register(
    @Body(new Zod(registerBody)) body: z.infer<typeof registerBody>,
    @Headers('x-client') client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(await this.auth.register(body), client, response);
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new Zod(loginBody)) body: z.infer<typeof loginBody>,
    @Headers('x-client') client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(await this.auth.login(body.email, body.password, body.totp), client, response);
  }

  /** Answers the same whether or not the account exists. */
  @Post('forgot-password')
  @HttpCode(200)
  async forgot(@Body(new Zod(forgotBody)) body: z.infer<typeof forgotBody>) {
    await this.auth.requestPasswordReset(body.email);
    return { ok: true };
  }

  @Post('reset-password')
  @HttpCode(204)
  reset(@Body(new Zod(resetBody)) body: z.infer<typeof resetBody>) {
    return this.auth.resetPassword(body.token, body.password);
  }

  @Post('verify-email')
  @HttpCode(204)
  verify(@Body(new Zod(verifyBody)) body: z.infer<typeof verifyBody>) {
    return this.auth.verifyEmail(body.token);
  }

  @Post('resend-verification')
  @HttpCode(204)
  @UseGuards(AuthGuard)
  resend(@CurrentUser() user: Principal) {
    return this.auth.sendVerification(user.id);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body(new Zod(refreshBody)) body: z.infer<typeof refreshBody>,
    @Headers('x-client') client: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = this.readToken(body.refreshToken, client, request);
    if (!token) throw new UnauthorizedException('Please sign in');
    return this.deliver(await this.auth.refresh(token), client, response);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Body(new Zod(refreshBody)) body: z.infer<typeof refreshBody>,
    @Headers('x-client') client: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = this.readToken(body.refreshToken, client, request);
    if (token) await this.auth.logout(token);
    const name = cookieName(client);
    if (name) response.clearCookie(name);
  }

  @Post('2fa/setup')
  @UseGuards(AuthGuard)
  setup(@CurrentUser() user: Principal) {
    return this.auth.setupTotp(user.id);
  }

  @Post('2fa/confirm')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async confirm(
    @CurrentUser() user: Principal,
    @Body(new Zod(codeBody)) body: z.infer<typeof codeBody>,
    @Headers('x-client') client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(await this.auth.confirmTotp(user.id, body.code), client, response);
  }

  private readToken(fromBody: string | undefined, client: string | undefined, request: Request) {
    const name = cookieName(client);
    return name ? (request.cookies?.[name] as string | undefined) : fromBody;
  }

  private deliver<T extends Tokens>(tokens: T, client: string | undefined, response: Response) {
    const name = cookieName(client);
    if (!name) return tokens;
    const { refreshToken, ...rest } = tokens;
    response.cookie(name, refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: isProduction(),
      maxAge: (client === 'admin' ? 12 : 30 * 24) * 3_600_000,
    });
    return rest;
  }
}
