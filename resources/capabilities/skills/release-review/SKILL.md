---
name: release-review
description: "核对版本、构建、安装与变更说明。 准备交付安装包或正式发布时。"
---

# 发布检查

准备交付安装包或正式发布时。

## 操作方法

1. 明确交付目标、版本、系统和已有发布授权。
2. 构建实际产物，核对版本、资源和依赖完整性。
3. 从隔离安装位置启动，检查首次使用、重开和数据兼容。
4. 整理变更说明与检查边界，完成已授权的交付动作。

## 实施要点

- 区分构建、打包、签名、安装、更新与发布，检查实际将交付的产物。
- 文件校验可用同包 file_manifest.mjs；哈希一致不代表功能正确，生成安装包不等于已授权发布。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [体验与交付验证指南](../../plugins/quality-delivery/references/verification.md)
- [验证路径样例](../../plugins/quality-delivery/assets/checks.csv)
- [交付文件校验脚本](../../plugins/quality-delivery/scripts/file_manifest.mjs)

## 完成前核对

- 安装副本独立于开发环境。
- 未测试的平台和未发布状态清楚。
- 临时产物、旧资源与凭据没有混入交付。

## 交付

安装产物、变更说明与检查结果。

## 使用示例

核对 macOS 安装包的首次启动与 SQLite 恢复。

## 外部参考

- [Semantic Versioning 版本语义](https://semver.org/)：明确兼容变化与版本号的含义。
- [GitHub Releases 管理](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)：目标是 GitHub 时核对版本、附件与发布步骤。
- [Electron 应用打包与分发](https://www.electronjs.org/docs/latest/tutorial/application-distribution)：区分 Electron 的构建、打包、签名和分发。
