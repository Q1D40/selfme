---
name: office-documents
description: "制作和修改 Word 等可交付文档。 交付目标是正式文档而非代码时。"
---

# 文档制作

交付目标是正式文档而非代码时。

## 操作方法

1. 确认 DOCX 等目标格式、模板、受众和可编辑要求。
2. 组织标题、正文、表格、目录与页眉页脚，复用实际样式。
3. 使用可用文档工具生成或编辑，处理中文字体与分页。
4. 实际渲染核对每页，保留可编辑原件与最终交付。

## 实施要点

- 修改 DOCX 保留现有样式、节、表格和审阅结构；复杂修订使用确实支持的工具。
- 使用真实标题样式和本机中文字体；制作后渲染逐页核对，再检查可编辑原件。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [文档与演示制作指南](../../plugins/documents/references/production.md)
- [报告结构模板](../../plugins/documents/assets/report-outline.md)
- [演示分镜模板](../../plugins/documents/assets/storyboard.md)
- [文档页面渲染脚本](../../plugins/documents/scripts/render_document.py)

## 完成前核对

- 文件能打开并保持可编辑结构。
- 没有截断、错页、字体缺失或表格溢出。
- 正式内容与原始资料一致。

## 交付

可编辑文档与渲染核对结果。

## 使用示例

制作中文产品说明，检查目录、表格与页码。

## 外部参考

- [Anthropic Word 技能示例](https://github.com/anthropics/skills/tree/main/skills/docx)：参考公开的 Word 制作与检查方法。
- [python-docx 文档](https://python-docx.readthedocs.io/en/latest/)：使用 python-docx 时核对段落、样式和表格接口。
- [LibreOffice 命令行参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)：核对本机无界面转换与独立配置目录。
