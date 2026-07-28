# ST-AutoPulse 2.2.0

[中文](README.md) · [Chinese step-by-step guide](docs/QUICKSTART_CN.md) · [Audit notes](docs/AUDIT_REPORT_CN.md)

ST-AutoPulse lets SillyTavern characters proactively contact you in private chats. Version 2.2.0 gives **each character an independent enabled state, interval, and prompt**: Alice and Bob no longer overwrite a shared default timer.

## What to expect

- Alice can use 10 minutes while Bob uses 30 minutes; returning to Alice restores 10 minutes.
- **Green status (server mode):** multiple private-chat characters can keep independent background timers, queue events while the browser is closed, and replay them later.
- **Yellow status (frontend mode):** no Server Plugin is required, but only the currently open private chat is timed and the tab must stay alive.
- New characters start disabled.
- Renaming a character keeps its stable identity in 2.2.0 and migrates its independent settings, timer, queued events, scheduled tasks/outbox, and independent jealousy API configuration in retryable stages. The server changes only exact old stable-key matches and never guesses from a numeric-only ID. Deleting/recreating the character, importing it as a different card, or changing identity-defining fields at the same time can still make it a new character.
- This repository handles **private-chat proactive messaging only**. AutoPulse never injects private timers, manual triggers, or queued messages into groups; WeChat-style groups, proactive group members, and group jealousy belong to the separate [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic) project.

## Installation

Install the frontend from SillyTavern’s `Extensions → Install Extension` screen:

```text
https://github.com/NANA3333333/ST-AutoPulse
```

For persistent green/server mode:

> **Trusted single-user instances only:** multiple visitors share plugin data and independent jealousy API configurations. Do not install or enable the Server Plugin on a shared multi-user SillyTavern instance.

1. Create `SillyTavern/plugins/autopulse/`.
2. Copy `server-plugin/index.js` from this repository into it.
3. Set `enableServerPlugins: true` in SillyTavern’s `config.yaml`.
4. Restart the SillyTavern Node.js process; refreshing the page is not enough.

## First run

1. Open a private character chat and send one normal user message.
2. Open Extensions and locate ST-AutoPulse.
3. Check the status: green means server mode; yellow means browser-only mode.
4. Confirm the displayed character, enable auto messages, and choose 1–180 minutes.
5. Optionally customize the roleplay prompt.
6. Use “Trigger now” once, then switch to a second character and configure it independently.

## API keys

Ordinary proactive messages reuse SillyTavern’s configured main model connection; you do not need to enter the main-chat API key again in AutoPulse. Only if you explicitly configure a per-character **independent jealousy API** will the Server Plugin save that configuration, including its API key, under `SillyTavern/plugins/autopulse/jealousy-configs/`. Restrict read access to that directory and its backups. Never upload it, API keys, configuration screenshots, or logs to a README, issue, or chat; rotate any exposed key immediately with its provider.

## Main features

- Per-character timers and legacy-setting migration
- Daily, weekly, and one-time tasks in server mode
- Durable offline queue and replay in server mode
- Emotional pressure and return reactions
- Character-switch jealousy popup
- Desktop notifications and `/autopulse on|off|trigger|status|<minutes>`

## Important limits

- Group auto-messaging is intentionally outside this repository. Use the separate [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic) extension for proactive group members, group jealousy, and per-role group APIs.
- **The Server Plugin supports trusted single-user deployments only.** Every visitor to the same SillyTavern process shares AutoPulse timers, scheduled tasks, the offline queue, and independent jealousy API configurations; the data is not namespaced by SillyTavern account or user. Do not enable it on a multi-user instance. Run a separate SillyTavern directory/process per person, or use frontend-only mode without shared server state.
- The persistent queue is deduplicated, but two SillyTavern windows can still race to claim the same pending event because cross-window atomic queue claiming is not yet implemented. Prefer one active AutoPulse consumer window.
- To prevent character mix-ups after list reordering, legacy scheduled tasks and queued events that contain only a numeric `characterId` and no stable `characterKey` are quarantined or removed instead of being guessed. Recreate any such old scheduled tasks from the correct private character chat after upgrading. Ordinary renames use an exact-key server migration. An existing new-key jealousy configuration wins; when an old copy exists, it is deleted only after a canonical new-key copy is confirmed or written successfully.
- New scheduled-task IDs contain only letters, digits, `_`, and `-`. Pre-upgrade IDs with unusual characters remain viewable, updateable, and deletable. Character names, regex rules, task fields, and legacy IDs are assigned as DOM text/attribute values rather than interpolated HTML.
- The bundled `ST-AutoPulse-Lite/` is fixed here; the separate Lite GitHub repository has not been synchronized by this work.
- The project uses **CC BY-NC-ND 4.0**. It permits attributed, non-commercial redistribution of unmodified copies and forbids distributing modified/derivative versions. It is therefore not a conventional open-source software license.

## Validation status and current scope check

The 2.2.0 feature implementation, rather than an old baseline, was copied into SillyTavern 1.18.0 and hash-checked before every screenshot on 2026-07-27. To make the two-project boundary explicit, the current `index.js` subsequently removed only four SillyTavern group-creation steps from the onboarding tour and tightened its regression test to six private AutoPulse controls. Private behavior, the Server Plugin, Lite, and the group-write rejection guard were unchanged. The live-run `index.js` hash was `fa2dacc9…`; the current scope-cleaned hash is `64ef6c4d…`, and the current source is checked separately with `npm run verify`.

| Layer | Result |
|---|---:|
| Automated tests | **137/137 PASS** — client 77, Server Plugin 43, Lite 17 |
| Archived SillyTavern + DeepSeek UI run | **32/32 PASS**, 10 retained private/boundary screenshots |
| Live Server Plugin v3 HTTP integration | **9/9 PASS** |
| Additional model-variance exploration | 35 calls; 26/31 strict heuristic checks |

Key-free machine-readable reports are included under [`docs/test-data/`](docs/test-data/).

The final UI run used SillyTavern `1.18.0`, the official DeepSeek API, and `deepseek-v4-flash`. Run ID: `71106c21-9479-4564-a421-c4d1fa618e54`. The tested `index.js` SHA-256 is `fa2dacc93b4b57850a9d6c54e2772f1603091a0e42d626b4e663afca04d10677`; the Server Plugin SHA-256 is `68c357ba5676a2033fb800ffd574bb3e8200629d6c0feec009c96c35f49d2c17`.

The live run verified a 5-minute Shen → 20-minute Mira → restored 5-minute Shen sequence, two simultaneous server timers, saved-chat recall from a second isolated browser window, private-chat isolation, and explicit AutoPulse rejection in a group. The temporary API key was removed, original settings were restored, and artifact/data residue scans found no key.

The separate 35-call exploration deliberately used stricter repeated-sampling heuristics. Exact Shen recall was 1/5 while exact Mira recall was 5/5; results directly relevant to this repository include bidirectional private isolation 6/6, new-chat non-memory 3/3, and proactive-message persona checks 6/6. This measures model variance, not the product pass rate; the locked-source UI acceptance result is **32/32**.

| Guided UI | Independent timers |
|---|---|
| ![Desktop guided tour](docs/screenshots/01-desktop-tour-connection.png) | ![Shen five-minute timer](docs/screenshots/05-shen-autopulse-5min.png) |

| Cross-window persistence | Private-chat isolation |
|---|---|
| ![Cross-window saved chat and recall](docs/screenshots/08-cross-window-persistence.png) | ![Mira does not know another private chat's secret](docs/screenshots/09-mira-private-isolation.png) |

| Group protection | Test summary |
|---|---|
| ![AutoPulse rejected in a group](docs/screenshots/11-group-autopulse-rejected.png) | ![Locked-source validation summary](docs/screenshots/12-test-summary.png) |

```bash
npm run verify
```

## License

Copyright © 2026 NANA3333333. Original source, documentation, and assets are licensed under [CC BY-NC-ND 4.0](LICENSE); third-party material retains its own terms.
