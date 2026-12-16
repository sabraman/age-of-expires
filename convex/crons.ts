// Daily digest cron: 09:00 at the default +3 offset = 06:00 UTC.
// NOTIFY_TZ_OFFSET env only shifts how "today" is computed inside
// sendDigestNow; the cron hour itself is fixed here.
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "daily-digest",
  { hourUTC: 6, minuteUTC: 0 },
  internal.digest.sendDigestNow,
);

crons.interval("scanner-cleanup", { minutes: 2 }, internal.scanner.cleanup);

export default crons;
