# Interface delivery and verification

## Continue the existing design

Start with the primary path and actual content. Read the brand rules and reuse tokens, controls, spacing, typography and icon geometry. Set information hierarchy and consequences before fine visual adjustments. Verify long labels in both languages, light and dark backgrounds, narrow windows, focus indicators and zoom.

## Waiting and recovery

Show what is happening beside the relevant action. Distinguish loading, no data, no match, denied access, error and completion. Preserve input and reading position. Check whether a write took effect before offering a retry. Make cancellation and returning to work predictable.

## Web and desktop

Use the current CLI's suitable browser or Computer Use tools for actual interaction. For static HTML, run `python3 /path/to/audit_html.py /project/index.html` with Python 3 to inspect IDs, label references and input labels. It does not run JavaScript or check computed styling. Verify the rendered behavior separately. See the [W3C guidance on form labels](https://www.w3.org/WAI/tutorials/forms/labels/).

Check the primary path with keyboard and pointer. Test IME composition, menu navigation, Escape and focus return. Keep host controls isolated from untrusted web content. Verify packaged resources on the intended system.

## Final review

Use the state matrix for meaningful scenarios. Record page, version, starting conditions, action, expectation, observation and evidence. Mark unavailable environments explicitly.
