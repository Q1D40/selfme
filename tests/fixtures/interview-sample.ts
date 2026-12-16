import { interviewSamples } from "../../packages/contracts/src/professional-workbench-catalog.ts";
import type { InterviewManifest } from "../../packages/contracts/src/interview-workflow.ts";

export function interviewExampleManifest(): InterviewManifest {
  return {
    title: "城市漫步报名访谈分析",
    question: "第一次报名的人，为什么在付款前停下来？",
    conclusion:
      "先把取消规则与总价放在付款前能看见的位置。集合点也值得补上明确入口，尤其是要从地铁赶过来的用户。",
    language: "zh-CN",
    report: "城市漫步报名访谈分析.html",
    sources: interviewSamples.map(({ label }) => ({
      id: label.slice(0, 3).toLowerCase(),
      participant: label.slice(0, 3),
      file: label,
    })),
    themes: [
      {
        id: "cancellation",
        title: "取消规则找不到，或没有覆盖同行人的变动",
        finding:
          "担心工作安排或同行人变动时，参与者会在付款前寻找最晚什么时候能退、能退多少和能否只退一张。",
        scope:
          "主要出现在时间尚未确定、替别人下单，或付款前看不到取消规则的情形。",
        quotes: [
          {
            source: "p01",
            line: 3,
            stance: "support",
            quote: "付款键旁边没看到取消之后能退多少。",
          },
          {
            source: "p01",
            line: 5,
            stance: "support",
            quote: "还是找不到最晚什么时候能取消。",
          },
          {
            source: "p01",
            line: 7,
            stance: "support",
            quote: "如果付款前就能看到取消截止时间和能退的金额，我会当场付。",
          },
          {
            source: "p03",
            line: 3,
            stance: "support",
            quote: "得先知道当天改不了时间的话，还能不能退。",
          },
          {
            source: "p05",
            line: 3,
            stance: "support",
            quote: "怕有一位临时不能来，但页面没说能不能只退一张。",
          },
          {
            source: "p07",
            line: 3,
            stance: "counter",
            quote: "退款这件事没让我犹豫。",
          },
        ],
      },
      {
        id: "price",
        title: "总价和包含的服务需要讲清楚",
        finding:
          "有的人在确认页找不到加价的原因，有的人不知道门票是否包含在报价里。能看到费用明细时，仍有人顺利继续付款。",
        scope: "涉及服务费、多人购票和可选门票。不同人遇到的费用疑问并不相同。",
        quotes: [
          {
            source: "p02",
            line: 3,
            stance: "support",
            quote: "我不知道多出的十元是什么。",
          },
          {
            source: "p04",
            line: 3,
            stance: "support",
            quote: "我想知道是两张票各多少钱，还是另外加了什么费用。",
          },
          {
            source: "p08",
            line: 3,
            stance: "support",
            quote: "我不确定活动后面的展馆门票是不是还要再买",
          },
          {
            source: "p07",
            line: 5,
            stance: "counter",
            quote: "票价和服务费分开列了，总价跟我预期一样。",
          },
        ],
      },
      {
        id: "meeting",
        title: "只写广场名字时，用户难判断能否准时到",
        finding:
          "需要换乘或赶时间的参与者会另外查地铁出口、集合入口和步行距离。已有地图的页面能帮助他们直接判断。",
        scope: "首次到访集合点，并且需要自行估算出站后时间的情形。",
        quotes: [
          {
            source: "p03",
            line: 5,
            stance: "support",
            quote: "只看到写老街集合，没写哪个入口。",
          },
          {
            source: "p06",
            line: 3,
            stance: "support",
            quote: "集合点还是只写河边广场。我得查从地铁哪一口出来。",
          },
          {
            source: "p08",
            line: 5,
            stance: "counter",
            quote: "入口旁边有地图和地铁出口，我一看就知道怎么走。",
          },
        ],
      },
    ],
    followups: [
      "请从报名页走到付款前一步，告诉我你在哪里找到最晚可取消时间。",
      "不点付款，先说说你预计这一单总共多少钱、包含哪些东西，再和确认页核对。",
      "如果从你常坐的地铁线路出发，你会走到哪个出口，几点到集合点？",
    ],
    limitations: [
      "八份模拟访谈只用于体验分析流程。人数以本次引用到的受访者为范围，后续需要用真实任务和访谈复核。",
    ],
  };
}
