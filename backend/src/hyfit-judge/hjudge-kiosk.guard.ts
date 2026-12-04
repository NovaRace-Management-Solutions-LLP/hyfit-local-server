import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { HjudgeDbService } from './hjudge-db.service';

/** The event a recall kiosk was set up for, from its kiosk key (migration 155). */
export interface HjudgeKiosk {
  eventId: string;
  keyId: string;
}

export const HJUDGE_KIOSK_HEADER = 'x-hyfit-kiosk-key';

const UNDEFINED_TABLE = '42P01';

/**
 * Lets the HYFIT Recall app in without a staff sign-in.
 *
 * The app is set up by scanning the kiosk setup code on the admin Recall
 * screen, which carries the event's kiosk key. Every recall request sends it
 * in `x-hyfit-kiosk-key`; this resolves it to the event and refuses anything
 * else. A replaced key is refused at once, so a lost tablet can be cut off
 * from the admin screen.
 */
@Injectable()
export class HjudgeKioskGuard implements CanActivate {
  private readonly logger = new Logger(HjudgeKioskGuard.name);

  constructor(private readonly db: HjudgeDbService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const presented = String(request.headers?.[HJUDGE_KIOSK_HEADER] ?? '').trim();
    if (!presented) {
      throw new UnauthorizedException(
        'This kiosk is not set up. Scan the kiosk setup code from the admin Recall screen.',
      );
    }

    let row: { id: string; event_id: string } | null;
    try {
      row = await this.db.q1<{ id: string; event_id: string }>(
        `SELECT k.id, k.event_id
           FROM recall_kiosk_keys k
           JOIN events e ON e.id = k.event_id
          WHERE k.kiosk_key = $1 AND k.revoked_at IS NULL AND k.deleted_at IS NULL`,
        [presented],
      );
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        throw new ServiceUnavailableException(
          'Kiosk setup needs migration 155 on this server. Apply backend/sql/155_hyfit_v2_recall_kiosk_keys.sql.',
        );
      }
      throw error;
    }
    if (!row) {
      throw new UnauthorizedException(
        "This kiosk's setup code has been replaced. Scan the new code from the admin Recall screen.",
      );
    }

    // Best-effort: shows on the admin screen when a kiosk last checked in.
    this.db
      .q(`UPDATE recall_kiosk_keys SET last_used_at = now() WHERE id = $1`, [row.id])
      .catch((error) => this.logger.warn(`Could not stamp kiosk key use: ${(error as Error).message}`));

    request.hjudgeKiosk = { eventId: row.event_id, keyId: row.id } satisfies HjudgeKiosk;
    return true;
  }
}

export const HjudgeKioskParam = createParamDecorator(
  (_data: unknown, context: ExecutionContext): HjudgeKiosk => context.switchToHttp().getRequest().hjudgeKiosk,
);
