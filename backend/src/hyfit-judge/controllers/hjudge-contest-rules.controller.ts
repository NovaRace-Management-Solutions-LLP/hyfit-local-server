import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common';
import { HjudgeContestRulesService } from '../services/hjudge-contest-rules.service';
import { HjudgeUserParam } from '../hjudge-user.decorator';
import type { HjudgeUser } from '../hjudge-auth.guard';
import { HjudgeAuthGuard } from '../hjudge-auth.guard';
import { HjudgeRolesGuard, HJUDGE_ROLES_KEY } from '../hjudge-roles.guard';

/**
 * The tablets' read of the completion criteria.
 *
 * One route, and it returns the WHOLE catalogue for the event rather than the
 * criteria for one athlete. That is deliberate: the app caches this document to
 * the device and resolves the age band itself, so a judge at station 3 with no
 * wifi still sees "30 reps" — which is the state the old hardcoded arrays were
 * always right about and the one a per-athlete endpoint would get wrong.
 *
 * Its own controller rather than a route on the judge one because check-in
 * staff read it too: the counter shows an athlete what they are about to race,
 * and a judge session is not the only session that needs the answer.
 */
@Controller('hyfit-judge/contest-rules')
@UseGuards(HjudgeAuthGuard, HjudgeRolesGuard)
export class HjudgeContestRulesController {
  constructor(private readonly contestRules: HjudgeContestRulesService) {}

  @Get()
  @SetMetadata(HJUDGE_ROLES_KEY, [
    'super_admin',
    'event_admin',
    'judge',
    'checkin',
    'readonly',
  ])
  list(@HjudgeUserParam() user: HjudgeUser) {
    return this.contestRules.listForDevice(user.eventId!);
  }
}
