// Daily expiry digest to Telegram.
//
// `collectDigest` (internal query) computes the digest JSON: lots with
// expiresAt ≤ today+3 grouped per point, plus an "in transit" line when
// shipments exist. `sendDigestNow` (internal action) sends it once per day
// (idempotency via settings.lastDigestDate).
//
// "Today" is computed in the action with the NOTIFY_TZ_OFFSET env (default
// +3) and passed in, because queries cannot read env vars. Calling
// collectDigest with {} computes today with the default +3 offset.

import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { action, mutation, query } from "./protected";

const DEFAULT_DIGEST_WINDOW_DAYS = 3;
const DEFAULT_TZ_OFFSET_HOURS = 3;

function clampWindowDays(raw: unknown): number {
  const num = typeof raw === "number" ? Math.round(raw) : NaN;
  if (!Number.isFinite(num)) return DEFAULT_DIGEST_WINDOW_DAYS;
  return Math.max(1, Math.min(30, num));
}

/** new Date(Date.now() + offset*3600_000), ISO YYYY-MM-DD slice. */
function todayWithOffset(offsetHours: number): string {
  return new Date(Date.now() + offsetHours * 3600_000)
    .toISOString()
    .slice(0, 10);
}

/** Add days to a YYYY-MM-DD date (UTC), returns YYYY-MM-DD. */
function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function plural(n: number, forms: [string, string, string]): string {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

interface DigestItem {
  name: string;
  qty: number;
}

interface PointDigest {
  name: string;
  today: DigestItem[];
  tomorrow: DigestItem[];
  soon: DigestItem[];
  expired: DigestItem[];
}

/** Aggregate qty by name, preserving first-seen order (index order). */
function aggregate(items: Array<{ name: string; qty: number }>): DigestItem[] {
  const byName = new Map<string, number>();
  for (const item of items) {
    byName.set(item.name, (byName.get(item.name) ?? 0) + item.qty);
  }
  return [...byName.entries()].map(([name, qty]) => ({ name, qty }));
}

function formatItems(items: DigestItem[]): string {
  return items.map((item) => `${item.name} ×${item.qty}`).join(", ");
}

function pointLine(point: PointDigest): string | null {
  const parts: string[] = [];
  if (point.today.length > 0) {
    parts.push(`истекает сегодня — ${formatItems(point.today)}`);
  }
  if (point.tomorrow.length > 0) {
    parts.push(`истекает завтра — ${formatItems(point.tomorrow)}`);
  }
  if (point.soon.length > 0) {
    parts.push(`позже — ${formatItems(point.soon)}`);
  }
  if (point.expired.length > 0) {
    parts.push(`просрочено: ${formatItems(point.expired)}`);
  }
  if (parts.length === 0) return null;
  return `${point.name}: ${parts.join("; ")}`;
}

export const collectDigest = internalQuery({
  args: {
    // Passed by sendDigestNow computed with NOTIFY_TZ_OFFSET; empty {} → +3.
    today: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const settings = await ctx.db.query("settings").collect();
    const windowDays = clampWindowDays(
      settings.find((entry) => entry.key === "digestWindowDays")?.value,
    );
    const lastDigestDate =
      settings.find((entry) => entry.key === "lastDigestDate")?.value ?? null;

    const today = args.today ?? todayWithOffset(DEFAULT_TZ_OFFSET_HOURS);
    const cutoff = addDays(today, windowDays);
    const tomorrow = addDays(today, 1);

    const points = await ctx.db.query("points").collect();
    const pointDigests: PointDigest[] = [];

    for (const point of points) {
      const lots = await ctx.db
        .query("lots")
        .withIndex("by_point_expires", (q) => q.eq("pointId", point._id))
        .filter((q) => q.lte(q.field("expiresAt"), cutoff))
        .collect();

      const todayItems: Array<{ name: string; qty: number }> = [];
      const tomorrowItems: Array<{ name: string; qty: number }> = [];
      const soonItems: Array<{ name: string; qty: number }> = [];
      const expiredItems: Array<{ name: string; qty: number }> = [];

      for (const lot of lots) {
        const item = { name: lot.name, qty: lot.qty };
        if (lot.expiresAt < today) expiredItems.push(item);
        else if (lot.expiresAt === today) todayItems.push(item);
        else if (lot.expiresAt === tomorrow) tomorrowItems.push(item);
        else soonItems.push(item);
      }

      pointDigests.push({
        name: point.name,
        today: aggregate(todayItems),
        tomorrow: aggregate(tomorrowItems),
        soon: aggregate(soonItems),
        expired: aggregate(expiredItems),
      });
    }

    const inTransit = await ctx.db
      .query("shipments")
      .withIndex("by_status", (q) => q.eq("status", "in_transit"))
      .collect();
    const inTransitCount = inTransit.length;
    // Зависшие «в пути»: товар невидим на обеих точках, пока никто не принял.
    const nowMs = Date.now();
    const staleInTransit = inTransit.filter(
      (shipment) => nowMs - shipment.createdAt > 2 * 86400000,
    );
    const staleDays = staleInTransit.map((shipment) =>
      Math.floor((nowMs - shipment.createdAt) / 86400000),
    );

    const lines = pointDigests
      .map(pointLine)
      .filter((line): line is string => line !== null);
    if (inTransit.length > 0) {
      lines.push(
        `в пути: ${inTransit.length} ${plural(inTransit.length, ["накладная", "накладных", "накладных"])}`,
      );
    }
    if (staleInTransit.length > 0) {
      lines.push(
        `⚠ в пути давно: ${staleInTransit.length} (${Math.max(...staleDays)} дн.) — проверить приёмку`,
      );
    }
    const text = lines.join("\n");

    return {
      today,
      cutoff,
      windowDays,
      text,
      isEmpty: text === "",
      inTransitCount,
      lastDigestDate:
        typeof lastDigestDate === "string" ? lastDigestDate : null,
      points: pointDigests,
    };
  },
});

export const getDigestSettings = query({
  args: {},
  handler: async (ctx) => {
    const settings = await ctx.db.query("settings").collect();
    const windowDays = clampWindowDays(
      settings.find((entry) => entry.key === "digestWindowDays")?.value,
    );
    const lastRaw = settings.find(
      (entry) => entry.key === "lastDigestDate",
    )?.value;
    return {
      windowDays,
      lastDigestDate: typeof lastRaw === "string" ? lastRaw : null,
    };
  },
});

export const updateDigestSettings = mutation({
  args: { windowDays: v.number() },
  handler: async (ctx, args) => {
    const clamped = clampWindowDays(args.windowDays);
    const all = await ctx.db.query("settings").collect();
    const existing = all.find((entry) => entry.key === "digestWindowDays");
    if (existing) {
      await ctx.db.patch(existing._id, { value: clamped });
    } else {
      await ctx.db.insert("settings", {
        key: "digestWindowDays",
        value: clamped,
      });
    }
    return { windowDays: clamped };
  },
});

export const writeSettings = internalMutation({
  args: { key: v.string(), value: v.any() },
  handler: async (ctx, args) => {
    const all = await ctx.db.query("settings").collect();
    const existing = all.find((entry) => entry.key === args.key);
    if (existing) {
      await ctx.db.patch(existing._id, { value: args.value });
      return existing._id;
    }
    return await ctx.db.insert("settings", {
      key: args.key,
      value: args.value,
    });
  },
});

interface DigestResult {
  today: string;
  cutoff: string;
  windowDays: number;
  text: string;
  isEmpty: boolean;
  inTransitCount: number;
  lastDigestDate: string | null;
  points: PointDigest[];
}

export const sendDigestNow = internalAction({
  args: {},
  returns: v.object({
    sent: v.boolean(),
    reason: v.union(
      v.literal("empty"),
      v.literal("already_sent"),
      v.literal("sent"),
    ),
    chars: v.optional(v.number()),
  }),
  handler: async (ctx) => {
    const rawOffset = process.env.NOTIFY_TZ_OFFSET?.trim();
    const parsedOffset = rawOffset ? Number(rawOffset) : NaN;
    const offsetHours = Number.isFinite(parsedOffset)
      ? parsedOffset
      : DEFAULT_TZ_OFFSET_HOURS;
    const today = todayWithOffset(offsetHours);

    const digest: DigestResult = await ctx.runQuery(
      internal.digest.collectDigest,
      {
        today,
      },
    );

    if (digest.isEmpty) {
      return { sent: false, reason: "empty" as const };
    }
    if (digest.lastDigestDate === today) {
      return { sent: false, reason: "already_sent" as const };
    }

    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
    if (!token || !chatId) {
      throw new ConvexError(
        "TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID не заданы в env Convex.",
      );
    }

    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: digest.text,
          disable_web_page_preview: true,
        }),
      },
    );
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      throw new ConvexError(
        `Telegram отклонил сообщение (HTTP ${response.status}): ${detail}`,
      );
    }

    await ctx.runMutation(internal.digest.writeSettings, {
      key: "lastDigestDate",
      value: today,
    });

    return { sent: true, reason: "sent" as const, chars: digest.text.length };
  },
});

/**
 * Manual test send from Settings UI: sends the live digest (or an all-clear
 * test message if nothing expires within `windowDays`) without tripping the
 * daily `lastDigestDate` guard.
 */
export const sendTestDigest = action({
  args: {},
  returns: v.object({
    sent: v.boolean(),
    isEmpty: v.boolean(),
    windowDays: v.number(),
  }),
  handler: async (ctx) => {
    const rawOffset = process.env.NOTIFY_TZ_OFFSET?.trim();
    const parsedOffset = rawOffset ? Number(rawOffset) : NaN;
    const offsetHours = Number.isFinite(parsedOffset)
      ? parsedOffset
      : DEFAULT_TZ_OFFSET_HOURS;
    const today = todayWithOffset(offsetHours);

    const digest: DigestResult = await ctx.runQuery(
      internal.digest.collectDigest,
      { today },
    );

    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
    if (!token || !chatId) {
      throw new ConvexError(
        "TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID не настроены на сервере.",
      );
    }

    const message = digest.isEmpty
      ? `✅ Age of Expires (тест): в ближайшие ${digest.windowDays} ${plural(digest.windowDays, ["день", "дня", "дней"])} истекающих товаров нет.`
      : `🧪 Тестовый дайджест (окно ${digest.windowDays} дн.):\n${digest.text}`;

    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          disable_web_page_preview: true,
        }),
      },
    );
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      throw new ConvexError(
        `Telegram отклонил сообщение (HTTP ${response.status}): ${detail}`,
      );
    }

    return {
      sent: true,
      isEmpty: digest.isEmpty,
      windowDays: digest.windowDays,
    };
  },
});
