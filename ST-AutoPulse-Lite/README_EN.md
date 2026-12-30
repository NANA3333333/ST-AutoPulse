# ST-AutoPulse Lite 2.0.3

This patch retains numeric selections for review. Reselect characters manually. Jealousy requires `generateRaw` and sends only the original card persona and instruction. Lite has no independent API or server queue.

[中文](README.md) · English

The frontend-only edition requires no Server Plugin. It works well where server plugins cannot be installed, but its timer stops when the browser tab is closed, suspended, or frozen.

## Features and boundaries

- Timed proactive messages for the currently open **private character chat**
- Custom prompts, desktop notifications, pressure/return reactions
- Character-switch jealousy popups: while the page remains open, the message never auto-dismisses and there is no three-message cap; each card closes only when its own top-right `×` is clicked, while refreshing or closing the page clears page-session notifications
- `/autopulse on|off|trigger|status|<minutes>`
- No group auto-messaging
- No closed-tab background operation, offline replay, or daily/weekly tasks
- Do not install it alongside the full edition because both register the same slash command

## 2.0.2 changes

- Jealousy message bodies now remain visible instead of disappearing automatically
- Removed the three-message limit, so a new notification never evicts an older one
- Each jealousy message closes only through its own accessible top-right `×` button; the popup area becomes scrollable when messages accumulate
- A separate five-second toast still fades normally; it is only a trigger hint, not the jealousy message card

## 2.0.1 fixes

- Correct support for `characterId = 0`
- Explicit group rejection even during transient group-member state
- A `0%` jealousy chance never fires
- Delayed jealousy revalidates enablement, selection, character identity, and window
- Stable character keys survive list reordering
- Original-character macro expansion
- Immutable character/chat targets during asynchronous generation
- Save read-back verification, swallowed-error detection, and exact DOM/data rollback
- Standard SillyTavern message events after verified persistence
- Chat-scoped pressure and pending-return cleanup

## Installation

Use `Extensions → Install Extension`:

```text
https://github.com/NANA3333333/ST-AutoPulse-Lite
```

> Lite 2.0.2 is updated in this main repository. The separate Lite repository still requires a maintainer sync before that URL necessarily serves this build.

## License

Copyright © 2026 NANA3333333. Original source, documentation, and assets use the root repository’s CC BY-NC-ND 4.0 terms: attributed, non-commercial sharing of unmodified copies is allowed; distribution of modified/derivative versions is not.
