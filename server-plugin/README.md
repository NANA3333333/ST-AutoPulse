# ST-AutoPulse Server Plugin API v3

This optional SillyTavern server plugin keeps AutoPulse timers and scheduled
tasks alive while the browser is closed.

## Deployment security boundary

This plugin supports **trusted single-user deployments only**. All visitors to
one SillyTavern process share the same timers, scheduled tasks, offline queue,
and independent jealousy API configurations. These records are not namespaced
or access-isolated by SillyTavern account, persona, or browser session.

Do not enable the plugin on a multi-user or mutually untrusted SillyTavern
instance. Run a separate SillyTavern process and data directory for each person,
or use frontend-only mode. Restrict filesystem access to `data.json`,
`queue.json`, `jealousy-configs/`, their backups, and the whole plugin directory;
independent jealousy configurations can contain API keys.

## Character timers

API v3 advertises the `character_timers_v1` capability from `GET /status`.
New clients send:

```json
{
  "id": "character:…:…",
  "timerScope": "character",
  "characterKey": "avatar:Alice.png",
  "characterId": "0",
  "characterName": "Alice",
  "characterAvatar": "Alice.png",
  "intervalMinutes": 30,
  "prompt": "Send an in-character message.",
  "enabled": true
}
```

The server derives the authoritative timer ID from `characterKey`. Each
character can therefore be enabled, disabled, reset, or triggered without
altering another character's countdown.

An old client that posts an unscoped `{ "id": "default" }` remains compatible:
it still updates the one legacy singleton. On restart, a legacy `default`
record without a stable character key is disabled and marked
`legacy_missing_character_key`, so a v3 client can claim it exactly once with
`migrateFromTimerId: "default"`.

Migration is atomic. If the data file cannot be replaced, the previous record
and its running timeout remain unchanged. A stable legacy timer cannot be
claimed by a different `characterKey`; that request returns HTTP 409.

## Character identity, renames, and legacy numeric records

Version 2.2.0 treats `characterKey` as the durable identity and a numeric
`characterId` as a current UI locator only. When a character is renamed while
its stable identity remains the same, the final client/server migration carries
that character's independent settings, timer, scheduled tasks, and independent
jealousy API configuration forward to the new name.

API v3 advertises `character_identity_migration_v1`. After the timer stage, a
client can call:

```http
POST /character-identities/migrate
Content-Type: application/json

{
  "oldCharacterKey": "profile:Alice|old-name",
  "newCharacterKey": "profile:Alice|new-name",
  "newCharacterId": "3",
  "newTimerId": "character:…:…"
}
```

Only records whose `characterKey` exactly equals `oldCharacterKey` are changed.
The durable queue, in-memory pending view, scheduled-task outbox, and scheduled
tasks are covered. `newCharacterId` and `newTimerId` are optional and are only
applied when explicitly supplied; numeric-only legacy records are never guessed
or claimed.

The queue file is committed first, followed by the data file. Because two files
cannot share one filesystem rename, a data-file failure may leave the queue
already migrated. The endpoint is deliberately idempotent: retrying the same
request completes only old-key records that remain and does not duplicate
events. A successful response reports per-store counts in `migrated`.

Independent jealousy configuration uses the separately advertised
`jealousy_config_migration_v1` capability and
`POST /jealousy-config/migrate`. If the new key already has a configuration, it
wins and only the old copy is removed. If only the old copy exists, the new copy
is atomically written before the old copy is deleted. A write failure preserves
old; a delete failure leaves two safe copies and a retry keeps new. The response
includes `exists`, canonical `config`, `removedOld`, and an `outcome` of
`unchanged`, `old_promoted`, `new_preserved`, or `not_found`.

Deleting and recreating a card, importing it as a different card, or changing
identity-defining fields at the same time may produce a new stable identity.
That case must be configured as a new character.

Old scheduled tasks and queued events that contain only a numeric
`characterId`, with no stable `characterKey`, are unsafe after character-list
reordering. They are quarantined or removed rather than assigned by guesswork.
After upgrading, recreate any missing or disabled legacy scheduled task from
the correct private character chat. Numeric-only queued trigger records that
are cleaned will not be replayed.

## Relevant endpoints

- `GET /status` — API version, capabilities, active timers, persisted timers,
  tasks, and queue health.
- `GET /timers` — persisted timer map (kept unwrapped for older clients).
- `POST /timers` — create, update, or atomically migrate a timer.
- `POST /timers/:id/reset` — restart only that timer's countdown.
- `POST /timers/:id/trigger` — manually trigger only that timer.
- `DELETE /timers/:id` — durably delete a timer.
- `POST /character-identities/migrate` — retry-safe exact-key migration for
  queued and scheduled character references.
- `GET /queue` — read the durable offline trigger queue. These records describe
  timer/task work that has not yet generated a chat message. The client must
  obtain an explicit user choice before generating, ignoring, or clearing it.
- `POST /queue/ack` — remove events only after the client has verified its chat
  save, or after the user explicitly chooses a zero-token ignore action; body:
  `{ "eventIds": ["…"] }`.
- `GET /pending` — non-destructive in-memory polling view.
- `GET /tasks`, `POST /tasks`, `DELETE /tasks/:id` — manage scheduled tasks.
  New task IDs may contain only ASCII letters, digits, `_`, and `-`; if omitted,
  the server generates a safe ID. Pre-upgrade records with other bounded IDs
  remain readable, updateable, and deletable.
- `POST /jealousy-config/migrate` — retry-safe new-wins jealousy-config rename.

Externally supplied identifiers are always handled as own JSON properties, not
as inherited JavaScript object properties. Historical timer IDs and jealousy
configuration keys such as `__proto__`, `constructor`, and `prototype` therefore
remain persistable and recoverable across restart instead of being mistaken for
object internals or silently omitted from list responses.

The queue is capped at 500 events. Full-queue and transient storage failures
are retried by timer/task processing rather than silently dropping old events.
Scheduled-task events use a durable, idempotent outbox.

## Files and recovery

- `data.json` — timers, scheduled tasks, and the scheduled-task outbox.
- `queue.json` — timer/task trigger records awaiting an explicit client
  decision and acknowledgement. Ordinary timer triggers may be aggregated by
  the client into one model call; scheduled-task triggers remain separate.
- `jealousy-configs/` — hashed, bounded per-character filenames.

JSON updates use a temporary file and atomic rename. Malformed queue JSON or an invalid queue structure blocks queue operations and leaves the file in place. Stop the server, back up the file and repair or restore it before resuming. Malformed data.json is preserved
next to the original path as `*.corrupt-<timestamp>` before an empty structure
is recovered. Other read/write errors are surfaced and never treated as an
empty file to overwrite.
