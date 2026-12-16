---
name: performance-review
description: "根据实际耗时和资源观察定位性能问题。 出现慢、卡顿、占用异常或吞吐不足时。"
---

# 性能诊断

出现慢、卡顿、占用异常或吞吐不足时。

## 操作方法

1. 记录具体慢点、输入规模、环境和可重复的测量方式。
2. 区分模型等待、网络、计算、磁盘和渲染耗时。
3. 基于测量修改瓶颈，保持已确认行为。
4. 用同样条件复测，说明收益、波动和未覆盖范围。

## 实施要点

- 固定输入与环境，分别测量冷启动、稳定状态和外部等待；保留测量方法。
- 先找到主要耗时或资源来源，再比较改动前后；不用减少动画假装执行变快。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [体验与交付验证指南](../../plugins/quality-delivery/references/verification.md)
- [验证路径样例](../../plugins/quality-delivery/assets/checks.csv)
- [交付文件校验脚本](../../plugins/quality-delivery/scripts/file_manifest.mjs)

## 完成前核对

- 结论有测量依据。
- 优化前后使用相同任务和规模。
- 内存、响应性与正确性共同核对。

## 交付

性能基线、瓶颈与复测结果。

## 使用示例

检查输入过程中列表重排和滚动抖动的原因。

## 外部参考

- [Chrome 性能分析](https://developer.chrome.com/docs/devtools/performance)：定位浏览器主线程、渲染与交互耗时。
- [Node.js 性能测量](https://nodejs.org/api/perf_hooks.html)：记录和比较 Node 执行耗时与事件循环指标。
