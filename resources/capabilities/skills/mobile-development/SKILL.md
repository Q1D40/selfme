---
name: mobile-development
description: "处理原生或跨平台移动应用的交互与实现。 项目目标包含移动端应用时。"
---

# 移动端开发

项目目标包含移动端应用时。

## 操作方法

1. 确认原生平台或跨平台框架、包结构和可用设备。
2. 复用现有导航和生命周期机制，实现业务与平台差异。
3. 检查安全区、键盘遮挡、权限拒绝、后台恢复和弱网。
4. 在模拟器或真机走通任务，分别说明实际设备和未覆盖范围。

## 实施要点

- 先确认实际原生或跨端框架、目标平台和包结构，再沿现有构建入口实施。
- 模拟器、真机权限、离线恢复、签名和安装分别检查；只验证一个平台就保留另一个平台的未知。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 目标平台和包归属清楚。
- 返回、恢复和未提交输入符合预期。
- 模拟器与真机的结果分别记录。

## 交付

移动端实现、构建入口与设备验证。

## 使用示例

为原生或跨平台应用核对输入、返回与离线恢复。

## 外部参考

- [Android 应用基础](https://developer.android.com/guide/components/fundamentals)：核对 Android 组件、进程和生命周期。
- [Xcode 模拟器与真机运行](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)：分别确认模拟器运行与真机安装条件。
- [uni-app 开发教程](https://uniapp.dcloud.net.cn/tutorial/)：在 uni-app 项目中检查跨端与平台差异。
