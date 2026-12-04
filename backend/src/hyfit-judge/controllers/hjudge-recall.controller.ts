import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { HjudgeCognitiveRecallService } from '../services/hjudge-cognitive-recall.service';
import { HjudgeKioskGuard, HjudgeKioskParam, type HjudgeKiosk } from '../hjudge-kiosk.guard';

/**
 * The HYFIT Recall app: the finish-line kiosk where an athlete scans their
 * wristband and taps back the wave's colours (migration 154).
 *
 * No staff sign-in. The tablet is set up by scanning the kiosk setup code on
 * the admin Recall screen, and sends that event's kiosk key with every request
 * (migration 155, `HjudgeKioskGuard`). The key decides the event; nothing in
 * the request can name another one. None of these routes ever returns the
 * sequence.
 */
@Controller('hyfit-judge/recall')
@UseGuards(HjudgeKioskGuard)
export class HjudgeRecallController {
  constructor(private readonly recall: HjudgeCognitiveRecallService) {}

  /** The app's check right after scanning: which event, and is the kiosk on. */
  @Get('kiosk')
  hello(@HjudgeKioskParam() kiosk: HjudgeKiosk) {
    return this.recall.kioskHello(kiosk.eventId);
  }

  @Get('athlete')
  athlete(@HjudgeKioskParam() kiosk: HjudgeKiosk, @Query('code') code?: string) {
    return this.recall.lookup(kiosk.eventId, String(code ?? ''));
  }

  @Post('submit')
  submit(
    @HjudgeKioskParam() kiosk: HjudgeKiosk,
    @Body()
    body: { code?: string; bib?: string; response?: unknown; operationId?: string; deviceLabel?: string },
  ) {
    return this.recall.submit(kiosk.eventId, body ?? {});
  }
}
