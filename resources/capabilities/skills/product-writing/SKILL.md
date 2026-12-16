---
name: product-writing
description: "整理页面内容、产品说明与交互文案。 需要向使用者准确解释功能或操作时。"
---

# 产品内容

需要向使用者准确解释功能或操作时。

## 操作方法

1. 确定用户在当前位置需要理解或完成什么。
2. 用准确动作与后果表达标题、状态、按钮和帮助。
3. 统一术语，删掉没有提供额外信息的说明。
4. 在真实界面检查长短、截断、中文英文与失败状态。

## 实施要点

- 字段说明填写什么，按钮说明要做什么，反馈说明实际结果与必要下一步。
- 沿同一对象统一名称与状态；不把内部接口名、营销判断或开发说明放进正常用户流程。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [文档与演示制作指南](../../plugins/documents/references/production.md)
- [报告结构模板](../../plugins/documents/assets/report-outline.md)
- [演示分镜模板](../../plugins/documents/assets/storyboard.md)
- [文档页面渲染脚本](../../plugins/documents/scripts/render_document.py)

## 完成前核对

- 按钮能说明实际动作。
- 状态不会暗示尚未发生的成功。
- 文案帮助使用，避免暴露无关内部机制。

## 交付

界面文案、产品说明与一致术语。

## 使用示例

区分打开成果、启动服务和刷新预览的按钮表达。

## 外部参考

- [Google 界面元素文案](https://developers.google.com/style/ui-elements)：准确描述按钮、菜单、标签和用户操作。
- [Microsoft 写作风格指南](https://learn.microsoft.com/en-us/style-guide/welcome/)：核对简明表达、术语和界面内容风格。
