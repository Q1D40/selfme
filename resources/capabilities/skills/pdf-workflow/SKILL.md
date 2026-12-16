---
name: pdf-workflow
description: "读取、生成与核对需要固定版式的 PDF。 处理 PDF 内容、表单或正式版式输出时。"
---

# PDF 阅读与制作

处理 PDF 内容、表单或正式版式输出时。

## 操作方法

1. 识别 PDF 是文本、扫描件、表单还是最终版式，确认需要保留的内容。
2. 选择解析、识别或生成工具，区分内容读取与视觉判断。
3. 制作或修改文档，处理中文字体、分页、裁切和图片。
4. 渲染检查页面，核对内容、文本提取与实际阅读效果。

## 实施要点

- 先分清文本页、扫描页、表单、批注和正文修改；OCR 与提取后的阅读顺序需要核对。
- 使用实际页面渲染检查中文、截断、表格与旋转，文本提取正确不能替代视觉检查。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [文档与演示制作指南](../../plugins/documents/references/production.md)
- [报告结构模板](../../plugins/documents/assets/report-outline.md)
- [演示分镜模板](../../plugins/documents/assets/storyboard.md)
- [文档页面渲染脚本](../../plugins/documents/scripts/render_document.py)

## 完成前核对

- 实际 PDF 文件能打开。
- 内容与页面视觉都经过相应检查。
- 识别不确定的部分没有被当作准确文字。

## 交付

PDF 产物、提取内容与页面检查。

## 使用示例

读取参考 PDF，制作含中文图表的可分享说明。

## 外部参考

- [Anthropic PDF 技能示例](https://github.com/anthropics/skills/tree/main/skills/pdf)：参考公开的 PDF 提取、制作和页面检查方法。
- [pypdf 文档](https://pypdf.readthedocs.io/en/stable/)：使用 pypdf 时核对页面、文本、表单和合并操作。
- [OCRmyPDF 扫描文档识别](https://ocrmypdf.readthedocs.io/en/latest/)：扫描 PDF 需要文字识别时查阅运行条件与限制。
