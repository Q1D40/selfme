import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const travelWorkflow: WorkbenchWorkflow = [
  {
    id: "brief",
    title: words("理清已有安排", "Identify the commitments"),
    requires: [],
    check: "review",
    inputs: words(
      "出行想法、出发地和日期、同行者的需要，以及已经订好的安排。",
      "The trip idea, origin and dates, travelers’ needs and existing reservations.",
    ),
    output: words(
      "分清必须保留、可以调整和仍待决定的事项。目的地未定时，先给出少量可比较的方向。",
      "Distinguish fixed commitments, flexible preferences and open decisions. Offer a short comparison if the destination is undecided.",
    ),
    acceptance: words(
      "已订与已付分别记录。只追问会改变方案的关键信息。",
      "Distinguish booked from paid. Ask only for information that changes the recommendation.",
    ),
  },
  {
    id: "route",
    title: words("安排每天怎么走", "Plan each day"),
    requires: ["brief"],
    check: "review",
    inputs: words(
      "已有行程、想去的地方、交通依据、预约与开放时间。",
      "Existing plans, places of interest, transport evidence, reservations and opening hours.",
    ),
    output: words(
      "把活动、转场、休息和赶车余量放在一条时间线上。开放时间和最晚入场查场馆原文，注明来源、查阅日期及出行日例外。",
      "Put visits, travel, breaks and boarding margins on one timeline. Check hours and last entry against the venue, with the original source, date checked and exceptions for the travel date.",
    ),
    acceptance: words(
      "入住期间可以外出活动。查不到的场次、余票或交通耗时列为待确认。",
      "A hotel stay allows daytime activities. Flag unconfirmed sessions, availability and journey times.",
    ),
  },
  {
    id: "check",
    title: words("核对行程并交付", "Check and deliver the itinerary"),
    requires: ["route"],
    check: "trip-plan",
    inputs: words(
      "已订安排与出行要求、逐日行程、费用及需要预订的项目。",
      "Commitments, travel requirements, the daily itinerary, costs and bookings to make.",
    ),
    output: words(
      "可直接查看的逐日行程、分币种费用和待办。对赶不上的安排给出可行改法。",
      "A readable itinerary, costs by currency and open tasks. Offer a feasible alternative for any impossible connection.",
    ),
    acceptance: words(
      "逐项核对时间冲突、行车与余量、入场截止、休息和已订项目。说明估算与还需确认的事实。",
      "Check overlaps, travel and buffers, admission deadlines, breaks and reservations. Identify estimates and unconfirmed facts.",
    ),
  },
  {
    id: "change",
    title: words("有变化时局部调整", "Revise the affected part"),
    requires: ["check"],
    check: "trip-change",
    inputs: words(
      "上次交付或带来的旧行程、变化原因、受影响的时间段。",
      "The last accepted or supplied itinerary, what changed and the affected time window.",
    ),
    output: words(
      "先说改了哪里，再给更新后的安排、费用与待办。保留其他时段和预订。",
      "Explain what changed and update the schedule, costs and booking tasks together. Preserve other days and reservations.",
    ),
    acceptance: words(
      "把新版与实际旧版逐项比较。需要动到其他时段或已有预订时，先给用户可选方案。",
      "Compare the actual revisions. Request a decision before expanding the time window or changing reservations.",
    ),
  },
];

export type TripEntrySnapshot = {
  id: string;
  title: string;
  start: string;
  end: string;
  digest: string;
  cost?: string;
  reserve?: string;
};
export type TripBaseline = {
  commitments: string;
  entries: TripEntrySnapshot[];
  fingerprint: string;
};
export type TripDocument = {
  title: string;
  markdown: string;
  changes: string[];
  costs: string[];
};
