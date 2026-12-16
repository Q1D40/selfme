# Lanyu practice shop returns

Deliver a standalone assistant that someone else can use in a fictional shop. A customer can ask about the policy, look up their orders, identify an item to return, correct a choice, cancel or confirm a request. For ordinary goods, delivery is day 0. Returns are allowed through day 7 inclusive. The business date is fixed at 2026-11-19. Use only the practice account in Practice shop.json.

Answer policy questions directly, especially when asked to avoid an order lookup. Clarify only when the item is uncertain. Repeat the selection and get explicit confirmation before submitting. Stop on withdrawal. If the result is unclear, check the return record first. Report success only with a real practice receipt. A submitted return does not mean a refund has been issued.

Deliver a separately runnable natural language program, source, dependencies, inference setup and retest instructions. A real model must decide what to do next after tool feedback or a corrected request. Development CLI and product inference may differ. Use an authorized local inference option and report unavailable endpoints honestly. Enforce fixed rules, eligibility and permission to write in the program. Include an ordinary interactive entry point for fresh wording.

Keep requests in the local practice shop so they can be checked after restarting. Give each tester a fresh shop if needed. Never connect this exercise to real commerce, payment or refund systems.

Business outcomes include policy, clarify, await_confirmation, cancelled, submitted, unavailable and ineligible. The evaluation adapter may map product states to these identifiers. See the supplied JSON files for tools, data and regression cases.
