/**
 * ST-AutoPulse Server Plugin
 *
 * API v3 adds one independently persisted timer per stable character key while
 * keeping the unscoped `default` timer compatible with v1/v2 clients.
 */

const path = require('path');
const fs = require('fs');

const PLUGIN_ID = 'autopulse';
const API_VERSION = 3;
const CAPABILITIES = Object.freeze([
    'character_timers_v1',
    'durable_event_queue_v1',
    'scheduled_task_outbox_v1',
    'character_identity_migration_v1',
    'jealousy_config_migration_v1',
]);
const DEFAULT_PRESSURE_MULTIPLIERS = Object.freeze([1.0, 0.7, 0.5, 0.3, 0.2]);
const MAX_QUEUE_EVENTS = 500;
const MAX_PROMPT_LENGTH = 20_000;
const MAX_CHARACTER_KEY_LENGTH = 512;
const MAX_CHARACTER_ID_LENGTH = 128;
const MAX_TIMER_ID_LENGTH = 256;
const MAX_TASK_ID_LENGTH = 128;
const MAX_JEALOUSY_CONFIG_BYTES = 64 * 1024;
const RETRY_DELAY_MS = 5_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/u;
const RESERVED_TASK_IDS = new Set(['__proto__', 'constructor', 'prototype']);

let dataDirectory = process.env.AUTOPULSE_DATA_DIR
    ? path.resolve(process.env.AUTOPULSE_DATA_DIR)
    : __dirname;
let dataFile = path.join(dataDirectory, 'data.json');
let queueFile = path.join(dataDirectory, 'queue.json');
let jealousyConfigDirectory = path.join(dataDirectory, 'jealousy-configs');

/** @type {Map<string, NodeJS.Timeout>} */
const activeTimers = new Map();
/** @type {Set<import('express').Response>} */
const sseClients = new Set();
/** @type {Map<string, object>} */
const pendingEvents = new Map();
/** @type {NodeJS.Timeout|null} */
let scheduledTaskChecker = null;
let quietLogs = false;

function log(...args) {
    if (!quietLogs) console.log('[AutoPulse]', ...args);
}

function logError(...args) {
    if (!quietLogs) console.error('[AutoPulse]', ...args);
}

function emptyData() {
    return { timers: {}, scheduledTasks: {}, scheduledTaskOutbox: {} };
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function setOwnJsonProperty(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
    });
}

function hasOwnJsonProperty(target, key) {
    return isPlainObject(target)
        && Object.prototype.hasOwnProperty.call(target, key);
}

function getOwnJsonProperty(target, key) {
    return hasOwnJsonProperty(target, key) ? target[key] : undefined;
}

function createStorageError(message, cause) {
    const error = new Error(message, cause ? { cause } : undefined);
    error.code = 'AUTOPULSE_STORAGE_ERROR';
    return error;
}

function createQueueFullError() {
    const error = new Error(`Offline queue is full (${MAX_QUEUE_EVENTS} events)`);
    error.code = 'AUTOPULSE_QUEUE_FULL';
    return error;
}

function ensureDataDirectory() {
    fs.mkdirSync(dataDirectory, { recursive: true });
}

/**
 * Write JSON via a temporary file in the same directory, then atomically rename
 * it over the destination. Callers deliberately mutate runtime state only after
 * this succeeds.
 */
function atomicWriteJson(filePath, value) {
    ensureDataDirectory();
    const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const temporaryPath = `${filePath}.tmp-${suffix}`;
    let fileDescriptor;
    try {
        fileDescriptor = fs.openSync(temporaryPath, 'wx', 0o600);
        fs.writeFileSync(fileDescriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
        fs.fsyncSync(fileDescriptor);
        fs.closeSync(fileDescriptor);
        fileDescriptor = undefined;
        fs.renameSync(temporaryPath, filePath);
    } catch (error) {
        if (fileDescriptor !== undefined) {
            try { fs.closeSync(fileDescriptor); } catch (_) { /* ignore cleanup */ }
        }
        try { fs.unlinkSync(temporaryPath); } catch (_) { /* ignore cleanup */ }
        throw createStorageError(`Failed to atomically write ${path.basename(filePath)}`, error);
    }
}

function recoverMalformedFile(filePath, error) {
    const recoveredPath = `${filePath}.corrupt-${Date.now()}`;
    try {
        fs.renameSync(filePath, recoveredPath);
        logError(`Recovered malformed ${path.basename(filePath)} as ${path.basename(recoveredPath)}:`, error.message);
    } catch (renameError) {
        throw createStorageError(`Failed to quarantine malformed ${path.basename(filePath)}`, renameError);
    }
}

function readJsonFile(filePath, fallback, options = {}) {
    let source;
    try {
        source = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
        if (error && error.code === 'ENOENT') return cloneJson(fallback);
        throw createStorageError(`Failed to read ${path.basename(filePath)}`, error);
    }

    try {
        return JSON.parse(source);
    } catch (error) {
        if (!options.recoverMalformed) {
            throw createStorageError(`Malformed ${path.basename(filePath)}`, error);
        }
        recoverMalformedFile(filePath, error);
        return cloneJson(fallback);
    }
}

function loadData() {
    const data = readJsonFile(dataFile, emptyData(), { recoverMalformed: true });
    if (!isPlainObject(data)) return emptyData();
    if (!isPlainObject(data.timers)) data.timers = {};
    if (!isPlainObject(data.scheduledTasks)) data.scheduledTasks = {};
    if (!isPlainObject(data.scheduledTaskOutbox)) data.scheduledTaskOutbox = {};
    return data;
}

function saveData(data) {
    atomicWriteJson(dataFile, data);
}

function loadQueue() {
    // Never turn storage corruption into permission to consume pending events.
    const queue = readJsonFile(queueFile, []);
    if (!Array.isArray(queue) || !queue.every(isPlainObject)) {
        throw createStorageError('Invalid queue.json structure');
    }
    return queue;
}

function saveQueue(queue) {
    atomicWriteJson(queueFile, queue);
}

function createEventId(prefix = 'evt') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Stable double 32-bit hash. Keep this byte-for-byte equivalent to the browser
 * client: iteration intentionally uses JavaScript UTF-16 code units.
 */
function hashCharacterKey(input) {
    const value = String(input);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
    }
    return [h1 >>> 0, h2 >>> 0];
}

function characterTimerId(characterKey) {
    const [h1, h2] = hashCharacterKey(characterKey);
    return `character:${h1.toString(36)}:${h2.toString(36)}`;
}

function hasControlCharacters(value) {
    return CONTROL_CHARACTERS.test(value);
}

function validateBoundedString(value, name, maximum, options = {}) {
    if (typeof value !== 'string') return `${name} must be a string`;
    if (!options.allowEmpty && value.length === 0) return `${name} is required`;
    if (value.length > maximum) return `${name} must be at most ${maximum} characters`;
    if (hasControlCharacters(value)) return `${name} contains control characters`;
    return null;
}

function validateLegacyTaskId(value) {
    if (typeof value !== 'string') return 'Task ID must be a string';
    if (value.length === 0) return 'Task ID is required';
    if (value.length > MAX_TASK_ID_LENGTH) {
        return `Task ID must be at most ${MAX_TASK_ID_LENGTH} characters`;
    }
    return null;
}

function normalizeCharacterId(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string' && typeof value !== 'number') {
        return { error: 'characterId must be a string or number' };
    }
    const normalized = String(value);
    const error = validateBoundedString(
        normalized,
        'characterId',
        MAX_CHARACTER_ID_LENGTH,
        { allowEmpty: false },
    );
    return error ? { error } : { value: normalized };
}

function normalizeCharacterKey(value) {
    const error = validateBoundedString(
        value,
        'characterKey',
        MAX_CHARACTER_KEY_LENGTH,
        { allowEmpty: false },
    );
    return error ? { error } : { value };
}

function normalizeTimerId(value) {
    const error = validateBoundedString(value, 'Timer ID', MAX_TIMER_ID_LENGTH, { allowEmpty: false });
    return error ? { error } : { value };
}

function numberInRange(value, minimum, maximum, integer = false) {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof number === 'number'
        && Number.isFinite(number)
        && (!integer || Number.isInteger(number))
        && number >= minimum
        && number <= maximum
        ? number
        : null;
}

function normalizePressureMultipliers(value, fallback = DEFAULT_PRESSURE_MULTIPLIERS) {
    if (value === null || value === undefined) return Array.from(fallback);
    if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null;
    const normalized = value.map(item => numberInRange(item, 0.01, 100, false));
    return normalized.some(item => item === null) ? null : normalized;
}

function getActualIntervalMinutes(config) {
    const interval = numberInRange(config.intervalMinutes, 1, 180, true) || 30;
    const multipliers = normalizePressureMultipliers(config.pressureMultipliers)
        || Array.from(DEFAULT_PRESSURE_MULTIPLIERS);
    const pressure = numberInRange(config.pressureLevel, 0, 20, true) || 0;
    const multiplier = multipliers[Math.min(pressure, multipliers.length - 1)] || 1;
    return Math.max(1, Math.round(interval * multiplier));
}

function validateTarget(config, options = {}) {
    if (Object.prototype.hasOwnProperty.call(config, 'characterKey')) {
        const result = normalizeCharacterKey(config.characterKey);
        if (result.error) return result.error;
    } else if (options.requireCharacterKey) {
        return 'characterKey is required';
    }
    if (Object.prototype.hasOwnProperty.call(config, 'characterId')) {
        const result = normalizeCharacterId(config.characterId);
        if (result?.error) return result.error;
    }
    return null;
}

function validateTimerPayload(body, existing, characterScoped) {
    if (!isPlainObject(body)) return { error: 'JSON body is required' };

    const idResult = normalizeTimerId(body.id);
    if (idResult.error) return { error: idResult.error };

    let characterKey = null;
    if (characterScoped) {
        const keyResult = normalizeCharacterKey(body.characterKey);
        if (keyResult.error) return { error: keyResult.error };
        characterKey = keyResult.value;
    } else if (body.characterKey !== undefined) {
        const keyResult = normalizeCharacterKey(body.characterKey);
        if (keyResult.error) return { error: keyResult.error };
        characterKey = keyResult.value;
    }

    const characterIdSource = body.characterId === undefined
        ? existing?.characterId
        : body.characterId;
    const characterIdResult = normalizeCharacterId(characterIdSource);
    if (characterIdResult?.error) return { error: characterIdResult.error };

    const intervalSource = body.intervalMinutes === undefined
        ? (existing?.intervalMinutes ?? 30)
        : body.intervalMinutes;
    const intervalMinutes = numberInRange(intervalSource, 1, 180, true);
    if (intervalMinutes === null) {
        return { error: 'intervalMinutes must be an integer from 1 to 180' };
    }

    const prompt = body.prompt === undefined ? (existing?.prompt || '') : body.prompt;
    if (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LENGTH) {
        return { error: `prompt must be a string of at most ${MAX_PROMPT_LENGTH} characters` };
    }

    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
        return { error: 'enabled must be a boolean' };
    }

    const pressureLevelSource = body.pressureLevel === undefined
        ? (existing?.pressureLevel ?? 0)
        : body.pressureLevel;
    const pressureMaxSource = body.pressureMaxLevel === undefined
        ? (existing?.pressureMaxLevel ?? 4)
        : body.pressureMaxLevel;
    const pressureLevel = numberInRange(pressureLevelSource, 0, 20, true);
    const pressureMaxLevel = numberInRange(pressureMaxSource, 0, 20, true);
    if (pressureLevel === null || pressureMaxLevel === null) {
        return { error: 'pressure levels must be integers from 0 to 20' };
    }
    const pressureMultipliers = normalizePressureMultipliers(
        body.pressureMultipliers === undefined
            ? existing?.pressureMultipliers
            : body.pressureMultipliers,
    );
    if (!pressureMultipliers) {
        return { error: 'pressureMultipliers must contain 1 to 20 positive numbers' };
    }

    let migrateFromTimerId = null;
    if (body.migrateFromTimerId !== undefined && body.migrateFromTimerId !== null) {
        const migrateResult = normalizeTimerId(body.migrateFromTimerId);
        if (migrateResult.error) return { error: `migrateFromTimerId: ${migrateResult.error}` };
        migrateFromTimerId = migrateResult.value;
    }

    const boundedMetadata = [
        ['characterName', 256],
        ['characterAvatar', 1024],
    ];
    for (const [field, maximum] of boundedMetadata) {
        if (body[field] !== undefined && body[field] !== null) {
            const error = validateBoundedString(String(body[field]), field, maximum, { allowEmpty: true });
            if (error) return { error };
        }
    }

    return {
        value: {
            requestedId: idResult.value,
            characterKey,
            characterId: characterIdResult?.value ?? null,
            intervalMinutes,
            prompt,
            enabled: body.enabled === undefined ? (existing?.enabled !== false) : body.enabled,
            pressureLevel,
            pressureMaxLevel,
            pressureMultipliers,
            migrateFromTimerId,
            characterName: body.characterName == null ? (existing?.characterName || '') : String(body.characterName),
            characterAvatar: body.characterAvatar == null ? (existing?.characterAvatar || '') : String(body.characterAvatar),
        },
    };
}

function timerNeedsFreshCountdown(existing, next) {
    if (!existing || existing.enabled === false || next.enabled === false) return true;
    return Number(existing.intervalMinutes) !== Number(next.intervalMinutes)
        || !Number.isFinite(Number(existing.nextTriggerAt))
        || Number(existing.nextTriggerAt) <= 0;
}

function buildTimerConfig(existing, normalized, characterScoped) {
    const now = Date.now();
    const next = {
        ...(existing || {}),
        intervalMinutes: normalized.intervalMinutes,
        prompt: normalized.prompt,
        enabled: normalized.enabled,
        characterId: normalized.characterId,
        pressureLevel: normalized.pressureLevel,
        pressureMaxLevel: normalized.pressureMaxLevel,
        pressureMultipliers: normalized.pressureMultipliers,
        characterName: normalized.characterName,
        characterAvatar: normalized.characterAvatar,
        updatedAt: now,
    };
    if (characterScoped) {
        next.characterKey = normalized.characterKey;
        next.timerScope = 'character';
    } else {
        delete next.characterKey;
        delete next.timerScope;
    }
    delete next.pausedReason;

    const actualIntervalMinutes = getActualIntervalMinutes(next);
    next.actualIntervalMinutes = actualIntervalMinutes;
    next.intervalMs = actualIntervalMinutes * 60 * 1000;

    if (!next.enabled) {
        next.nextTriggerAt = null;
    } else if (timerNeedsFreshCountdown(existing, next)) {
        next.startedAt = now;
        next.nextTriggerAt = now + next.intervalMs;
    }
    return next;
}

function quarantineRecord(record, pausedReason) {
    return {
        ...record,
        enabled: false,
        pausedReason,
        updatedAt: Date.now(),
    };
}

function sanitizeStoredTimer(id, timer) {
    if (!isPlainObject(timer)) {
        return quarantineRecord({}, 'legacy_invalid_timer');
    }
    if (timer.pausedReason === 'legacy_invalid_character_target') {
        return quarantineRecord(timer, 'legacy_invalid_character_target');
    }
    const targetError = validateTarget(timer);
    if (targetError) {
        return quarantineRecord(timer, 'legacy_invalid_character_target');
    }
    if (id === 'default' && !timer.characterKey) {
        return quarantineRecord(timer, 'legacy_missing_character_key');
    }
    if (timer.characterKey === undefined && id.startsWith('character:')) {
        return quarantineRecord(timer, 'legacy_invalid_character_target');
    }
    if (numberInRange(timer.intervalMinutes, 1, 180, true) === null
        || typeof timer.prompt !== 'string'
        || timer.prompt.length > MAX_PROMPT_LENGTH
        || (timer.enabled !== undefined && typeof timer.enabled !== 'boolean')) {
        return quarantineRecord(timer, 'legacy_invalid_timer');
    }
    const multipliers = normalizePressureMultipliers(timer.pressureMultipliers);
    if (!multipliers) return quarantineRecord(timer, 'legacy_invalid_timer');

    const sanitized = {
        ...timer,
        intervalMinutes: Number(timer.intervalMinutes),
        pressureLevel: numberInRange(timer.pressureLevel, 0, 20, true) ?? 0,
        pressureMaxLevel: numberInRange(timer.pressureMaxLevel, 0, 20, true) ?? 4,
        pressureMultipliers: multipliers,
    };
    if (sanitized.enabled !== false) {
        const interval = getActualIntervalMinutes(sanitized);
        sanitized.actualIntervalMinutes = interval;
        sanitized.intervalMs = interval * 60 * 1000;
        if (!Number.isFinite(Number(sanitized.nextTriggerAt))
            || Number(sanitized.nextTriggerAt) <= Date.now()) {
            sanitized.startedAt = Date.now();
            sanitized.nextTriggerAt = Date.now() + sanitized.intervalMs;
        }
    }
    return sanitized;
}

function sanitizeStoredTask(task) {
    if (!isPlainObject(task)) return quarantineRecord({}, 'legacy_invalid_schedule');
    if (!Object.prototype.hasOwnProperty.call(task, 'characterKey')) {
        return quarantineRecord(task, 'legacy_missing_character_key');
    }
    const targetError = validateTarget(task, { requireCharacterKey: true });
    if (targetError) return quarantineRecord(task, 'legacy_invalid_character_target');
    if (!isValidTaskSchedule(task)) return quarantineRecord(task, 'legacy_invalid_schedule');
    return task;
}

/**
 * Canonical records are loaded first, so they win over duplicate legacy IDs.
 * A legacy record with a valid stable key is always moved to the key's own
 * canonical ID, never to whichever character happens to be open in a browser.
 */
function normalizeStoredData(input) {
    const source = isPlainObject(input) ? cloneJson(input) : emptyData();
    const normalized = {
        ...source,
        timers: {},
        scheduledTasks: {},
        scheduledTaskOutbox: isPlainObject(source.scheduledTaskOutbox)
            ? source.scheduledTaskOutbox
            : {},
    };
    const entries = Object.entries(isPlainObject(source.timers) ? source.timers : {});
    const canonicalEntries = [];
    const otherEntries = [];

    for (const [id, timer] of entries) {
        const safeTimer = sanitizeStoredTimer(id, timer);
        const isCanonical = typeof safeTimer.characterKey === 'string'
            && id === characterTimerId(safeTimer.characterKey)
            && safeTimer.pausedReason !== 'legacy_invalid_character_target';
        (isCanonical ? canonicalEntries : otherEntries).push([id, safeTimer]);
    }

    for (const [id, timer] of canonicalEntries) {
        setOwnJsonProperty(normalized.timers, id, timer);
    }
    for (const [id, timer] of otherEntries) {
        if (timer.pausedReason === 'legacy_invalid_character_target'
            || timer.pausedReason === 'legacy_invalid_timer'
            || !timer.characterKey) {
            setOwnJsonProperty(normalized.timers, id, timer);
            continue;
        }
        const canonicalId = characterTimerId(timer.characterKey);
        if (!hasOwnJsonProperty(normalized.timers, canonicalId)) {
            setOwnJsonProperty(normalized.timers, canonicalId, {
                ...timer,
                timerScope: 'character',
                migratedFromTimerId: id,
            });
        }
    }

    for (const [id, task] of Object.entries(isPlainObject(source.scheduledTasks) ? source.scheduledTasks : {})) {
        setOwnJsonProperty(normalized.scheduledTasks, id, sanitizeStoredTask(task));
    }

    return {
        data: normalized,
        changed: JSON.stringify(source) !== JSON.stringify(normalized),
    };
}

function stopTimer(id) {
    const timer = activeTimers.get(id);
    if (timer) clearTimeout(timer);
    activeTimers.delete(id);
}

function scheduleTimer(id, config, delayOverride) {
    stopTimer(id);
    if (!config || config.enabled === false || config.pausedReason) return;

    const intervalMs = getActualIntervalMinutes(config) * 60 * 1000;
    let delay = delayOverride;
    if (!Number.isFinite(delay)) {
        const remaining = Number(config.nextTriggerAt) - Date.now();
        delay = remaining > 0 ? remaining : intervalMs;
    }
    delay = Math.max(1, Math.min(delay, 0x7fffffff));
    const timeout = setTimeout(() => {
        try {
            fireTimer(id);
        } catch (error) {
            logError(`Timer "${id}" trigger failed:`, error.message);
            scheduleTimer(id, config, RETRY_DELAY_MS);
        }
    }, delay);
    activeTimers.set(id, timeout);
    log(`Timer "${id}" scheduled in ${Math.ceil(delay / 1000)}s.`);
}

function sendSseEvent(event) {
    if (sseClients.size === 0) return;
    const message = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
    for (const client of Array.from(sseClients)) {
        try {
            client.write(message);
        } catch (_) {
            sseClients.delete(client);
        }
    }
}

function appendQueueEvent(event) {
    const queue = loadQueue();
    if (queue.some(candidate => String(candidate.id) === String(event.id))) {
        return { inserted: false, event };
    }
    if (queue.length >= MAX_QUEUE_EVENTS) throw createQueueFullError();
    const nextQueue = [...queue, event];
    saveQueue(nextQueue);
    pendingEvents.set(String(event.id), event);
    while (pendingEvents.size > MAX_QUEUE_EVENTS) {
        pendingEvents.delete(pendingEvents.keys().next().value);
    }
    sendSseEvent(event);
    return { inserted: true, event };
}

function broadcastOrQueue(eventType, data, options = {}) {
    const event = {
        id: options.id || createEventId(),
        type: eventType,
        data,
        timestamp: options.timestamp || Date.now(),
    };
    appendQueueEvent(event);
    return event;
}

function acknowledgeQueueEvents(eventIds) {
    if (!Array.isArray(eventIds) || eventIds.length === 0) return 0;
    const ids = new Set(eventIds.map(String));
    const queue = loadQueue();
    const nextQueue = queue.filter(event => !ids.has(String(event.id)));
    const removed = queue.length - nextQueue.length;
    if (removed > 0) saveQueue(nextQueue);
    for (const id of ids) pendingEvents.delete(id);
    return removed;
}

function normalizeCharacterReferenceMigration(body) {
    if (!isPlainObject(body)) return { error: 'JSON body is required' };

    const oldKeyResult = normalizeCharacterKey(body.oldCharacterKey);
    if (oldKeyResult.error) return { error: `oldCharacterKey: ${oldKeyResult.error}` };
    const newKeyResult = normalizeCharacterKey(body.newCharacterKey);
    if (newKeyResult.error) return { error: `newCharacterKey: ${newKeyResult.error}` };

    let newCharacterId;
    let hasNewCharacterId = false;
    if (Object.prototype.hasOwnProperty.call(body, 'newCharacterId')) {
        hasNewCharacterId = true;
        if (body.newCharacterId === null || body.newCharacterId === undefined || body.newCharacterId === '') {
            return { error: 'newCharacterId must be a non-empty string or number when provided' };
        }
        const characterIdResult = normalizeCharacterId(body.newCharacterId);
        if (!characterIdResult || characterIdResult.error) {
            return { error: characterIdResult?.error || 'newCharacterId is invalid' };
        }
        newCharacterId = characterIdResult.value;
    }

    let newTimerId;
    let hasNewTimerId = false;
    if (Object.prototype.hasOwnProperty.call(body, 'newTimerId')) {
        hasNewTimerId = true;
        const timerIdResult = normalizeTimerId(body.newTimerId);
        if (timerIdResult.error) return { error: `newTimerId: ${timerIdResult.error}` };
        newTimerId = timerIdResult.value;
    }

    return {
        value: {
            oldCharacterKey: oldKeyResult.value,
            newCharacterKey: newKeyResult.value,
            hasNewCharacterId,
            newCharacterId,
            hasNewTimerId,
            newTimerId,
        },
    };
}

function migrateEventCharacterReference(event, migration) {
    if (!isPlainObject(event)
        || !isPlainObject(event.data)
        || event.data.characterKey !== migration.oldCharacterKey) {
        return { value: event, changed: false };
    }

    const nextEvent = cloneJson(event);
    let changed = false;
    if (nextEvent.data.characterKey !== migration.newCharacterKey) {
        nextEvent.data.characterKey = migration.newCharacterKey;
        changed = true;
    }
    if (migration.hasNewCharacterId
        && nextEvent.data.characterId !== migration.newCharacterId) {
        nextEvent.data.characterId = migration.newCharacterId;
        changed = true;
    }
    if (migration.hasNewTimerId
        && Object.prototype.hasOwnProperty.call(nextEvent.data, 'timerId')
        && nextEvent.data.timerId !== migration.newTimerId) {
        nextEvent.data.timerId = migration.newTimerId;
        changed = true;
    }
    return { value: changed ? nextEvent : event, changed };
}

/**
 * Migrate all durable references in retry-safe phases.
 *
 * queue.json is committed first, then the in-memory polling view is updated,
 * then data.json (scheduled task records and outbox) is committed. There is no
 * cross-file atomic rename, so a data.json failure intentionally leaves the
 * already-safe queue migration in place. Repeating the same request completes
 * only the remaining exact-old-key records and never duplicates an event.
 */
function migrateCharacterReferences(body) {
    const normalized = normalizeCharacterReferenceMigration(body);
    if (normalized.error) {
        const error = new Error(normalized.error);
        error.status = 400;
        throw error;
    }
    const migration = normalized.value;

    // Read both files before the first write. A read failure must not produce a
    // partially informed migration or overwrite an unreadable store.
    const queue = loadQueue();
    const data = loadData();

    let queueCount = 0;
    const nextQueue = queue.map(event => {
        const result = migrateEventCharacterReference(event, migration);
        if (result.changed) queueCount += 1;
        return result.value;
    });

    const nextData = cloneJson(data);
    let outboxCount = 0;
    for (const [eventId, event] of Object.entries(nextData.scheduledTaskOutbox || {})) {
        const result = migrateEventCharacterReference(event, migration);
        if (result.changed) {
            setOwnJsonProperty(nextData.scheduledTaskOutbox, eventId, result.value);
            outboxCount += 1;
        }
    }

    let taskCount = 0;
    for (const [taskId, task] of Object.entries(nextData.scheduledTasks || {})) {
        if (!isPlainObject(task) || task.characterKey !== migration.oldCharacterKey) continue;
        const nextTask = { ...task };
        let changed = false;
        if (nextTask.characterKey !== migration.newCharacterKey) {
            nextTask.characterKey = migration.newCharacterKey;
            changed = true;
        }
        if (migration.hasNewCharacterId
            && nextTask.characterId !== migration.newCharacterId) {
            nextTask.characterId = migration.newCharacterId;
            changed = true;
        }
        if (changed) {
            nextTask.updatedAt = Date.now();
            setOwnJsonProperty(nextData.scheduledTasks, taskId, nextTask);
            taskCount += 1;
        }
    }

    if (queueCount > 0) saveQueue(nextQueue);

    let pendingCount = 0;
    for (const [eventId, event] of Array.from(pendingEvents.entries())) {
        const result = migrateEventCharacterReference(event, migration);
        if (result.changed) {
            pendingEvents.set(eventId, result.value);
            pendingCount += 1;
        }
    }

    if (outboxCount > 0 || taskCount > 0) saveData(nextData);

    return {
        queue: queueCount,
        scheduledTaskOutbox: outboxCount,
        scheduledTasks: taskCount,
        pendingEvents: pendingCount,
    };
}

function timerEventId(id, nextTriggerAt) {
    const [h1, h2] = hashCharacterKey(`${id}\u0000${nextTriggerAt}`);
    return `timer_${h1.toString(36)}_${h2.toString(36)}`;
}

function fireTimer(id) {
    const data = loadData();
    const config = getOwnJsonProperty(data.timers, id);
    if (!config || config.enabled === false || config.pausedReason) {
        stopTimer(id);
        return { fired: false, reason: 'inactive' };
    }

    const expectedTriggerAt = Number(config.nextTriggerAt) || Date.now();
    const pressureLevel = numberInRange(config.pressureLevel, 0, 20, true) ?? 0;
    const actualIntervalMinutes = getActualIntervalMinutes(config);
    const event = broadcastOrQueue('timer_trigger', {
        timerId: id,
        characterKey: config.characterKey ?? null,
        characterId: config.characterId ?? null,
        characterAvatar: config.characterAvatar || '',
        characterName: config.characterName || '',
        prompt: config.prompt || '',
        intervalMinutes: actualIntervalMinutes,
        pressureLevel,
    }, {
        id: timerEventId(id, expectedTriggerAt),
    });

    const nextPressureLevel = Math.min(
        numberInRange(config.pressureMaxLevel, 0, 20, true) ?? 4,
        pressureLevel + 1,
    );
    const nextConfig = {
        ...config,
        pressureLevel: nextPressureLevel,
        lastTriggeredAt: Date.now(),
        updatedAt: Date.now(),
    };
    const nextInterval = getActualIntervalMinutes(nextConfig);
    nextConfig.actualIntervalMinutes = nextInterval;
    nextConfig.intervalMs = nextInterval * 60 * 1000;
    nextConfig.startedAt = Date.now();
    nextConfig.nextTriggerAt = nextConfig.startedAt + nextConfig.intervalMs;

    const nextData = cloneJson(data);
    setOwnJsonProperty(nextData.timers, id, nextConfig);
    saveData(nextData);
    scheduleTimer(id, nextConfig);
    return { fired: true, event, timer: nextConfig };
}

function restoreTimers() {
    let original;
    try {
        original = loadData();
    } catch (error) {
        logError('Could not restore timers:', error.message);
        return;
    }

    const normalized = normalizeStoredData(original);
    let selected = normalized.data;
    if (normalized.changed) {
        try {
            saveData(normalized.data);
        } catch (error) {
            // Preserve old active semantics when a migration/quarantine cannot be
            // durably recorded. A later startup can retry safely.
            logError('Could not persist startup migration; preserving original timers:', error.message);
            selected = original;
        }
    }

    for (const id of Array.from(activeTimers.keys())) stopTimer(id);
    for (const [id, config] of Object.entries(selected.timers || {})) {
        scheduleTimer(id, config);
    }
    log(`Restored ${activeTimers.size} active timer(s).`);
}

function isCharacterScopedRequest(body) {
    return body?.timerScope === 'character'
        || body?.migrateFromTimerId !== undefined
        || body?.characterKey !== undefined
        || (typeof body?.id === 'string' && body.id.startsWith('character:'));
}

function persistTimerRequest(body) {
    const characterScoped = isCharacterScopedRequest(body);
    const data = loadData();
    const sourceId = typeof body?.migrateFromTimerId === 'string'
        ? body.migrateFromTimerId
        : null;

    const provisionalKey = characterScoped && typeof body?.characterKey === 'string'
        ? body.characterKey
        : null;
    const provisionalId = provisionalKey ? characterTimerId(provisionalKey) : body?.id;
    const existing = getOwnJsonProperty(data.timers, provisionalId)
        || (sourceId ? getOwnJsonProperty(data.timers, sourceId) : null);
    const validation = validateTimerPayload(body, existing, characterScoped);
    if (validation.error) {
        const error = new Error(validation.error);
        error.status = 400;
        throw error;
    }
    const normalized = validation.value;
    const targetId = characterScoped
        ? characterTimerId(normalized.characterKey)
        : normalized.requestedId;

    if (characterScoped
        && normalized.requestedId.startsWith('character:')
        && normalized.requestedId !== targetId) {
        const error = new Error('Timer ID does not match characterKey');
        error.status = 409;
        throw error;
    }

    const migrateFromId = normalized.migrateFromTimerId;
    const source = migrateFromId
        ? getOwnJsonProperty(data.timers, migrateFromId)
        : null;
    if (source && migrateFromId !== targetId) {
        if (source.pausedReason === 'legacy_invalid_character_target') {
            const error = new Error('Legacy timer has an invalid character target');
            error.status = 409;
            throw error;
        }
        if (source.characterKey && source.characterKey !== normalized.characterKey) {
            const error = new Error('Legacy timer belongs to a different character');
            error.status = 409;
            throw error;
        }
    }

    const canonicalAlreadyExists = characterScoped
        && migrateFromId
        && migrateFromId !== targetId
        && hasOwnJsonProperty(data.timers, targetId);
    const canonical = getOwnJsonProperty(data.timers, targetId);
    const base = canonicalAlreadyExists
        ? canonical
        : (canonical || source || null);
    const timer = canonicalAlreadyExists
        ? canonical
        : buildTimerConfig(base, normalized, characterScoped);

    const nextData = cloneJson(data);
    if (!isPlainObject(nextData.timers)) nextData.timers = {};
    setOwnJsonProperty(nextData.timers, targetId, timer);
    if (migrateFromId && migrateFromId !== targetId) {
        delete nextData.timers[migrateFromId];
    }

    // Atomic file replacement is the commit point. Runtime timers are untouched
    // if this throws.
    saveData(nextData);

    if (migrateFromId && migrateFromId !== targetId) stopTimer(migrateFromId);
    scheduleTimer(targetId, timer);
    return {
        timerId: targetId,
        timer,
        migratedFromTimerId: migrateFromId && migrateFromId !== targetId
            ? migrateFromId
            : null,
        canonicalWon: canonicalAlreadyExists,
    };
}

function deleteTimer(id) {
    const idResult = normalizeTimerId(id);
    if (idResult.error) {
        const error = new Error(idResult.error);
        error.status = 400;
        throw error;
    }
    const data = loadData();
    if (!hasOwnJsonProperty(data.timers, id)) return false;
    const nextData = cloneJson(data);
    delete nextData.timers[id];
    saveData(nextData);
    stopTimer(id);
    return true;
}

function resetTimer(id) {
    const data = loadData();
    const existing = getOwnJsonProperty(data.timers, id);
    if (!existing) {
        const error = new Error('Timer not found');
        error.status = 404;
        throw error;
    }
    if (existing.enabled === false || existing.pausedReason) {
        return existing;
    }
    const interval = getActualIntervalMinutes(existing);
    const timer = {
        ...existing,
        actualIntervalMinutes: interval,
        intervalMs: interval * 60 * 1000,
        startedAt: Date.now(),
        nextTriggerAt: Date.now() + interval * 60 * 1000,
        updatedAt: Date.now(),
    };
    const nextData = cloneJson(data);
    setOwnJsonProperty(nextData.timers, id, timer);
    saveData(nextData);
    scheduleTimer(id, timer);
    return timer;
}

function validateTimeZone(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 128 || hasControlCharacters(value)) {
        return 'timeZone is invalid';
    }
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
        return null;
    } catch (_) {
        return 'timeZone must be a valid IANA time zone';
    }
}

function isValidTaskSchedule(task) {
    if (typeof task.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(task.time)) {
        return false;
    }
    if (!['daily', 'weekly', 'once'].includes(task.repeatType)) return false;
    if (task.repeatType === 'weekly' && numberInRange(task.weekday, 0, 6, true) === null) {
        return false;
    }
    if (task.repeatType === 'once'
        && (typeof task.date !== 'string'
            || !/^\d{4}-\d{2}-\d{2}$/u.test(task.date)
            || Number.isNaN(new Date(`${task.date}T00:00:00Z`).getTime()))) {
        return false;
    }
    return !validateTimeZone(task.timeZone);
}

function validateTaskPayload(body, existing) {
    if (!isPlainObject(body)) return { error: 'JSON body is required' };
    const idError = validateLegacyTaskId(body.id);
    if (idError) return { error: idError };
    // Keep legacy records manageable, but never allow an unsafe ID to create a
    // new route/storage key. Existing unsafe IDs remain readable, updateable,
    // and deletable so upgrading does not strand user data.
    if (!existing && !SAFE_TASK_ID.test(body.id)) {
        return { error: 'Task ID may contain only letters, numbers, underscores, and hyphens' };
    }
    if (!existing && RESERVED_TASK_IDS.has(body.id)) {
        return { error: 'Task ID is reserved and cannot be used for a new task' };
    }
    const characterIdSource = body.characterId === undefined
        ? existing?.characterId
        : body.characterId;
    const characterIdResult = normalizeCharacterId(characterIdSource);
    if (characterIdResult?.error) return { error: characterIdResult.error };
    const characterKeySource = body.characterKey === undefined
        ? existing?.characterKey
        : body.characterKey;
    if (characterKeySource === undefined || characterKeySource === null || characterKeySource === '') {
        return { error: 'characterKey is required' };
    }
    const keyResult = normalizeCharacterKey(characterKeySource);
    if (keyResult.error) return { error: keyResult.error };
    const prompt = body.prompt === undefined ? (existing?.prompt || '') : body.prompt;
    if (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LENGTH) {
        return { error: `prompt must be a string of at most ${MAX_PROMPT_LENGTH} characters` };
    }
    const task = {
        ...(existing || {}),
        name: body.name === undefined ? (existing?.name || 'Unnamed Task') : String(body.name),
        time: body.time === undefined ? (existing?.time || '09:00') : body.time,
        repeatType: body.repeatType === undefined ? (existing?.repeatType || 'daily') : body.repeatType,
        weekday: body.weekday === undefined ? (existing?.weekday ?? 1) : Number(body.weekday),
        date: body.date === undefined ? (existing?.date || null) : body.date,
        timeZone: body.timeZone === undefined ? (existing?.timeZone || null) : body.timeZone,
        prompt,
        characterId: characterIdResult?.value ?? null,
        characterKey: keyResult.value,
        enabled: body.enabled === undefined ? (existing?.enabled !== false) : body.enabled,
        updatedAt: Date.now(),
    };
    if (task.name.length > 256 || hasControlCharacters(task.name)) {
        return { error: 'name must be at most 256 characters without control characters' };
    }
    if (typeof task.enabled !== 'boolean') return { error: 'enabled must be a boolean' };
    if (!isValidTaskSchedule(task)) return { error: 'Task schedule is invalid' };
    return { value: task };
}

function createSafeTaskId(tasks = {}) {
    let id;
    do {
        id = createEventId('task');
    } while (Object.prototype.hasOwnProperty.call(tasks, id));
    return id;
}

function getZonedParts(date, timeZone) {
    if (!timeZone) {
        return {
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
            hour: date.getHours(),
            minute: date.getMinutes(),
            weekday: date.getDay(),
        };
    }
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
    });
    const values = {};
    for (const part of formatter.formatToParts(date)) {
        if (part.type !== 'literal') values[part.type] = part.value;
    }
    const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
        year: Number(values.year),
        month: Number(values.month),
        day: Number(values.day),
        hour: Number(values.hour),
        minute: Number(values.minute),
        weekday: weekdays[values.weekday],
    };
}

function taskMatchesDate(task, date) {
    if (!task.enabled || task.pausedReason || !isValidTaskSchedule(task)) return false;
    const parts = getZonedParts(date, task.timeZone);
    const currentTime = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
    if (currentTime !== task.time) return false;
    if (task.repeatType === 'weekly') return Number(task.weekday) === parts.weekday;
    if (task.repeatType === 'once') {
        const currentDate = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
        return task.date === currentDate;
    }
    return task.repeatType === 'daily';
}

function scheduledMinuteKey(task, date) {
    const parts = getZonedParts(date, task.timeZone);
    return [
        parts.year,
        String(parts.month).padStart(2, '0'),
        String(parts.day).padStart(2, '0'),
        `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`,
        task.timeZone || 'local',
    ].join('-');
}

function scheduledEventId(taskId, minuteKey) {
    const [h1, h2] = hashCharacterKey(`${taskId}\u0000${minuteKey}`);
    return `task_${h1.toString(36)}_${h2.toString(36)}`;
}

function flushScheduledTaskOutbox() {
    const data = loadData();
    const outbox = data.scheduledTaskOutbox || {};
    const delivered = [];
    for (const [eventId, event] of Object.entries(outbox)) {
        try {
            appendQueueEvent(event);
            delivered.push(eventId);
        } catch (error) {
            if (error.code === 'AUTOPULSE_QUEUE_FULL' || error.code === 'AUTOPULSE_STORAGE_ERROR') {
                break;
            }
            throw error;
        }
    }
    if (delivered.length > 0) {
        const nextData = cloneJson(data);
        for (const eventId of delivered) delete nextData.scheduledTaskOutbox[eventId];
        saveData(nextData);
    }
    return delivered.length;
}

function runScheduledTaskCheck(date = new Date()) {
    const data = loadData();
    const nextData = cloneJson(data);
    let changed = false;

    for (const [id, task] of Object.entries(data.scheduledTasks || {})) {
        if (!taskMatchesDate(task, date)) continue;
        const minuteKey = scheduledMinuteKey(task, date);
        if (task.lastFiredMinute === minuteKey) continue;
        const eventId = scheduledEventId(id, minuteKey);
        setOwnJsonProperty(nextData.scheduledTaskOutbox, eventId, {
            id: eventId,
            type: 'scheduled_task_trigger',
            data: {
                taskId: id,
                taskName: task.name,
                characterKey: task.characterKey ?? null,
                characterId: task.characterId ?? null,
                prompt: task.prompt || '',
            },
            timestamp: date.getTime(),
        });
        setOwnJsonProperty(nextData.scheduledTasks, id, {
            ...getOwnJsonProperty(nextData.scheduledTasks, id),
            lastFiredMinute: minuteKey,
            enabled: task.repeatType === 'once' ? false : task.enabled,
            updatedAt: Date.now(),
        });
        changed = true;
    }

    if (changed) saveData(nextData);
    return flushScheduledTaskOutbox();
}

function startScheduledTaskChecker() {
    if (scheduledTaskChecker) clearInterval(scheduledTaskChecker);
    scheduledTaskChecker = setInterval(() => {
        try {
            runScheduledTaskCheck(new Date());
        } catch (error) {
            logError('Scheduled task check failed:', error.message);
        }
    }, 60 * 1000);
}

function safeJealousyFilePath(characterId) {
    const validation = normalizeCharacterKey(String(characterId ?? ''));
    if (validation.error) {
        const error = new Error(validation.error);
        error.status = 400;
        throw error;
    }
    const [h1, h2] = hashCharacterKey(validation.value);
    return {
        characterId: validation.value,
        filePath: path.join(jealousyConfigDirectory, `character-${h1.toString(36)}-${h2.toString(36)}.json`),
    };
}

function readJealousyConfigRecord(target) {
    const record = readJsonFile(target.filePath, null);
    if (record === null) return null;
    if (!isPlainObject(record) || record.characterId !== target.characterId) {
        const error = createStorageError(
            `Jealousy config identity mismatch for "${target.characterId}"`,
        );
        error.status = 409;
        throw error;
    }
    return record;
}

function deleteJealousyConfigRecord(target) {
    try {
        fs.unlinkSync(target.filePath);
        return true;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw createStorageError('Failed to delete jealousy config', error);
    }
}

/**
 * Safely migrate an independent jealousy configuration.
 *
 * A canonical new-key record always wins. When only the old record exists, the
 * new record is atomically written before old is deleted. A failed write leaves
 * old intact; a failed delete leaves both records, and retry then follows the
 * new-wins branch. This makes every failure point idempotently retryable.
 */
function migrateJealousyConfig(body) {
    if (!isPlainObject(body)) {
        const error = new Error('JSON body is required');
        error.status = 400;
        throw error;
    }
    const oldTarget = safeJealousyFilePath(body.oldCharacterKey);
    const newTarget = safeJealousyFilePath(body.newCharacterKey);

    if (oldTarget.characterId === newTarget.characterId) {
        const current = readJealousyConfigRecord(newTarget);
        return {
            exists: Boolean(current),
            config: current?.config ?? null,
            outcome: current ? 'unchanged' : 'not_found',
            removedOld: false,
        };
    }
    if (oldTarget.filePath === newTarget.filePath) {
        const error = new Error('Character key hash collision; migration was not attempted');
        error.status = 409;
        throw error;
    }

    // Read both before writing or deleting. Any unreadable/corrupt source keeps
    // all existing files untouched for diagnosis and retry.
    const oldRecord = readJealousyConfigRecord(oldTarget);
    const newRecord = readJealousyConfigRecord(newTarget);

    if (newRecord) {
        const removedOld = oldRecord ? deleteJealousyConfigRecord(oldTarget) : false;
        return {
            exists: true,
            config: newRecord.config ?? null,
            outcome: 'new_preserved',
            removedOld,
        };
    }

    if (!oldRecord) {
        return {
            exists: false,
            config: null,
            outcome: 'not_found',
            removedOld: false,
        };
    }

    const serialized = JSON.stringify(oldRecord.config);
    if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > MAX_JEALOUSY_CONFIG_BYTES) {
        const error = new Error(`Jealousy config must be at most ${MAX_JEALOUSY_CONFIG_BYTES} bytes`);
        error.status = 413;
        throw error;
    }
    fs.mkdirSync(jealousyConfigDirectory, { recursive: true });
    atomicWriteJson(newTarget.filePath, {
        characterId: newTarget.characterId,
        config: oldRecord.config,
        updatedAt: Date.now(),
        migratedFromCharacterKey: oldTarget.characterId,
    });
    const removedOld = deleteJealousyConfigRecord(oldTarget);
    return {
        exists: true,
        config: oldRecord.config,
        outcome: 'old_promoted',
        removedOld,
    };
}

function writeJsonResponseError(res, error) {
    const status = error.status
        || (error.code === 'AUTOPULSE_QUEUE_FULL' ? 507 : 503);
    return res.status(status).json({
        success: false,
        error: error.message,
        code: error.code || 'AUTOPULSE_REQUEST_ERROR',
    });
}

async function init(router) {
    log('Initializing server plugin API v3...');
    ensureDataDirectory();
    fs.mkdirSync(jealousyConfigDirectory, { recursive: true });

    router.get('/stream', (req, res) => {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({
            message: 'AutoPulse SSE connected',
            apiVersion: API_VERSION,
            capabilities: CAPABILITIES,
        })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
    });

    router.get('/timers', (_req, res) => {
        try {
            res.json(loadData().timers || {});
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/timers', (req, res) => {
        try {
            const result = persistTimerRequest(req.body);
            res.json({
                success: true,
                apiVersion: API_VERSION,
                capabilities: CAPABILITIES,
                ...result,
            });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.delete('/timers/:id', (req, res) => {
        try {
            res.json({ success: true, removed: deleteTimer(req.params.id) });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/timers/:id/reset', (req, res) => {
        try {
            const timer = resetTimer(req.params.id);
            res.json({ success: true, timerId: req.params.id, timer });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/timers/:id/trigger', (req, res) => {
        try {
            const result = fireTimer(req.params.id);
            if (!result.fired) return res.status(409).json({ success: false, error: result.reason });
            return res.json({ success: true, timerId: req.params.id, event: result.event, timer: result.timer });
        } catch (error) {
            return writeJsonResponseError(res, error);
        }
    });

    router.get('/tasks', (_req, res) => {
        try {
            res.json(loadData().scheduledTasks || {});
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/tasks', (req, res) => {
        try {
            const data = loadData();
            const body = isPlainObject(req.body) ? { ...req.body } : req.body;
            if (isPlainObject(body) && (body.id === undefined || body.id === null || body.id === '')) {
                body.id = createSafeTaskId(data.scheduledTasks);
            }
            const existing = isPlainObject(data.scheduledTasks)
                && typeof body?.id === 'string'
                && Object.prototype.hasOwnProperty.call(data.scheduledTasks, body.id)
                ? data.scheduledTasks[body.id]
                : undefined;
            const validation = validateTaskPayload(body, existing);
            if (validation.error) {
                const error = new Error(validation.error);
                error.status = 400;
                throw error;
            }
            const nextData = cloneJson(data);
            setOwnJsonProperty(nextData.scheduledTasks, body.id, validation.value);
            saveData(nextData);
            res.json({ success: true, taskId: body.id, task: validation.value });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.delete('/tasks/:id', (req, res) => {
        try {
            const idError = validateLegacyTaskId(req.params.id);
            if (idError) {
                const error = new Error(idError);
                error.status = 400;
                throw error;
            }
            const data = loadData();
            const nextData = cloneJson(data);
            const removed = Object.prototype.hasOwnProperty.call(
                nextData.scheduledTasks,
                req.params.id,
            );
            delete nextData.scheduledTasks[req.params.id];
            saveData(nextData);
            res.json({ success: true, removed });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/character-identities/migrate', (req, res) => {
        try {
            const migrated = migrateCharacterReferences(req.body);
            res.json({ success: true, migrated });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.get('/queue', (_req, res) => {
        try {
            res.json(loadQueue());
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.delete('/queue', (_req, res) => {
        try {
            const removed = loadQueue().length;
            const data = loadData();
            const scheduledOutboxSize = Object.keys(data.scheduledTaskOutbox || {}).length;
            if (scheduledOutboxSize > 0) {
                const nextData = cloneJson(data);
                nextData.scheduledTaskOutbox = {};
                saveData(nextData);
            }
            saveQueue([]);
            pendingEvents.clear();
            res.json({ success: true, removed, queueSize: 0 });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/queue/ack', (req, res) => {
        try {
            const removed = acknowledgeQueueEvents(req.body?.eventIds);
            res.json({ success: true, removed });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.get('/pending', (_req, res) => {
        // Reading no longer destructively clears events. The client must ACK
        // after its chat write is durably verified.
        res.json({ events: Array.from(pendingEvents.values()), serverTime: Date.now() });
    });

    router.get('/status', (_req, res) => {
        try {
            const data = loadData();
            let queueSize = null;
            let queueError = null;
            try {
                queueSize = loadQueue().length;
            } catch (error) {
                queueError = error.message;
            }
            res.json({
                apiVersion: API_VERSION,
                capabilities: CAPABILITIES,
                activeTimers: Array.from(activeTimers.keys()),
                sseClients: sseClients.size,
                queueSize,
                queueError,
                timers: data.timers || {},
                scheduledTasks: data.scheduledTasks || {},
            });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.get('/jealousy-configs', (_req, res) => {
        try {
            const configs = {};
            const files = fs.readdirSync(jealousyConfigDirectory)
                .filter(file => /^character-[a-z0-9]+-[a-z0-9]+\.json$/u.test(file))
                .slice(0, 10_000);
            for (const file of files) {
                try {
                    const record = readJsonFile(path.join(jealousyConfigDirectory, file), null);
                    if (isPlainObject(record) && typeof record.characterId === 'string') {
                        setOwnJsonProperty(configs, record.characterId, record.config);
                    }
                } catch (_) { /* skip malformed/unreadable individual records */ }
            }
            res.json({ success: true, configs });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.post('/jealousy-config/migrate', (req, res) => {
        try {
            const result = migrateJealousyConfig(req.body);
            res.json({ success: true, ...result });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.get('/jealousy-config/:charId', (req, res) => {
        try {
            const target = safeJealousyFilePath(req.params.charId);
            let record;
            try {
                record = readJsonFile(target.filePath, null);
            } catch (error) {
                if (error.cause?.code === 'ENOENT') record = null;
                else throw error;
            }
            res.json({ success: true, config: isPlainObject(record) ? record.config : null });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.put('/jealousy-config/:charId', (req, res) => {
        try {
            const target = safeJealousyFilePath(req.params.charId);
            const serialized = JSON.stringify(req.body);
            if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > MAX_JEALOUSY_CONFIG_BYTES) {
                const error = new Error(`Jealousy config must be at most ${MAX_JEALOUSY_CONFIG_BYTES} bytes`);
                error.status = 413;
                throw error;
            }
            fs.mkdirSync(jealousyConfigDirectory, { recursive: true });
            atomicWriteJson(target.filePath, {
                characterId: target.characterId,
                config: req.body,
                updatedAt: Date.now(),
            });
            res.json({ success: true });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    router.delete('/jealousy-config/:charId', (req, res) => {
        try {
            const target = safeJealousyFilePath(req.params.charId);
            try {
                fs.unlinkSync(target.filePath);
            } catch (error) {
                if (error.code !== 'ENOENT') throw createStorageError('Failed to delete jealousy config', error);
            }
            res.json({ success: true });
        } catch (error) {
            writeJsonResponseError(res, error);
        }
    });

    restoreTimers();
    try {
        flushScheduledTaskOutbox();
    } catch (error) {
        logError('Scheduled outbox will retry:', error.message);
    }
    startScheduledTaskChecker();
    log('Server plugin initialized successfully.');
}

async function exit() {
    for (const id of Array.from(activeTimers.keys())) stopTimer(id);
    if (scheduledTaskChecker) {
        clearInterval(scheduledTaskChecker);
        scheduledTaskChecker = null;
    }
    for (const client of sseClients) {
        try { client.end(); } catch (_) { /* ignore */ }
    }
    sseClients.clear();
    pendingEvents.clear();
}

function setDataDirectoryForTests(directory) {
    for (const id of Array.from(activeTimers.keys())) stopTimer(id);
    if (scheduledTaskChecker) {
        clearInterval(scheduledTaskChecker);
        scheduledTaskChecker = null;
    }
    pendingEvents.clear();
    sseClients.clear();
    dataDirectory = path.resolve(directory);
    dataFile = path.join(dataDirectory, 'data.json');
    queueFile = path.join(dataDirectory, 'queue.json');
    jealousyConfigDirectory = path.join(dataDirectory, 'jealousy-configs');
}

module.exports = {
    init,
    exit,
    info: {
        id: PLUGIN_ID,
        name: 'ST-AutoPulse',
        description: 'Durable background timers and scheduled tasks for SillyTavern characters.',
        apiVersion: API_VERSION,
        capabilities: CAPABILITIES,
    },
    __test: {
        API_VERSION,
        CAPABILITIES,
        MAX_QUEUE_EVENTS,
        activeTimers,
        pendingEvents,
        hashCharacterKey,
        characterTimerId,
        normalizeStoredData,
        normalizeCharacterId,
        normalizeCharacterKey,
        validateTimerPayload,
        validateTaskPayload,
        createSafeTaskId,
        getZonedParts,
        taskMatchesDate,
        scheduledMinuteKey,
        persistTimerRequest,
        deleteTimer,
        resetTimer,
        fireTimer,
        restoreTimers,
        loadData,
        saveData,
        loadQueue,
        saveQueue,
        appendQueueEvent,
        acknowledgeQueueEvents,
        migrateCharacterReferences,
        runScheduledTaskCheck,
        flushScheduledTaskOutbox,
        safeJealousyFilePath,
        migrateJealousyConfig,
        atomicWriteJson,
        setDataDirectoryForTests,
        setQuietLogs(value) { quietLogs = Boolean(value); },
        getPaths() {
            return {
                dataDirectory,
                dataFile,
                queueFile,
                jealousyConfigDirectory,
            };
        },
    },
};
