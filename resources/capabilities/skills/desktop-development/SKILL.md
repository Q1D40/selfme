---
name: desktop-development
description: "处理桌面窗口、本机能力与跨平台边界。 开发 Electron 或其他桌面应用时。"
---

# 桌面应用开发

开发 Electron 或其他桌面应用时。

## 操作方法

1. 确认 Electron 或原生框架、进程边界、窗口和系统能力接入方式。
2. 限定界面桥接的数据与调用范围，真实权限交给相应系统处理。
3. 检查多窗口、焦点、菜单、文件选择与退出重开的生命周期。
4. 在可用目标系统上打包并实际启动安装副本，说明未覆盖的平台。

## 实施要点

- 明确主进程、预加载与渲染层的边界，可信侧校验 IPC 参数。
- 安装包需从真实入口验证；外部 CLI 读取的资源使用真实文件路径，不用 ASAR 虚拟路径代替。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 渲染界面没有超出预期的系统权限。
- 退出后自有进程和临时资源正确处理。
- 安装副本独立于开发目录运行。

## 交付

桌面实现、安装产物与系统验证记录。

## 使用示例

让本机 AI 工具的工作结果在隔离的桌面预览中打开。

## 外部参考

- [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)：核对隔离、IPC 和外部导航边界。
- [Tauri 进程间通信](https://v2.tauri.app/concept/inter-process-communication/)：在 Tauri 项目中核对命令、事件和信任边界。
- [Windows 应用设计指南](https://learn.microsoft.com/en-us/windows/apps/design/)：核对 Windows 应用的原生布局和交互约定。
