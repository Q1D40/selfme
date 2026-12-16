import assert from "node:assert/strict";
import test from "node:test";
import {
  reviewTrip,
  tripFormat,
} from "../packages/engine/src/travel-evidence.ts";
import {
  hangzhouBrief,
  hangzhouPlan,
  hangzhouRevision,
} from "./fixtures/travel.ts";
import { travelSourceExample } from "./fixtures/travel-source-example.ts";
const inspect = (
  brief: unknown = hangzhouBrief,
  plan: unknown = hangzhouPlan,
) => reviewTrip(brief, plan, undefined, false, false);
test("booked amounts, family estimates, fixed boarding time and continuous breaks survive a localized change", () => {
  const first = inspect();
  assert.match(
    first.trip.costs[0],
    /已付 1,050.*已确认待付 360.*估算 90.*预计还需 450/,
  );
  assert.match(first.trip.markdown, /预约三人参观时段/);
  assert.match(first.trip.markdown, /延迟退房/);
  const next = reviewTrip(
    hangzhouBrief,
    hangzhouRevision,
    first.baseline,
    true,
    false,
  );
  assert.match(next.trip.costs[0], /预计还需 360/);
  assert.equal(next.trip.markdown.split("## 待预订").length, 1);
  assert.match(next.trip.changes.join(" "), /取消待办 预约三人参观时段/);
  assert.equal(next.trip.markdown.match(/午休/g)?.length, 3);
  assert.throws(
    () =>
      reviewTrip(
        hangzhouBrief,
        {
          ...hangzhouRevision,
          items: hangzhouRevision.items.filter((e) => e.id !== "lake"),
        },
        first.baseline,
        true,
        false,
      ),
    /超出约定时段/,
  );
  const booked = structuredClone(hangzhouBrief);
  booked.bookings[1].start = "2027-04-18T18:45+08:00";
  assert.throws(
    () => reviewTrip(booked, hangzhouRevision, first.baseline, true, false),
    /预订/,
  );
  assert.throws(
    () =>
      reviewTrip(
        hangzhouBrief,
        { ...hangzhouPlan, change: hangzhouRevision.change },
        first.baseline,
        true,
        false,
      ),
    /已关闭/,
  );
});
test("refuse an impossible return, broken breaks, collisions, and overspending before confirming the itinerary", () => {
  assert.throws(
    () =>
      inspect({
        ...hangzhouBrief,
        bookings: [
          { ...hangzhouBrief.bookings[0], bookingNote: "See the confirmation" },
        ],
      }),
    /brief\.bookings\.0.*未识别字段.*"bookingNote"/,
  );
  assert.throws(
    () =>
      reviewTrip(
        hangzhouBrief,
        { ...hangzhouPlan, routeNotes: [] },
        undefined,
        false,
        true,
      ),
    /plan \(unrecognized fields "routeNotes"\)/,
  );
  const late = {
    id: "late",
    kind: "free",
    title: "17:20 才离开酒店",
    place: "湖畔酒店",
    start: "2027-04-18T16:10+08:00",
    end: "2027-04-18T17:20+08:00",
  };
  assert.throws(
    () =>
      inspect(hangzhouBrief, {
        ...hangzhouPlan,
        items: [...hangzhouPlan.items, late],
      }),
    /余量不足.*40 \/ 90/,
  );
  assert.throws(
    () =>
      inspect(hangzhouBrief, {
        ...hangzhouPlan,
        items: hangzhouPlan.items.filter((e) => e.id !== "rest-16"),
      }),
    /完整休息时段/,
  );
  assert.throws(
    () =>
      inspect(hangzhouBrief, {
        ...hangzhouPlan,
        items: [
          ...hangzhouPlan.items,
          { ...hangzhouPlan.items[0], id: "extra" },
        ],
      }),
    /重叠/,
  );
  assert.throws(
    () =>
      inspect(
        { ...hangzhouBrief, limits: [{ currency: "CNY", amount: 1499 }] },
        hangzhouPlan,
      ),
    /超过预算/,
  );
  assert.throws(
    () =>
      inspect(
        {
          ...hangzhouBrief,
          bookings: [
            {
              ...hangzhouBrief.bookings[0],
              cost: { currency: "CNY", amount: 200, paid: 300 },
            },
          ],
        },
        hangzhouPlan,
      ),
    /已付金额/,
  );
  const unknown = inspect({ ...hangzhouBrief, legs: [], hours: [] });
  assert.ok(unknown.outstanding.some((v) => v.includes("开放及最晚入场")));
  assert.ok(unknown.outstanding.some((v) => v.includes("转场时间")));
  assert.throws(
    () => inspect(hangzhouBrief, { ...hangzhouPlan, items: [] }),
    /休息时段/,
  );
});
test("an explicit taxi leg uses the same journey time and buffer as a gap in the itinerary", () => {
  function taxi(start: string, end: string) {
    return inspect(hangzhouBrief, {
      ...hangzhouPlan,
      items: [
        ...hangzhouPlan.items,
        {
          id: "ride",
          kind: "transit",
          title: "去东站",
          place: "湖畔酒店",
          to: "杭州东站",
          start: "2027-04-18T" + start + "+08:00",
          end: "2027-04-18T" + end + "+08:00",
        },
      ],
    });
  }
  assert.throws(() => taxi("17:20", "17:25"), /路程时间不足/);
  assert.throws(() => taxi("16:40", "17:25"), /余量不足/);
  assert.match(taxi("16:30", "17:15").trip.markdown, /上一段机动 15 min/);
  const shortStay = structuredClone(hangzhouBrief);
  shortStay.bookings[0].end = "2027-04-18T12:00+08:00";
  assert.ok(
    inspect(shortStay).outstanding.some((line) =>
      line.includes("超出已订住宿时间"),
    ),
  );
});

test("London on an ordinary Wednesday: source dates, last admission, distinct currencies and time-zone offsets", () => {
  const gallery = "National Gallery",
    station = "Charing Cross",
    checkedOn = "2026-12-07";
  const brief = {
    ...tripFormat.brief,
    bookings: [{ ...tripFormat.brief.bookings[0], place: station }],
    hours: [
      {
        place: gallery,
        date: "2026-12-09",
        open: "10:00",
        close: "18:00",
        lastEntry: "17:45",
        source:
          "https://www.nationalgallery.org.uk/visiting/plan-your-visit/national-gallery-visual-story",
        checkedOn,
      },
    ],
    legs: [
      {
        from: gallery,
        to: station,
        minutes: 8,
        buffer: 5,
        source:
          "Route location: https://tfl.gov.uk/hub/stop/HUBCHX/ ; eight minutes is the traveler's estimate",
        checkedOn,
      },
    ],
  };
  const visit = {
    ...tripFormat.plan.items[0],
    place: gallery,
    cost: { currency: "EUR", amount: 3, estimate: true },
  };
  const run = (start: string, end: string) =>
    reviewTrip(
      brief,
      { ...tripFormat.plan, items: [{ ...visit, start, end }] },
      undefined,
      false,
      true,
    );
  const result = run("2026-12-09T18:20+01:00", "2026-12-09T18:50+01:00");
  assert.match(result.trip.markdown, /17:20–17:50/);
  assert.match(result.trip.markdown, /nationalgallery.org.uk/);
  assert.equal(result.trip.costs.length, 2);
  assert.equal(result.outstanding.length, 0);
  assert.throws(
    () => run("2026-12-09T17:50Z", "2026-12-09T17:55Z"),
    /last admission/,
  );
  assert.throws(
    () => run("2026-12-09T17:20Z", "2026-12-09T18:01Z"),
    /opening hours/,
  );
  assert.throws(
    () => inspect({ ...brief, zone: "Bad/Zone" }, tripFormat.plan),
    /时区/,
  );
});

test("nearby citations carry their dates, protect link targets and surface conflicting or unread sources", () => {
  const { brief, plan, revised, revisedBrief } = travelSourceExample();
  const first = inspect(brief, plan);
  const admission = first.trip.markdown
    .split("\n")
    .find((line) => line.includes("最晚入场 16:30"))!;
  assert.match(
    admission,
    /\]\(https:\/\/zjpc\.zjmuseum\.com\.cn\/museum\/\) · 2026-12-07/,
  );
  assert.match(first.trip.costs[0], /1,050.*360/);
  assert.ok(first.outstanding.some((v) => v.includes("临时公告")));
  const h = brief.hours[0];
  assert.throws(
    () =>
      inspect(
        { ...brief, hours: [{ ...h, url: "javascript:alert(1)" }] },
        plan,
      ),
    /格式/,
  );
  const conflicting = {
    ...h,
    source: "另一份公告",
    url: "https://museum.example/visiting",
    lastEntry: "15:00",
  };
  assert.throws(
    () => inspect({ ...brief, hours: [h, conflicting] }, plan),
    /有争议/,
  );
  const both = inspect(
    { ...brief, hours: [h, { ...conflicting, lastEntry: "16:00" }] },
    plan,
  );
  assert.ok(both.outstanding.some((v) => v.includes("需确认")));
  assert.ok(
    inspect({ ...brief, hours: [] }, plan).outstanding.some((v) =>
      v.includes("待查"),
    ),
  );
  const updated = reviewTrip(
    revisedBrief,
    revised,
    first.baseline,
    true,
    false,
  );
  assert.ok(!updated.outstanding.some((v) => v.includes("临时公告")));
  assert.deepEqual(updated.trip.costs, first.trip.costs);
});
