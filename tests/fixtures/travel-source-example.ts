// Inputs for reproducing the design preview from the supplied booking documents and the museum's public notice.
export function travelSourceExample(en = false) {
  const t = (zh: string, english: string) => (en ? english : zh);
  const date = (day: number) => "2027-04-" + day;
  const at = (day: number, hm: string) => date(day) + "T" + hm + "+08:00";
  const hotel = t("湖畔旅宿", "Lakeside Inn");
  const lake = t("西湖湖畔", "West Lake waterfront");
  const museum = t(
    "浙江省博物馆孤山馆区",
    "Zhejiang Provincial Museum, Gushan",
  );
  const station = t("杭州东站", "Hangzhou East Station");
  const checkedOn = "2026-12-07";
  const leg = (from: string, to: string, minutes: number) => ({
    from,
    to,
    minutes,
    buffer: 15,
    estimate: true,
    source: t("行程预留时间（估算）", "Planning allowance (estimate)"),
    checkedOn,
  });
  const slot = (
    id: string,
    kind: string,
    title: string,
    place: string,
    day: number,
    start: string,
    end: string,
  ) => ({ id, kind, title, place, start: at(day, start), end: at(day, end) });
  const brief = {
    type: "trip-brief/v1",
    first: date(16),
    last: date(18),
    zone: "Asia/Shanghai",
    bookings: [
      {
        id: "hotel",
        kind: "stay",
        title: hotel,
        place: hotel,
        start: at(16, "10:00"),
        end: at(18, "16:00"),
        cost: {
          currency: "CNY",
          amount: 960,
          paid: 600,
          source: "湖畔旅宿住宿确认单.pdf",
        },
      },
      {
        ...slot(
          "train",
          "fixed",
          t("返程列车", "Return train"),
          station,
          18,
          "18:00",
          "19:00",
        ),
        earlyMinutes: 30,
        cost: {
          currency: "CNY",
          amount: 450,
          paid: 450,
          source: "返程车票截图.png",
        },
      },
    ],
    rests: [{ from: "12:00", until: "16:00", minutes: 120, place: hotel }],
    hours: [
      {
        place: museum,
        date: date(17),
        open: "09:00",
        close: "17:00",
        lastEntry: "16:30",
        source: t(
          "浙江省博物馆参观预约 · 常规开放时间",
          "Zhejiang Provincial Museum · regular visiting hours",
        ),
        url: "https://zjpc.zjmuseum.com.cn/museum/",
        checkedOn,
      },
    ],
    legs: [
      leg(hotel, lake, 20),
      leg(lake, hotel, 20),
      leg(hotel, museum, 25),
      leg(museum, hotel, 25),
      leg(hotel, station, 55),
    ],
    pending: [
      t(
        "目前公布的是常规开放安排，出发前核对 4 月 17 日孤山馆区是否有临时公告。",
        "The museum currently lists regular hours. Check for Gushan notices specific to 17 April before departure.",
      ),
      t(
        "路程为估算。市内交通、餐饮及可能收费的特展未计入已确认费用。",
        "Travel times are estimates. Local transport, meals and any paid special exhibition are outside confirmed costs.",
      ),
    ],
  };
  const plan = {
    type: "trip-plan/v1",
    title: t("杭州三日家庭行程", "Three days in Hangzhou"),
    items: [
      slot(
        "walk",
        "free",
        t("沿西湖慢走", "Walk along West Lake"),
        lake,
        16,
        "10:45",
        "11:30",
      ),
      ...[16, 17, 18].map((d) =>
        slot(
          "rest-" + d,
          "rest",
          t("回旅宿午休", "Rest at the inn"),
          hotel,
          d,
          "12:30",
          "14:30",
        ),
      ),
      slot(
        "visit",
        "visit",
        t("参观孤山馆区", "Visit the Gushan museum"),
        museum,
        17,
        "15:15",
        "16:15",
      ),
      slot(
        "last-walk",
        "free",
        t("沿湖散步", "Lakeside stroll"),
        lake,
        18,
        "09:00",
        "10:30",
      ),
    ],
  };
  const revised = {
    ...plan,
    items: [
      ...plan.items.filter((x) => x.id !== "visit"),
      slot(
        "stay-in",
        "free",
        t("在旅宿自由安排", "Free time at the inn"),
        hotel,
        17,
        "15:15",
        "16:15",
      ),
    ],
    change: {
      start: at(17, "15:00"),
      end: at(17, "17:00"),
      reason: t(
        "家人收到第二天下午临时闭馆通知，改在旅宿休息。",
        "The family reports a closure that afternoon. Spend that time at the inn.",
      ),
      source: t("旅客补充的通知（演示）", "Traveler’s follow-up (example)"),
      closedPlaces: [museum],
    },
  };
  const revisedBrief = { ...brief, pending: brief.pending.slice(1) };
  return { brief, plan, revised, revisedBrief };
}
