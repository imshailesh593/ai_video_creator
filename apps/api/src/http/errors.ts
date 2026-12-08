import { ArgumentsHost, BadRequestException, Catch, NotFoundException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { BillingError } from '../billing/billing.js';
import { InsufficientCredits } from '../credits/credits.js';
import { Prisma } from '../generated/prisma/client.js';
import { PayoutError } from '../payouts/payouts.js';
import { VideoError } from '../videos/pipeline.js';

/** Turns domain errors into 4xx responses; everything else stays a generic 500. */
@Catch()
export class ErrorFilter extends BaseExceptionFilter {
  override catch(error: unknown, host: ArgumentsHost) {
    if ([PayoutError, InsufficientCredits, VideoError, BillingError].some((kind) => error instanceof kind)) {
      return super.catch(new BadRequestException((error as Error).message), host);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return super.catch(new NotFoundException(), host);
    }
    return super.catch(error, host);
  }
}
