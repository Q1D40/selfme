// Normalized inputs to the independent checker for the fictional bundled family trip.
const at = (n: number, hm: string) => "2027-04-" + n + "T" + hm + "+08:00";
const proof = {
  source: "杭州三日游出行资料 · 三人合计，示例估算",
  checkedOn: "2027-04-12",
};
const leg = (from: string, to: string, n: number, buffer: number) => ({
  from,
  to,
  minutes: n,
  buffer,
  ...proof,
});
const activity = (
  id: string,
  kind: string,
  title: string,
  place: string,
  date: number,
  from: string,
  to: string,
) => ({ id, kind, title, place, start: at(date, from), end: at(date, to) });
const rests = [16, 17, 18].map((d) =>
  activity("rest-" + d, "rest", "午休", "湖畔酒店", d, "13:00", "15:00"),
);

export const hangzhouBrief = {
  type: "trip-brief/v1",
  first: "2027-04-16",
  last: "2027-04-18",
  zone: "Asia/Shanghai",
  bookings: [
    {
      id: "hotel",
      kind: "stay",
      title: "湖畔酒店（含延迟退房）",
      place: "湖畔酒店",
      start: at(16, "10:00"),
      end: at(18, "16:00"),
      cost: { currency: "CNY", amount: 960, paid: 600 },
    },
    {
      id: "train",
      kind: "fixed",
      title: "返程列车",
      place: "杭州东站",
      start: at(18, "18:00"),
      end: at(18, "19:00"),
      earlyMinutes: 30,
      cost: { currency: "CNY", amount: 450, paid: 450 },
    },
  ],
  rests: [{ from: "13:00", until: "16:00", minutes: 120, place: "湖畔酒店" }],
  hours: [
    {
      place: "湖滨展馆",
      date: "2027-04-17",
      open: "09:00",
      close: "17:00",
      lastEntry: "16:15",
      ...proof,
    },
  ],
  legs: [
    leg("湖滨步道", "湖畔酒店", 15, 10),
    leg("湖畔酒店", "湖滨步道", 15, 10),
    leg("湖畔酒店", "湖滨展馆", 15, 10),
    leg("湖滨展馆", "湖畔酒店", 15, 10),
    leg("湖畔酒店", "附近街区", 15, 10),
    leg("附近街区", "湖畔酒店", 15, 10),
    leg("湖畔酒店", "杭州东站", 45, 15),
  ],
  pending: ["出发前确认去杭州东站的路况。餐费由家庭另计。"],
};
export const hangzhouPlan = {
  type: "trip-plan/v1",
  title: "杭州三日家庭行程",
  items: [
    activity("meet", "free", "酒店会合", "湖畔酒店", 16, "10:00", "10:15"),
    activity("lake", "free", "湖滨慢走", "湖滨步道", 16, "10:45", "11:45"),
    ...rests,
    {
      ...activity(
        "exhibit",
        "visit",
        "湖滨展馆看展",
        "湖滨展馆",
        17,
        "15:30",
        "16:30",
      ),
      cost: { currency: "CNY", amount: 90, estimate: true },
      reserve: "预约三人参观时段",
    },
    activity(
      "reading",
      "free",
      "酒店早餐后自由活动",
      "湖畔酒店",
      18,
      "08:45",
      "09:00",
    ),
    activity(
      "streets",
      "free",
      "附近街区慢走",
      "附近街区",
      18,
      "09:30",
      "11:15",
    ),
  ],
};
export const hangzhouRevision = {
  ...hangzhouPlan,
  items: [
    ...hangzhouPlan.items.filter((e) => e.id !== "exhibit"),
    activity("lounge", "free", "酒店阅读角", "湖畔酒店", 17, "15:30", "16:30"),
  ],
  change: {
    start: at(17, "15:00"),
    end: at(17, "17:00"),
    reason: "第二天下午展馆临时闭馆，改在酒店阅读角休息。",
    source: "家庭收到的闭馆通知（示例）",
    closedPlaces: ["湖滨展馆"],
  },
};
