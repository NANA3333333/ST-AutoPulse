# ST-AutoPulse 2.3.1

**2.3.1 setup and updates.** On SillyTavern 1.20.2 the web extension can use the main connection, a saved Connection Profile per character, or a host key managed by SillyTavern. Use separate complete profiles with explicit secret references for different keys on one host. In the jealousy gear menu, select a profile or choose host mode, enter an HTTPS endpoint, manage its key in SillyTavern and enter the model name. No key exposure setting is required. Unbinding restores the previous backend configuration or main API. Numeric records are retained for manual review. Direct endpoints use Chat Completions only. A 90-second timeout does not guarantee cancellation of billing.

Background timers and durable queues still require the server plugin. On a trusted single-user instance, stop SillyTavern and run `sh install.sh /path/to/SillyTavern` or `.\install.ps1 -Root 'D:\SillyTavern'` from the reviewed checkout (from the extension directory if already installed). Inspect all server plugins before typing YES. The installer backs up config.yaml before enabling plugins. Restart the server and refresh the page. See the [mobile guide in Chinese](docs/MOBILE_CN.md).

[中文](README.md) · [Chinese step-by-step guide](docs/QUICKSTART_CN.md) · [Archived 2.2.0 audit](docs/AUDIT_REPORT_CN.md)

ST-AutoPulse lets SillyTavern characters proactively contact you in private chats. Version 2.2.0 introduced **an independent enabled state, interval, and prompt for each character**. Version 2.2.1 fixed first-run navigation into the real extension settings. Version 2.2.2 added paid-call review gates and jealousy cards that remain until closed. Version 2.3.0 now presents queued work as **offline pending triggers** and can merge ordinary timer triggers into one natural return message with one model call.

## What to expect

- Alice can use 10 minutes while Bob uses 30 minutes; returning to Alice restores 10 minutes.
- The 2.3.0 tour covers the complete route from SillyTavern’s main screen into AutoPulse settings. Its first two steps require real clicks on `Extensions / Extension settings` and the `ST-AutoPulse` header; step 3 explains the connection and offline pending triggers.
- **Green status (server mode):** multiple private-chat characters can keep independent background timers and queue events while the browser is closed. On return, AutoPulse shows counts by type and waits for you to merge, generate individually, ignore, clear, or defer them.
- **Yellow status (frontend mode):** no Server Plugin is required, but only the currently open private chat is timed and the tab must stay alive.
- While the current page remains open, jealousy-message cards have no 15-second timeout and no three-card eviction limit. Each card remains until its own `×` is clicked.
- New characters start disabled.
- Renaming a character keeps its stable identity in 2.2.0 and migrates its independent settings, timer, queued events, scheduled tasks/outbox, and independent jealousy API configuration in retryable stages. The server changes only exact old stable-key matches and never guesses from a numeric-only ID. Deleting/recreating the character, importing it as a different card, or changing identity-defining fields at the same time can still make it a new character.
- This repository handles **private-chat proactive messaging only**. AutoPulse never injects private timers, manual triggers, or user-confirmed pending-trigger generations into groups; WeChat-style groups, proactive group members, and group jealousy belong to the separate [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic) project.

## Installation

Install the frontend from SillyTavern’s `Extensions → Install Extension` screen:

```text
https://github.com/NANA3333333/ST-AutoPulse
```

Existing users can update the extension in SillyTavern, refresh and check for 2.3.1. Web updates cover only the frontend. Update the optional server plugin separately from the same checkout and restart SillyTavern.

Tested frontend mode and backend saves in mobile-sized Chromium on SillyTavern 1.20.2. Physical phones, Termux and Windows PowerShell remain untested.

For optional persistent server mode:

> **Trusted single-user instances only:** multiple visitors share plugin data and independent jealousy API configurations. Do not install or enable the Server Plugin on a shared multi-user SillyTavern instance.

1. Create `SillyTavern/plugins/autopulse/`.
2. Copy `server-plugin/index.js` from this repository into it.
3. Set `enableServerPlugins: true` in SillyTavern’s `config.yaml`.
4. Restart the SillyTavern Node.js process; refreshing the page is not enough.

## First run

1. Open a private character chat and send one normal user message.
2. From SillyTavern’s main screen, **click the real** `Extensions / Extension settings` entry in the top bar or side menu. It normally uses a blocks/cubes icon and may be inside a collapsed mobile menu.
3. Find `ST-AutoPulse` in the extension settings list and **click its real header or arrow** to expand it. AutoPulse settings are not displayed in the chat input area itself.
4. Check the status: green means server mode; yellow means browser-only mode. If green mode finds offline pending triggers, generation pauses and the dialog separates ordinary auto-contact timers from scheduled tasks. Choose merge, generate all for the current character, ignore the current character, clear globally, or decide later.
5. Confirm that “Current character timer” shows the private character you intended, then enable auto messages.
6. Choose 1–180 minutes; five minutes is useful for a first test.
7. Optionally customize the roleplay prompt, then use “Trigger now” once.
8. Switch to a second private character, reopen `Extensions / Extension settings → ST-AutoPulse`, and configure that character independently.

The eight-step spotlight tour follows the same route. With closed drawers, steps 1 and 2 wait for you to click the highlighted real controls; “Next” does not pretend those settings have already been opened. If settings are already open when you rerun the tour, it recognizes that state and resumes from the first incomplete step instead of asking you to click and close a drawer again.

## API keys

Ordinary proactive messages reuse SillyTavern’s configured main model connection; you do not need to enter the main-chat API key again in AutoPulse. Only if you explicitly save a **legacy independent jealousy API** will the Server Plugin save that configuration, including its API key, under `SillyTavern/plugins/autopulse/jealousy-configs/`. These are local plaintext JSON files, not an encrypted secret vault.

The independent API provider receives that character’s name, description, personality, scenario, the recent private-chat messages selected by the context-depth setting, and the jealousy instruction. Setting context depth to `0` sends no private-chat messages, although the character definition and current jealousy instruction are still sent. Use only an endpoint you trust; use HTTPS for remote providers (`localhost` is the local-development exception). Restrict read access to the plugin directory and its backups. Never upload it, API keys, configuration screenshots, generated message bodies, or logs to a README, issue, or chat; rotate any exposed key immediately with its provider. “Test Jealousy” makes a real independent-API or SillyTavern main-model call and may be billed; it is not a zero-token UI preview.

## Main features

- Per-character timers and legacy-setting migration
- Daily, weekly, and one-time tasks in server mode
- Offline pending-trigger counts by type, one-call timer aggregation, per-trigger generation, and zero-token ignore/clear in server mode
- Emotional pressure and return reactions
- Character-switch jealousy cards that close only with `×` during the current page session
- Desktop notifications and `/autopulse on|off|trigger|status|<minutes>`

## Offline pending triggers: choosing the right action

Open:

```text
Extensions / Extension settings → ST-AutoPulse → Offline pending triggers
```

“Pending triggers” are unprocessed timer or scheduled-task instructions, not pre-generated messages. AutoPulse pauses them and does not call the model until you choose an action. The dialog shows separate ordinary auto-contact and scheduled-task counts for the current character:

- **Merge into 1 return message (1 model call, recommended):** merges only the current character’s ordinary auto-contact (`timer`) triggers into one natural return message. Scheduled tasks are neither merged nor deleted; they remain pending for a separate decision.
- **Generate all N for current character (possibly N calls):** processes that character’s ordinary auto-contact triggers and scheduled tasks individually. Other characters remain paused.
- **Ignore N for current character (0 tokens):** deletes every pending trigger for the current character without calling the model. Other characters are untouched.
- **Clear all, do not generate (0 tokens):** removes every character’s pending triggers plus scheduled-task events still waiting in the outbox. No private chat needs to be open.
- **Later / ×:** hides only the dialog. Pending triggers and the review gate remain in place; nothing generates in the background.

Without an open private-character chat, the three character-level actions are disabled; global clear and Later remain available. The queue is read again before confirmed generation. If its contents changed, AutoPulse cancels and asks for a fresh decision. If you choose an Alice action and then switch to Bob, a group, or another Alice chat file, generation stops before the next model call. Every chat switch, resume-from-sleep, `pageshow`, reconnect, and long polling gap forces a durable queue review first, so Alice triggers accumulated while you were viewing Bob cannot be mistaken for live events.

Ignoring or clearing removes only ungenerated triggers. Neither action deletes messages already saved in chat, disables a character’s auto-message timer, nor disables a scheduled task. Enabled timers and tasks can create new pending triggers later. To stop new accumulation, disable auto messages in each affected private character chat and disable the scheduled tasks you no longer need.

If a normal `/pending` event fails during generation or chat persistence, the automatic-consumption gate closes and the decision dialog returns. No further paid retry occurs until you review the current queue and explicitly choose again. The provider may already have billed the failed attempt, so that manual retry may call the model again; you can ignore or clear the trigger instead.

## Why jealousy cards no longer disappear

This is intentional in 2.2.2 and Lite 2.0.2. While the page remains open, the message card stays until you click its top-right `×`; refreshing or closing the page clears these page-session notifications. A separate five-second “looks jealous” toast still fades normally and is not the message card. New cards do not remove older ones; the notification area becomes scrollable when several accumulate.

## Important limits

- Group auto-messaging is intentionally outside this repository. Use the separate [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic) extension for proactive group members, group jealousy, and per-role group APIs.
- **The Server Plugin supports trusted single-user deployments only.** Every visitor to the same SillyTavern process shares AutoPulse timers, scheduled tasks, the offline queue, and independent jealousy API configurations; the data is not namespaced by SillyTavern account or user. `data.json`, `queue.json`, and `jealousy-configs/` store character identifiers, prompt/task queue metadata, and independent API settings as local plaintext JSON rather than in an encrypted vault. Do not enable it on a multi-user instance, and restrict access to the whole plugin directory and its backups. Run a separate SillyTavern directory/process per person, or use frontend-only mode without shared server state.
- The persistent queue is deduplicated, but the server does not yet provide an atomic cross-window claim. Two SillyTavern windows can still race for the same pending trigger; prefer one active AutoPulse consumer window.
- To prevent character mix-ups after list reordering, legacy scheduled tasks and queued events that contain only a numeric `characterId` and no stable `characterKey` are quarantined or removed instead of being guessed. Recreate any such old scheduled tasks from the correct private character chat after upgrading. Ordinary renames use an exact-key server migration. An existing new-key jealousy configuration wins; when an old copy exists, it is deleted only after a canonical new-key copy is confirmed or written successfully.
- New scheduled-task IDs contain only letters, digits, `_`, and `-`. Pre-upgrade IDs with unusual characters remain viewable, updateable, and deletable. Character names, regex rules, task fields, and legacy IDs are assigned as DOM text/attribute values rather than interpolated HTML.
- The bundled `ST-AutoPulse-Lite/` is fixed here; the separate Lite GitHub repository has not been synchronized by this work.
- The project uses **CC BY-NC-ND 4.0**. It permits attributed, non-commercial redistribution of unmodified copies and forbids distributing modified/derivative versions. It is therefore not a conventional open-source software license.

## Validation status and current scope check

### Historical 2.3.0 validation

The current route is:

```text
SillyTavern main screen
    ↓ step 1: the user clicks the real control
Extensions / Extension settings
    ↓ step 2: the user clicks the real control
Expand ST-AutoPulse
    ↓ steps 3–8
Connection and offline pending triggers → character → enable → interval → prompt → trigger
```

On a first automatic run with closed drawers, steps 1 and 2 do not advance until the corresponding drawers are actually open. During a tour replay, an already-open drawer is recognized and the tour resumes at the first incomplete step. Step 3 and the global decision dialog use the “offline pending triggers” name.

| Layer | Result |
|---|---:|
| `npm run verify` | **188/188 PASS** — main client 123, Server Plugin 46, Lite 19 |
| Jealousy notifications | **PASS** — main/Lite create no dismissal timer, impose no three-card cap, and remove only the card whose `×` is clicked |
| Ordinary timer handling | **PASS** — several current-character timers can become one one-call return message or be generated individually |
| Scheduled-task boundary | **PASS** — scheduled tasks never enter ordinary-timer aggregation and remain pending after a merge |
| Zero-token actions | **PASS** — Ignore current character and Clear all make no model call and write no chat message |
| `/pending` failure gate | **PASS** — a normal `/pending` generation/save failure closes automatic consumption and requires a fresh review before another paid call |
| Desktop/mobile live UI | **PASS** — SillyTavern 1.18.0 displays totals, per-type counts, call costs, and all five decisions correctly |

Key-free machine-readable records:

- [`docs/test-data/autopulse-2.3.0-validation.json`](docs/test-data/autopulse-2.3.0-validation.json) — 188/188 automated and safety-boundary summary.
- [`docs/test-data/autopulse-2.3.0-browser.json`](docs/test-data/autopulse-2.3.0-browser.json) — desktop/mobile dialog state, labels, and screenshots.
- [`docs/test-data/autopulse-2.2.2-validation.json`](docs/test-data/autopulse-2.2.2-validation.json) — archived previous-version paid-call gate report.

#### Live 2.3.0 offline-pending decision dialog

The seeded live queue contains five triggers: Seraphina has three ordinary auto-contact timers and one scheduled task; another character has one trigger. These are real **user decision dialogs for offline triggers**, not five messages that AutoPulse already generated or replayed.

| Desktop `1366×768` | Mobile `390×844` |
|---|---|
| ![Desktop offline-pending decision dialog with separate ordinary timer and scheduled-task counts plus five actions](docs/screenshots/18-desktop-offline-pending-decision.png) | ![Mobile offline-pending decision dialog with vertically stacked actions](docs/screenshots/19-mobile-offline-pending-decision.png) |

Both captures show that Merge converts only the three ordinary timers into one return message; Generate all four may make four calls; the scheduled task is not consumed by ordinary aggregation; and Ignore current/Clear all are zero-token actions.

### Archived 2.2.1 onboarding validation

The 2.2.1 source completed **8/8** desktop and mobile steps in SillyTavern 1.18.0. The first-run tour waited for the Persona dialog, center hit-testing reached both real entry controls, drawer animation completed before progression, and Previous/Finish kept both settings drawers open. All five frontend files matched their installed copies by SHA-256. See [`docs/test-data/onboarding-2.2.1-browser.json`](docs/test-data/onboarding-2.2.1-browser.json).

### Archived 2.2.0 feature validation

The 2.2.0 feature implementation was copied into SillyTavern 1.18.0 and hash-checked before every screenshot on 2026-07-27. The 32/32 UI result, 9/9 HTTP integration result, model exploration, and images `01–12` below belong to that archived run. They remain evidence for private timers, persistence, isolation, and group rejection, but they do not validate the new 2.2.1 entry interactions.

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

| Archived 2.2.1 step 1: Extensions | Archived 2.2.1 step 2: ST-AutoPulse |
|---|---|
| ![Desktop Extensions entry](docs/screenshots/13-desktop-tour-extensions-entry.png) | ![Desktop ST-AutoPulse entry](docs/screenshots/14-desktop-tour-autopulse-entry.png) |

| Archived 2.2.1 desktop connection | Archived 2.2.1 mobile Extensions |
|---|---|
| ![Desktop connection step](docs/screenshots/15-desktop-tour-connection.png) | ![Mobile Extensions entry](docs/screenshots/16-mobile-tour-extensions-entry.png) |

![Mobile ST-AutoPulse entry](docs/screenshots/17-mobile-tour-autopulse-entry.png)

> Images `01–03` below are historical 2.2.0 ten-step tour captures. Their counters are intentionally not current.

| Historical guided UI | Independent timers |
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
