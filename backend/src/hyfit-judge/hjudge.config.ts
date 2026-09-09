import { createHash } from 'crypto';

const env = (k: string, fallback: string): string => {
  const v = process.env[k];
  return v === undefined || v === '' ? fallback : v;
};

/**
 * A stable identity for THIS server install, stamped onto every race receipt.
 *
 * WHY IT EXISTS. A judging tablet is pointed at a bare address — `192.168.1.20`
 * from the settings sheet, or the `hyfit.novarace.in` fallback compiled in. On
 * a different wifi that same address is a different machine, and a race handed
 * to it is a race written into somebody else's event. The tablet cannot tell
 * the two apart from the HTTP response alone: both answer 200. So the server
 * says who it is, the tablet remembers who it was talking to, and a receipt
 * from the wrong one is not a delivery.
 *
 * Derived, not random: it has to survive a restart, or every tablet in the hall
 * would treat the morning's reboot as a server swap. `HYFIT_SERVER_ID` sets it
 * explicitly where an operator wants a readable name; otherwise it is a hash of
 * the two things that are already per-install and never change during an
 * event — the session secret and the database this server writes to. The secret
 * is hashed, never exposed: this value goes out to every tablet.
 */
const deriveServerId = (secret: string, database: string): string =>
  createHash('sha256').update(`${secret}::${database}`).digest('hex').slice(0, 16);

export const hjudgeConfig = {
  sessionCookieName: 'hyfit_session',
  // Check-in signs in on its own. A counter and a judging tablet are different
  // jobs done by different people, and often on the same borrowed device — one
  // cookie meant whoever signed in last silently ended the other's shift.
  checkinCookieName: 'hyfit_checkin_session',
  // Who may open a counter. A judge PIN is refused here rather than accepted
  // into a session that 403s on every call the counter makes.
  checkinRoles: ['super_admin', 'event_admin', 'checkin'] as const,
  sessionSecret: env('HJUDGE_SESSION_SECRET', 'hjudge-dev-secret-change-me'),
  sessionMaxAgeHours: 12,

  /** See `deriveServerId`. Sent on every race receipt so a tablet can tell
   *  this server apart from whatever else answers on the same address. */
  serverId:
    env('HYFIT_SERVER_ID', '') ||
    deriveServerId(
      env('HJUDGE_SESSION_SECRET', 'hjudge-dev-secret-change-me'),
      env('DB_NAME', 'novarace'),
    ),

  isProd: process.env.NODE_ENV === 'production',
};
