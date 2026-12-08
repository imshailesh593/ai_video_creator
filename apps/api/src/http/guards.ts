import {
  CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';

export interface Principal {
  id: string;
  role: 'CUSTOMER' | 'ADMIN';
  mfa: boolean;
}
type AuthedRequest = Request & { principal?: Principal };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Please sign in');
    request.principal = await this.auth.authenticate(token);
    return true;
  }
}

/** Use after AuthGuard. */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const { principal } = context.switchToHttp().getRequest<AuthedRequest>();
    if (principal?.role !== 'ADMIN' || !principal.mfa) throw new ForbiddenException('Admin access with 2FA required');
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<AuthedRequest>().principal!,
);
