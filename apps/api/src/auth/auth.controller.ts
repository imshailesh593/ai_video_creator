import { Body, Controller, Headers, HttpCode, Inject, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { isProduction } from '../config.js';
import { AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { Zod } from '../http/validation.js';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { AuthService, type Tokens } from './auth.service.js';
import { WebAuthnService } from './webauthn.js';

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
// The browser builds these; the library checks every field, so only the outline is checked here.
const keyResponse = z.object({ id: z.string().max(1400), rawId: z.string().max(1400), type: z.literal('public-key'), response: z.looseObject({}) }).loose();
const keyLoginOptionsBody = z.object({ email, password: z.string().max(128) });
const keyLoginVerifyBody = z.object({ challengeId: z.uuid(), response: keyResponse });
const keyAddBody = z.object({ challengeId: z.uuid(), response: keyResponse, name: z.string().trim().min(1).max(40) });

/**
 * Mobile sends no x-client header and receives the refresh token in the body.
 * Browsers send x-client and receive it only as an HttpOnly cookie.
 */
const cookieName = (client?: string) => (client === 'web' || client === 'admin' ? `rt_${client}` : null);

@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(WebAuthnService) private readonly webauthn: WebAuthnService,
  ) {}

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

  /** Security key sign-in, step 1: the password, then a challenge for the key to sign. */
  @Post('webauthn/login/options')
  @HttpCode(200)
  keyLoginOptions(@Body(new Zod(keyLoginOptionsBody)) body: z.infer<typeof keyLoginOptionsBody>) {
    return this.webauthn.loginOptions(body.email, body.password);
  }

  @Post('webauthn/login/verify')
  @HttpCode(200)
  async keyLoginVerify(
    @Body(new Zod(keyLoginVerifyBody)) body: z.infer<typeof keyLoginVerifyBody>,
    @Headers('x-client') client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const tokens = await this.webauthn.loginVerify({ challengeId: body.challengeId, response: body.response as unknown as AuthenticationResponseJSON });
    return this.deliver(tokens, client, response);
  }

  @Post('webauthn/register/options')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  keyRegisterOptions(@CurrentUser() user: Principal) {
    return this.webauthn.registrationOptions(user);
  }

  @Post('webauthn/register/verify')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async keyRegisterVerify(
    @CurrentUser() user: Principal,
    @Body(new Zod(keyAddBody)) body: z.infer<typeof keyAddBody>,
    @Headers('x-client') client: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.webauthn.registrationVerify(user, {
      challengeId: body.challengeId, response: body.response as unknown as RegistrationResponseJSON, name: body.name,
    });
    return 'accessToken' in result ? this.deliver(result, client, response) : result;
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
