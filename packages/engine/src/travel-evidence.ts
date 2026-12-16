import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  TripBaseline,
  TripDocument,
  TripEntrySnapshot,
} from "../../contracts/src/travel-workflow.ts";
import { workflowFile } from "./workflow-evidence.ts";

const name = z.string().trim().min(1).max(240);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const instant = z.union([
  z.iso.datetime({ offset: true, precision: -1 }),
  z.iso.datetime({ offset: true }),
]);
const day = z.iso.date();
const minutes = z.number().int().min(0).max(2880);
const originalURL = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password;
});
const proof = {
  source: z.string().trim().min(1).max(1500),
  checkedOn: day,
  url: originalURL.optional(),
};
type Citation = { source?: string; checkedOn?: string; url?: string };
const money = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/),
    amount: z.number().finite().nonnegative().max(1e9),
    paid: z.number().finite().nonnegative().optional(),
    estimate: z.boolean().optional(),
    source: proof.source.optional(),
    checkedOn: day.optional(),
    url: originalURL.optional(),
  })
  .strict()
  .refine(
    (c) => !c.url || Boolean(c.source && c.checkedOn),
    "A public price needs its source and lookup date.",
  );
const slot = {
  id: name,
  title: name,
  place: name,
  start: instant,
  end: instant,
  to: name.optional(),
  cost: money.optional(),
};
const booking = z
  .object({
    ...slot,
    kind: z.enum(["stay", "fixed"]),
    earlyMinutes: minutes.optional(),
  })
  .strict();
const item = z
  .object({
    ...slot,
    kind: z.enum(["visit", "rest", "free", "transit"]),
    reserve: name.optional(),
  })
  .strict();
const briefSchema = z
  .object({
    type: z.literal("trip-brief/v1"),
    first: day,
    last: day,
    zone: name,
    bookings: z.array(booking).max(160),
    rests: z
      .array(
        z
          .object({
            from: clock,
            until: clock,
            minutes: minutes.positive(),
            place: name.optional(),
            dates: z.array(day).max(120).optional(),
          })
          .strict(),
      )
      .max(16),
    hours: z
      .array(
        z
          .object({
            place: name,
            date: day,
            zone: name.optional(),
            open: clock.optional(),
            close: clock.optional(),
            lastEntry: clock.optional(),
            closed: z.boolean().optional(),
            ...proof,
          })
          .strict(),
      )
      .max(1200),
    legs: z
      .array(
        z
          .object({
            from: name,
            to: name,
            minutes: minutes.positive(),
            buffer: minutes.optional(),
            estimate: z.boolean().optional(),
            ...proof,
          })
          .strict(),
      )
      .max(720),
    limits: z
      .array(
        z
          .object({
            currency: z.string().regex(/^[A-Z]{3}$/),
            amount: z.number().nonnegative(),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    pending: z.array(name).max(80).optional(),
  })
  .strict();
const planSchema = z
  .object({
    type: z.literal("trip-plan/v1"),
    title: name,
    items: z.array(item).max(600),
    change: z
      .object({
        start: instant,
        end: instant,
        reason: name,
        source: name,
        closedPlaces: z.array(name).max(40).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
type Brief = z.infer<typeof briefSchema>;
type Plan = z.infer<typeof planSchema>;
type Entry = z.infer<typeof item> | z.infer<typeof booking>;
type Words = (zh: string, en: string) => string;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ts = (value: string) => Date.parse(value);
const span = (start: string, end: string) => (ts(end) - ts(start)) / 60_000;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const esc = (value: string) =>
  value.replace(/[\r\n]+/g, " ").replace(/([\\`*_\[\]<>|])/g, "\\$1");
function sourceURL(p: Citation) {
  const value = p.url ?? p.source;
  if (!value || !/^https?:\/\/[^\s]+$/i.test(value)) return undefined;
  return originalURL.safeParse(value).success ? new URL(value).href : undefined;
}
function citation(p: Citation): string {
  if (!p.source) return "";
  const label = esc(p.source);
  const href = sourceURL(p)?.replaceAll("(", "%28").replaceAll(")", "%29");
  return (
    (href ? "[" + label + "](" + href + ")" : label) +
    (p.checkedOn ? " · " + p.checkedOn : "")
  );
}
function localClock(zone: string, t: Words) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw Error(
      t(
        "出行时区无效，请提供 IANA 时区名称。",
        "Use a valid IANA trip time zone.",
      ),
    );
  }
  return (iso: string) => format.format(ts(iso)).replace(",", "");
}
function calendar(first: string, last: string, t: Words) {
  const length = Math.round((ts(last) - ts(first)) / 86400000) + 1;
  if (length < 1 || length > 120)
    throw Error(
      t(
        "请核对行程的起止日期，单份核对支持 1 至 120 天。",
        "Check the date range. One review covers 1–120 days.",
      ),
    );
  return Array.from({ length }, (_, i) =>
    new Date(ts(first) + i * 86400000).toISOString().slice(0, 10),
  );
}
const overlap = (
  a: { start: string; end: string },
  b: { start: string; end: string },
) => ts(a.start) < ts(b.end) && ts(b.start) < ts(a.end);
function snapshot(brief: Brief, plan: Plan): TripBaseline {
  const entries = plan.items
    .map(({ id, title, start, end, ...rest }) => ({
      id,
      title,
      start,
      end,
      cost: rest.cost && rest.cost.currency + " " + rest.cost.amount,
      reserve: rest.reserve,
      digest: hash([title, start, end, rest]),
    }))
    .sort((a, b) => cmp(a.id, b.id));
  const commitments = hash([
    brief.first,
    brief.last,
    brief.zone,
    [...brief.bookings].sort((a, b) => cmp(a.id, b.id)),
    brief.rests,
    brief.limits ?? [],
  ]);
  return { commitments, entries, fingerprint: hash([commitments, entries]) };
}

export const tripFormat = {
  instructions:
    "Save UTF-8 JSON in the current project. The two ordered files are the independent brief from supplied or sourced facts and the proposed plan. Bookings are fixed and appear automatically. A hotel stay does not occupy every hour. Preserve existing IDs. Read the previous plan from its recorded file to revise. For a revision use a new plan filename, plus change; if no delivery exists, pass [brief, originalPlan, revisedPlan]. Scope a one-off change to change only. Read public originals before citing them. Include url, source and checkedOn on public hours, transfers and prices. Separate confirmed bookings from estimates. Put unpublished date exceptions, unavailable terms and conflicting facts into pending; ordinary hours do not confirm a future special opening. When separate time zones are involved, give ISO offsets and state the display zone. Costs are for the entire party. Use an activity with kind transit for reserved travel only if it is not already in bookings. Return the human-readable itinerary to the traveler.",
  brief: {
    type: "trip-brief/v1",
    first: "2026-12-09",
    last: "2026-12-09",
    zone: "Europe/London",
    bookings: [
      {
        id: "return",
        kind: "fixed",
        title: "Reserved departure",
        place: "Station",
        start: "2026-12-09T18:30+00:00",
        end: "2026-12-09T18:45+00:00",
        earlyMinutes: 15,
        cost: { currency: "GBP", amount: 15, paid: 15 },
      },
    ],
    rests: [],
    hours: [
      {
        place: "Gallery",
        date: "2026-12-09",
        open: "10:00",
        close: "18:00",
        lastEntry: "17:45",
        source: "Venue visitor guide",
        checkedOn: "2026-12-07",
      },
    ],
    legs: [
      {
        from: "Gallery",
        to: "Station",
        minutes: 8,
        buffer: 5,
        source: "Traveler’s walking estimate",
        checkedOn: "2026-12-07",
      },
    ],
  },
  plan: {
    type: "trip-plan/v1",
    title: "Gallery afternoon",
    items: [
      {
        id: "gallery",
        kind: "visit",
        title: "Collection",
        place: "Gallery",
        start: "2026-12-09T17:20+00:00",
        end: "2026-12-09T17:50+00:00",
        cost: { currency: "GBP", amount: 0 },
        reserve: "Check timed entry",
      },
    ],
  },
  fields: {
    bookingKind:
      "{id,title,place,start,end,kind:'stay'|'fixed',to?,earlyMinutes?,cost?}. earlyMinutes is the boarding margin. Record the booking document in the brief stage evidence; cost.source can identify its price.",
    itemKind:
      "visit | rest | free | transit. For transit use place (origin) and to (destination). Optional cost and reserve (booking to make). Use free only for genuinely unrestricted activities.",
    rest: "{from:'13:00',until:'16:00',minutes:120,place?,dates?:['YYYY-MM-DD']}. Without dates it applies daily.",
    hours:
      "Either {place,date,open,close,lastEntry?,zone?,source,checkedOn,url?} or {place,date,closed:true,zone?,source,checkedOn,url?}. Use venue-local time. Multiple intervals may describe split hours.",
    legs: "{from,to,minutes,buffer?,estimate?,source,checkedOn,url?}. Mark estimated journey times estimate:true and identify their basis.",
    pending:
      "Optional brief.pending is a list of missing facts, exclusions and checks before departure.",
    limits: "Optional [{currency,amount}]. Use only for an explicit cap.",
    cost: "{currency,amount,paid?,estimate?,source?,checkedOn?,url?}; ISO currency, unpaid estimates separate from confirmed costs.",
    change:
      "{start,end,reason,source,closedPlaces?:['Gallery']}. Keep original IDs of retained activities. No invented bookings, admission cutoffs, costs or travel times.",
  },
};
function changesSince(
  before: TripBaseline,
  after: TripBaseline,
  change: NonNullable<Plan["change"]>,
  t: Words,
) {
  if (before.commitments !== after.commitments)
    throw Error(
      t(
        "日期、预订、休息要求或预算已改变。请先与出行者确认新的约束，再建立新版行程。",
        "Dates, bookings, breaks or budget changed. Confirm the new commitments before starting a new plan.",
      ),
    );
  if (ts(change.end) <= ts(change.start))
    throw Error(t("变更时段无效。", "The change window is invalid."));
  const previous = new Map(before.entries.map((e) => [e.id, e])),
    next = new Map(after.entries.map((e) => [e.id, e]));
  const changes: string[] = [];
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const old = previous.get(id),
      current = next.get(id);
    if (old?.digest === current?.digest) continue;
    for (const entry of [old, current].filter(
      (e): e is TripEntrySnapshot => !!e,
    )) {
      if (ts(entry.start) < ts(change.start) || ts(entry.end) > ts(change.end))
        throw Error(
          t(
            "变更超出约定时段，请确认是否扩大范围",
            "A change falls outside the agreed window. Confirm a wider scope",
          ) +
            " · " +
            entry.title,
        );
    }
    let label = !old
      ? t("新增", "Added") + " · " + current!.title
      : !current
        ? t("移除", "Removed") + " · " + old.title
        : t("调整", "Updated") +
          " · " +
          old.title +
          (old.title !== current.title ? " → " + current.title : "");
    if (
      old &&
      current &&
      (old.start !== current.start || old.end !== current.end)
    )
      label +=
        " · " +
        old.start.slice(11, 16) +
        "–" +
        old.end.slice(11, 16) +
        " → " +
        current.start.slice(11, 16) +
        "–" +
        current.end.slice(11, 16);
    if (old?.cost !== current?.cost)
      label += " · " + (old?.cost ?? "—") + " → " + (current?.cost ?? "—");
    if (old?.reserve !== current?.reserve)
      label +=
        " · " +
        [
          old?.reserve && t("取消待办 ", "Remove booking task ") + old.reserve,
          current?.reserve &&
            t("新增待办 ", "Add booking task ") + current.reserve,
        ]
          .filter(Boolean)
          .join(" / ");
    changes.push(label);
  }
  return changes;
}
function budget(
  entries: Entry[],
  limits: Brief["limits"],
  t: Words,
  en: boolean,
) {
  const sums = new Map<
    string,
    { paid: number; due: number; estimate: number; unit: number }
  >();
  for (const e of entries) {
    if (!e.cost) continue;
    const { currency, amount, paid = 0, estimate = false } = e.cost;
    const digits =
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2;
    const unit = 10 ** digits;
    if (
      paid > amount ||
      (estimate && paid > 0) ||
      [paid, amount].some(
        (n) => Math.abs(n * unit - Math.round(n * unit)) > 1e-5,
      )
    )
      throw Error(
        t(
          "请核对金额、已付金额及币种精度",
          "Check the amount, payment and currency precision",
        ) +
          " · " +
          e.title,
      );
    const sum = sums.get(currency) ?? { paid: 0, due: 0, estimate: 0, unit };
    sum.paid += Math.round(paid * unit);
    if (estimate) sum.estimate += Math.round(amount * unit);
    else sum.due += Math.round(amount * unit) - Math.round(paid * unit);
    sums.set(currency, sum);
  }
  for (const cap of limits ?? []) {
    const s = sums.get(cap.currency);
    if (s && (s.paid + s.due + s.estimate) / s.unit > cap.amount)
      throw Error(
        t("已列费用超过预算", "Listed costs exceed the budget") +
          " · " +
          cap.currency +
          " " +
          cap.amount,
      );
  }
  return [...sums]
    .sort(([a], [b]) => cmp(a, b))
    .map(([currency, s]) => {
      const n = (minor: number) =>
        (minor / s.unit).toLocaleString(en ? "en" : "zh-CN", {
          maximumFractionDigits: Math.log10(s.unit),
        });
      return (
        currency +
        " · " +
        t("已付 ", "Paid ") +
        n(s.paid) +
        " · " +
        t("已确认待付 ", "Confirmed due ") +
        n(s.due) +
        " · " +
        t("估算 ", "Estimated ") +
        n(s.estimate) +
        " · " +
        t("预计还需 ", "Remaining estimate ") +
        n(s.due + s.estimate)
      );
    });
}
export function reviewTrip(
  briefValue: unknown,
  planValue: unknown,
  previous: TripBaseline | undefined,
  changeRequired: boolean,
  en: boolean,
) {
  const t: Words = (zh, english) => (en ? english : zh);
  const parse = <S extends z.ZodType>(
    schema: S,
    v: unknown,
    document: string,
  ): z.output<S> => {
    const result = schema.safeParse(v);
    if (!result.success)
      throw Error(
        t(
          "行程资料格式有误，按 trip_format 核对字段",
          "Trip data does not match trip_format",
        ) +
          " · " +
          result.error.issues
            .slice(0, 4)
            .map((issue) => {
              const field = [document, ...issue.path].join(".");
              if (issue.code !== "unrecognized_keys")
                return field + " (" + issue.code + ")";
              const keys = issue.keys
                .slice(0, 6)
                .map((key) => JSON.stringify(key.slice(0, 60)))
                .join(", ");
              return (
                field +
                " (" +
                t("未识别字段", "unrecognized fields") +
                " " +
                keys +
                ")"
              );
            })
            .join(", "),
      );
    return result.data;
  };
  const brief = parse(briefSchema, briefValue, "brief"),
    plan = parse(planSchema, planValue, "plan");
  const time = localClock(brief.zone, t),
    days = calendar(brief.first, brief.last, t);
  const all: Entry[] = [...brief.bookings, ...plan.items];
  if (!all.length)
    throw Error(
      t("行程还没有具体安排。", "There are no scheduled activities yet."),
    );
  const ids = new Set<string>(),
    pending = new Set(brief.pending ?? []),
    sources = new Set<string>(),
    transfers = new Map<string, string>(),
    admissions = new Map<string, string>(),
    references = new Map<string, Set<string>>();
  function cite(id: string, p: Citation) {
    if (!sourceURL(p)) return;
    const refs = references.get(id) ?? new Set<string>();
    refs.add(citation(p));
    references.set(id, refs);
  }
  const venueClocks = new Map<string, ReturnType<typeof localClock>>([
    [brief.zone, time],
  ]);
  for (const e of all) {
    if (ids.has(e.id) || span(e.start, e.end) <= 0)
      throw Error(
        t(
          "安排标识重复或结束时间过早",
          "Duplicate activity ID or invalid interval",
        ) +
          " · " +
          e.title,
      );
    ids.add(e.id);
    if (e.cost?.source) {
      sources.add(citation(e.cost));
      cite(e.id, e.cost);
    }
    if (
      time(e.start).slice(0, 10) < brief.first ||
      time(e.end).slice(0, 10) > brief.last
    )
      throw Error(
        t("安排超出出行日期", "Activity outside the trip dates") +
          " · " +
          e.title,
      );
  }
  for (const v of brief.hours) {
    if (v.zone && !venueClocks.has(v.zone))
      venueClocks.set(v.zone, localClock(v.zone, t));
    if (
      !v.closed &&
      (!v.open ||
        !v.close ||
        v.open >= v.close ||
        (v.lastEntry && (v.lastEntry < v.open || v.lastEntry > v.close)))
    )
      throw Error(
        t("开放时段或最晚入场有误", "Invalid opening hours or last admission") +
          " · " +
          v.place,
      );
  }
  const timeline = all
    .filter((e) => e.kind !== "stay")
    .sort((a, b) => ts(a.start) - ts(b.start));
  if (!timeline.length)
    throw Error(
      t(
        "只有住宿资料，还没有可核对的逐日安排。",
        "Only accommodation is present. Supply a daily plan to check.",
      ),
    );
  const evidence = (p: Citation) => sources.add(citation(p));
  const onwardMargins = new Map<string, number>();
  for (const [i, e] of timeline.entries()) {
    const d = time(e.start).slice(0, 10),
      prev = timeline[i - 1];
    if (prev && span(prev.end, e.start) < 0)
      throw Error(
        t("安排时间重叠", "Overlapping activities") +
          " · " +
          prev.title +
          " / " +
          e.title,
      );
    if (plan.change?.closedPlaces?.includes(e.place) && overlap(e, plan.change))
      throw Error(
        t("变更时段内地点已关闭", "Venue closed during the change") +
          " · " +
          e.title,
      );
    if (e.kind === "transit" && !e.to)
      throw Error(
        t("转场需要写明目的地", "Supply the destination for this transfer") +
          " · " +
          e.title,
      );
    if (e.kind !== "fixed" && e.to && e.to !== e.place) {
      const travel = brief.legs.find(
        (l) => l.from === e.place && l.to === e.to,
      );
      if (travel) {
        evidence(travel);
        cite(e.id, travel);
        const duration = span(e.start, e.end);
        if (duration < travel.minutes)
          throw Error(
            t("安排的路程时间不足", "Transfer duration is too short") +
              " · " +
              e.title +
              " · " +
              duration +
              " / " +
              travel.minutes +
              " min",
          );
        onwardMargins.set(
          e.id,
          Math.max(0, travel.minutes + (travel.buffer ?? 0) - duration),
        );
      } else
        pending.add(
          t("转场时间待核对", "Check travel time") +
            " · " +
            e.place +
            " → " +
            e.to,
        );
    }
    if (e.kind === "rest") {
      const hotels = brief.bookings.filter(
        (b) => b.kind === "stay" && b.place === e.place,
      );
      if (
        hotels.length &&
        !hotels.some(
          (b) => ts(b.start) <= ts(e.start) && ts(e.end) <= ts(b.end),
        )
      )
        pending.add(
          t(
            "休息时段超出已订住宿时间，需确认场地能否使用",
            "Confirm access to the rest area outside the booked stay",
          ) +
            " · " +
            d +
            " · " +
            e.place,
        );
    }
    if (e.kind === "visit") {
      const venueTime = (zone?: string) => venueClocks.get(zone ?? brief.zone)!;
      const windows = brief.hours.filter(
        (h) =>
          h.place === e.place &&
          h.date === venueTime(h.zone)(e.start).slice(0, 10),
      );
      if (!windows.length)
        pending.add(
          t(
            "开放及最晚入场时间待查",
            "Check opening hours and last admission",
          ) +
            " · " +
            e.place +
            " · " +
            d,
        );
      else {
        windows.forEach(evidence);
        const valid = windows.filter((h) => {
          const start = venueTime(h.zone)(e.start),
            end = venueTime(h.zone)(e.end);
          return (
            !h.closed &&
            end.slice(0, 10) === h.date &&
            start.slice(11) >= h.open! &&
            start.slice(11) < h.close! &&
            end.slice(11) <= h.close! &&
            (!h.lastEntry || start.slice(11) <= h.lastEntry)
          );
        });
        if (!valid.length || windows.some((h) => h.closed))
          throw Error(
            t(
              "闭馆、入场截止或开放时段冲突",
              "Closure, last admission or opening hours conflict",
            ) +
              " · " +
              e.title,
          );
        const conflicting = windows.filter(
          (a) =>
            !a.closed &&
            windows.some(
              (b) =>
                !b.closed &&
                (a.url ?? a.source) !== (b.url ?? b.source) &&
                a.open! < b.close! &&
                b.open! < a.close! &&
                (a.open !== b.open ||
                  a.close !== b.close ||
                  (a.lastEntry && b.lastEntry && a.lastEntry !== b.lastEntry)),
            ),
        );
        if (conflicting.length) {
          pending.add(
            t(
              "来源公布的开放或入场时间不同，需确认",
              "Sources disagree on opening or admission times",
            ) +
              " · " +
              e.place +
              " · " +
              d,
          );
          conflicting.forEach((h) => cite(e.id, h));
          if (conflicting.some((h) => !valid.includes(h)))
            throw Error(
              t(
                "该安排依赖有争议的开放或入场时间",
                "This visit depends on disputed opening or admission times",
              ) +
                " · " +
                e.title,
            );
        }
        if (valid.every((h) => !h.lastEntry))
          pending.add(
            t("最晚入场待确认", "Confirm last admission") + " · " + e.place,
          );
        const h = valid.find((h) => h.lastEntry) ?? valid[0];
        cite(e.id, h);
        admissions.set(
          e.id,
          conflicting.length
            ? t(
                "开放时间来源有分歧，到访前需确认",
                "Published hours differ; confirm before visiting",
              )
            : t("开放 ", "Open ") +
                h.open +
                "–" +
                h.close +
                (h.lastEntry
                  ? " · " + t("最晚入场 ", "last entry ") + h.lastEntry
                  : "") +
                (h.zone && h.zone !== brief.zone ? " · " + h.zone : ""),
        );
      }
    }
    if (!prev) continue;
    const from = prev.to ?? prev.place,
      early = e.kind === "fixed" ? (e.earlyMinutes ?? 0) : 0,
      available = span(prev.end, e.start);
    const leg =
      from !== e.place
        ? brief.legs.find((l) => l.from === from && l.to === e.place)
        : undefined;
    if (from !== e.place && !leg)
      pending.add(
        t("转场时间待核对", "Check travel time") +
          " · " +
          from +
          " → " +
          e.place,
      );
    if (leg) {
      evidence(leg);
      cite(e.id, leg);
    }
    const carriedBuffer = onwardMargins.get(prev.id) ?? 0;
    const needed =
      (leg?.minutes ?? 0) + (leg?.buffer ?? 0) + early + carriedBuffer;
    if (available < needed)
      throw Error(
        t("转场或出发余量不足", "Insufficient travel or departure margin") +
          " · " +
          prev.title +
          " → " +
          e.title +
          " · " +
          available +
          " / " +
          needed +
          " min",
      );
    if (leg || early || carriedBuffer)
      transfers.set(
        e.id,
        [
          from + " → " + e.place,
          leg &&
            (leg.estimate
              ? t("路程估算 ", "estimated travel ")
              : t("路上 ", "travel ")) +
              leg.minutes +
              " min",
          leg?.buffer && t("机动 ", "buffer ") + leg.buffer + " min",
          carriedBuffer &&
            t("上一段机动 ", "previous transfer buffer ") +
              carriedBuffer +
              " min",
          early && t("提前到达 ", "arrive early ") + early + " min",
        ]
          .filter(Boolean)
          .join(" · "),
      );
  }
  for (const rest of brief.rests) {
    if (rest.until <= rest.from || rest.dates?.some((d) => !days.includes(d)))
      throw Error(
        t("请核对休息时段和日期。", "Check the break window and dates."),
      );
    for (const d of rest.dates ?? days) {
      const wall = (hm: string) =>
        Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
      if (
        !timeline.some(
          (e) =>
            e.kind === "rest" &&
            (!rest.place || e.place === rest.place) &&
            time(e.start).startsWith(d) &&
            time(e.end).startsWith(d) &&
            Math.min(wall(time(e.end).slice(11)), wall(rest.until)) -
              Math.max(wall(time(e.start).slice(11)), wall(rest.from)) >=
              rest.minutes &&
            span(e.start, e.end) >= rest.minutes,
        )
      )
        throw Error(
          t(
            "未保留约定的完整休息时段",
            "Required continuous break is missing",
          ) +
            " · " +
            d +
            " · " +
            rest.minutes +
            " min",
        );
    }
  }
  const next = snapshot(brief, plan);
  if (changeRequired && (!previous || !plan.change))
    throw Error(
      t(
        "局部调整需要上次行程、变更原因和时段。",
        "A revision needs a previous itinerary, reason and change window.",
      ),
    );
  const changes = changeRequired
    ? changesSince(previous!, next, plan.change!, t)
    : [];
  if (plan.change) sources.add(esc(plan.change.source));
  const costs = budget(all, brief.limits, t, en);
  const tasks = plan.items
    .filter((e) => e.reserve)
    .map((e) => e.title + " · " + e.reserve);
  const formattedSection = (heading: string, lines: string[]) =>
    lines.length
      ? "\n## " +
        heading +
        "\n\n" +
        lines.map((line) => "- " + line).join("\n") +
        "\n"
      : "";
  const section = (heading: string, lines: string[]) =>
    formattedSection(heading, lines.map(esc));
  let markdown =
    "# " +
    esc(plan.title) +
    "\n\n" +
    brief.first +
    " — " +
    brief.last +
    " · " +
    brief.zone +
    "\n";
  if (changeRequired)
    markdown += section(t("这次改动", "What changed"), [
      plan.change!.reason,
      ...(changes.length
        ? changes
        : [t("安排无需变更", "No scheduled activities needed changing")]),
    ]);
  markdown += section(
    t("已订安排", "Reservations"),
    brief.bookings.map(
      (b) =>
        b.title + " · " + b.place + " · " + time(b.start) + " – " + time(b.end),
    ),
  );
  for (const d of days) {
    const lines = timeline
      .filter((e) => time(e.start).startsWith(d))
      .map(
        (e) =>
          esc(
            [
              time(e.start).slice(11) +
                "–" +
                (time(e.end).startsWith(d)
                  ? time(e.end).slice(11)
                  : time(e.end)) +
                "  " +
                e.title,
              e.place,
              admissions.get(e.id),
              transfers.get(e.id),
            ]
              .filter(Boolean)
              .join(" · "),
          ) +
          [...(references.get(e.id) ?? [])].map((ref) => " · " + ref).join(""),
      );
    markdown += formattedSection(
      d,
      lines.length ? lines : [t("自由安排", "Open day")],
    );
  }
  const costSources = all.flatMap((e) =>
    e.cost?.source
      ? [
          esc(
            e.title +
              " · " +
              e.cost.currency +
              " " +
              e.cost.amount +
              (e.cost.estimate ? t("（估算）", " (estimate)") : ""),
          ) +
            " · " +
            citation(e.cost),
        ]
      : [],
  );
  markdown +=
    formattedSection(t("已列费用", "Listed costs"), [
      ...(costs.length ? costs : [t("尚无费用依据", "Costs not supplied")]).map(
        esc,
      ),
      ...costSources,
    ]) +
    section(t("待预订", "Bookings to make"), tasks) +
    section(t("待确认", "To confirm"), [...pending]) +
    formattedSection(t("来源与查证日期", "Sources and dates checked"), [
      ...sources,
    ]);
  const trip: TripDocument = { title: plan.title, markdown, changes, costs };
  return {
    baseline: next,
    trip,
    outstanding: [...pending],
    verified:
      t(
        "已核对逐日安排、预订、休息与费用",
        "Schedule, reservations, breaks and costs checked",
      ) +
      " · " +
      days.length +
      t(" 天", " days"),
  };
}
export async function verifyTravelEvidence(
  cwd: string,
  files: string[],
  last: TripBaseline | undefined,
  change: boolean,
  en: boolean,
) {
  if (files.length !== 2 && !(change && files.length === 3))
    throw Error(
      en
        ? "Provide the brief and plan. An independent change also needs the previous plan."
        : "请提供出行要求与行程两个文件。单独接手一次变更时，还需提供调整前的行程。",
    );
  const sources = await Promise.all(files.map((f) => workflowFile(cwd, f)));
  if (new Set(sources.map((f) => f.evidence.path)).size !== files.length)
    throw Error(
      en
        ? "Evidence files must be distinct."
        : "出行要求和各版行程需要分别提供。",
    );
  const data = sources.map((f) => {
    try {
      if (f.data.length > 512 * 1024) throw Error();
      return JSON.parse(f.data.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw Error(
        (en
          ? "Provide trip JSON up to 512 KB"
          : "请提供不超过 512 KB 的行程 JSON") +
          " · " +
          f.evidence.path,
      );
    }
  });
  let baseline = last;
  if (data.length === 3) {
    const brief = briefSchema.safeParse(data[0]),
      old = planSchema.safeParse(data[1]);
    if (
      !brief.success ||
      !old.success ||
      new Set(old.data.items.map((e) => e.id)).size !== old.data.items.length
    )
      throw Error(
        en
          ? "Cannot identify the supplied original itinerary."
          : "无法辨识提供的旧行程。",
      );
    baseline ??= snapshot(brief.data, old.data);
  }
  const result = reviewTrip(data[0], data.at(-1), baseline, change, en);
  return { ...result, files: sources.map((f) => f.evidence) };
}
