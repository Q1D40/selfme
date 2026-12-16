---
name: skill-authoring
description: "Turn methods from completed work into importable, reusable skills. Use this to create or improve a reusable Agent Skill from actual work."
---

# Skill authoring

Use this to create or improve a reusable Agent Skill from actual work.

## Method

1. **Find reusable decisions.** Read the original task, confirmed corrections and available output. Prioritize judgments that change results, likely errors, exceptions and observable completion conditions. Later corrections supersede assumptions. Omit one-off data, paths, credentials and unauthorized material. Keep uncertain rules conditional.
2. **Write a standalone folder.** Supply `<skill-name>/SKILL.md` in the chosen or current directory. Set YAML `name` to the folder name with 1 to 64 lowercase ASCII letters, digits and single hyphens, starting and ending alphanumerically. Write a one-line `description` up to 1024 characters explaining purpose and applicability. Cover inputs, decisions, exceptions and completion in the body. Use relative links to useful `references/`, `assets/` or `scripts/` and check that each file is included. Run any helper on fresh input.
3. **Test outside the original chat.** Use independent material and a meaningful exception such as absent input, conflicting evidence or an action needing permission. In a fresh session give only the skill, task and test material when possible. Verify outcomes, files and boundaries. Revise and retry or specify what could only be checked locally.

For SelfMe, submit the name, purpose, instructions and actual files with `selfme_creation` for review and saving. Record the test input, observed outcome and remaining checks. For standalone delivery include the folder and supporting files. To add it manually, open Skills, add a skill, choose manual creation, start from a skill folder and save.

## Example

Turn a refund reconciliation procedure into a skill, then retest with different orders.

## References

- [Agent Skills specification](https://agentskills.io/specification)
