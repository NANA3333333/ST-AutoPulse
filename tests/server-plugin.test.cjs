const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plugin = require('../server-plugin');
const api = plugin.__test;

api.setQuietLogs(true);

function createRouter() {
    const routes = new Map();
    const router = {};
    for (const method of ['get', 'post', 'put', 'delete']) {
        router[method] = (routePath, handler) => {
            routes.set(`${method.toUpperCase()} ${routePath}`, handler);
        };
    }
    router.invoke = (method, routePath, request = {}) => {
        const handler = routes.get(`${method.toUpperCase()} ${routePath}`);
        assert.equal(typeof handler, 'function', `missing route ${method} ${routePath}`);
        const response = {
            statusCode: 200,
            body: undefined,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(body) {
                this.body = body;
                return this;
            },
            writeHead() {},
            write() {},
            end() {},
        };
        handler({
            body: {},
            params: {},
            on() {},
            ...request,
        }, response);
        return response;
    };
    return router;
}

async function setup(t, initialData, initialQueue) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autopulse-server-test-'));
    api.setDataDirectoryForTests(directory);
    fs.mkdirSync(directory, { recursive: true });
    if (initialData !== undefined) api.saveData(initialData);
    if (initialQueue !== undefined) api.saveQueue(initialQueue);
    const router = createRouter();
    await plugin.init(router);
    t.after(async () => {
        await plugin.exit();
        fs.rmSync(directory, { recursive: true, force: true });
    });
    return { directory, router, paths: api.getPaths() };
}

function timerBody(characterKey, overrides = {}) {
    const id = api.characterTimerId(characterKey);
    return {
        id,
        timerScope: 'character',
        characterKey,
        characterId: characterKey,
        characterName: characterKey,
        intervalMinutes: 30,
        prompt: `Message ${characterKey}`,
        enabled: true,
        ...overrides,
    };
}

test('1. reports API v3 and character timer capability', async t => {
    const { router } = await setup(t);
    const response = router.invoke('GET', '/status');
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.apiVersion, 3);
    assert.ok(response.body.capabilities.includes('character_timers_v1'));
    assert.ok(response.body.capabilities.includes('character_identity_migration_v1'));
    assert.ok(response.body.capabilities.includes('jealousy_config_migration_v1'));
    assert.equal(plugin.info.apiVersion, 3);
});

test('2. stable double hash matches the browser contract', () => {
    assert.equal(api.characterTimerId('avatar:Alice.png'), 'character:85cuaj:19pqih3');
    assert.equal(api.characterTimerId('profile:Alice|hello'), 'character:c20fnc:raqz4c');
    assert.equal(api.characterTimerId('角色🌙'), 'character:1cs8kp2:5dyqpm');
});

test('3. an unscoped legacy default remains a singleton', async t => {
    const { router } = await setup(t);
    let response = router.invoke('POST', '/timers', {
        body: { id: 'default', characterId: 1, intervalMinutes: 10, prompt: 'A', enabled: true },
    });
    assert.equal(response.statusCode, 200);
    response = router.invoke('POST', '/timers', {
        body: { id: 'default', characterId: 2, intervalMinutes: 20, prompt: 'B', enabled: true },
    });
    assert.equal(response.statusCode, 200);
    const timers = api.loadData().timers;
    assert.deepEqual(Object.keys(timers), ['default']);
    assert.equal(timers.default.characterId, '2');
    assert.equal(timers.default.prompt, 'B');
});

test('4. two character-scoped timers run independently', async t => {
    const { router } = await setup(t);
    const alice = timerBody('alice');
    const bob = timerBody('bob', { intervalMinutes: 45 });
    assert.equal(router.invoke('POST', '/timers', { body: alice }).statusCode, 200);
    assert.equal(router.invoke('POST', '/timers', { body: bob }).statusCode, 200);
    assert.deepEqual(
        new Set(Object.keys(api.loadData().timers)),
        new Set([alice.id, bob.id]),
    );
    assert.ok(api.activeTimers.has(alice.id));
    assert.ok(api.activeTimers.has(bob.id));
});

test('5. updating one character neither duplicates nor resets an unchanged countdown', async t => {
    const { router } = await setup(t);
    const body = timerBody('alice');
    router.invoke('POST', '/timers', { body });
    const before = api.loadData().timers[body.id].nextTriggerAt;
    router.invoke('POST', '/timers', { body: { ...body, prompt: 'Updated text' } });
    const timers = api.loadData().timers;
    assert.equal(Object.keys(timers).length, 1);
    assert.equal(timers[body.id].nextTriggerAt, before);
    assert.equal(timers[body.id].prompt, 'Updated text');
});

test('6. resetting Alice does not alter Bob countdown', async t => {
    const { router } = await setup(t);
    const alice = timerBody('alice');
    const bob = timerBody('bob');
    router.invoke('POST', '/timers', { body: alice });
    router.invoke('POST', '/timers', { body: bob });
    const before = api.loadData().timers;
    const bobNext = before[bob.id].nextTriggerAt;
    const aliceNext = before[alice.id].nextTriggerAt;
    await new Promise(resolve => setTimeout(resolve, 3));
    assert.equal(router.invoke('POST', '/timers/:id/reset', {
        params: { id: alice.id },
    }).statusCode, 200);
    const after = api.loadData().timers;
    assert.ok(after[alice.id].nextTriggerAt > aliceNext);
    assert.equal(after[bob.id].nextTriggerAt, bobNext);
});

test('7. triggering Alice queues only Alice and leaves Bob state alone', async t => {
    const { router } = await setup(t);
    const alice = timerBody('alice');
    const bob = timerBody('bob');
    router.invoke('POST', '/timers', { body: alice });
    router.invoke('POST', '/timers', { body: bob });
    const bobBefore = api.loadData().timers[bob.id];
    const response = router.invoke('POST', '/timers/:id/trigger', {
        params: { id: alice.id },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(api.loadQueue().length, 1);
    assert.equal(api.loadQueue()[0].data.characterKey, 'alice');
    assert.deepEqual(api.loadData().timers[bob.id], bobBefore);
});

test('8. a stable legacy timer migrates atomically to its canonical ID', async t => {
    const { router } = await setup(t);
    router.invoke('POST', '/timers', {
        body: { id: 'legacy-alice', characterId: 1, intervalMinutes: 15, prompt: 'old', enabled: true },
    });
    const body = timerBody('alice', { migrateFromTimerId: 'legacy-alice', prompt: 'new' });
    const response = router.invoke('POST', '/timers', { body });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.timerId, body.id);
    assert.equal(response.body.migratedFromTimerId, 'legacy-alice');
    assert.equal(api.loadData().timers['legacy-alice'], undefined);
    assert.equal(api.loadData().timers[body.id].prompt, 'new');
});

test('9. migration rejects a source belonging to another stable character', async t => {
    const bobLegacy = {
        timers: {
            'legacy-bob': {
                characterKey: 'bob',
                characterId: '2',
                intervalMinutes: 30,
                prompt: 'B',
                enabled: false,
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    };
    const { router } = await setup(t, bobLegacy);
    const response = router.invoke('POST', '/timers', {
        body: timerBody('alice', { migrateFromTimerId: api.characterTimerId('bob') }),
    });
    assert.equal(response.statusCode, 409);
    assert.match(response.body.error, /different character/u);
});

test('10. canonical stored timer wins over a duplicate stable legacy record', async t => {
    const id = api.characterTimerId('alice');
    const data = {
        timers: {
            [id]: {
                characterKey: 'alice',
                intervalMinutes: 40,
                prompt: 'canonical',
                enabled: false,
            },
            'legacy-alice': {
                characterKey: 'alice',
                intervalMinutes: 10,
                prompt: 'legacy',
                enabled: false,
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    };
    await setup(t, data);
    const timers = api.loadData().timers;
    assert.deepEqual(Object.keys(timers), [id]);
    assert.equal(timers[id].prompt, 'canonical');
    assert.equal(timers[id].intervalMinutes, 40);
});

test('11. a no-key default is quarantined on startup', async t => {
    await setup(t, {
        timers: {
            default: { characterId: 0, intervalMinutes: 30, prompt: 'legacy', enabled: true },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    });
    const timer = api.loadData().timers.default;
    assert.equal(timer.enabled, false);
    assert.equal(timer.pausedReason, 'legacy_missing_character_key');
    assert.equal(api.activeTimers.has('default'), false);
});

test('12. a quarantined no-key default can be claimed once by a character', async t => {
    const { router } = await setup(t, {
        timers: {
            default: {
                characterId: 0,
                intervalMinutes: 30,
                prompt: 'legacy',
                enabled: false,
                pausedReason: 'legacy_missing_character_key',
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    });
    const alice = timerBody('alice', { migrateFromTimerId: 'default' });
    const first = router.invoke('POST', '/timers', { body: alice });
    assert.equal(first.statusCode, 200);
    assert.equal(api.loadData().timers.default, undefined);
    const bob = timerBody('bob', { migrateFromTimerId: 'default' });
    const second = router.invoke('POST', '/timers', { body: bob });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(
        new Set(Object.keys(api.loadData().timers)),
        new Set([alice.id, bob.id]),
    );
});

test('13. invalid stored character key is retained under its original ID and quarantined', async t => {
    await setup(t, {
        timers: {
            dangerous: {
                characterKey: `bad\u0000key`,
                intervalMinutes: 30,
                prompt: '',
                enabled: true,
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    });
    const timers = api.loadData().timers;
    assert.deepEqual(Object.keys(timers), ['dangerous']);
    assert.equal(timers.dangerous.enabled, false);
    assert.equal(timers.dangerous.pausedReason, 'legacy_invalid_character_target');
});

test('14. invalid stored scheduled-task target is quarantined without being renamed', async t => {
    await setup(t, {
        timers: {},
        scheduledTasks: {
            morning: {
                time: '09:00',
                repeatType: 'daily',
                characterKey: 'avatar:alice.png',
                characterId: 'x'.repeat(129),
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });
    const task = api.loadData().scheduledTasks.morning;
    assert.equal(task.enabled, false);
    assert.equal(task.pausedReason, 'legacy_invalid_character_target');
});

test('14a. legacy numeric-only scheduled task is quarantined and never emitted', async t => {
    await setup(t, {
        timers: {},
        scheduledTasks: {
            legacy: {
                name: 'Legacy',
                time: '09:00',
                repeatType: 'daily',
                characterId: '0',
                prompt: 'must not move after a character reorder',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });
    const task = api.loadData().scheduledTasks.legacy;
    assert.equal(task.enabled, false);
    assert.equal(task.pausedReason, 'legacy_missing_character_key');
    api.runScheduledTaskCheck(new Date('2026-07-27T09:00:00Z'));
    assert.deepEqual(api.loadQueue(), []);
});

test('14b. scheduled-task API requires a stable character key', async t => {
    const { router } = await setup(t);
    const response = router.invoke('POST', '/tasks', {
        body: {
            id: 'numeric-only',
            name: 'Numeric only',
            time: '09:00',
            repeatType: 'daily',
            characterId: '0',
            prompt: 'unsafe legacy target',
            enabled: true,
        },
    });
    assert.equal(response.statusCode, 400);
    assert.match(response.body.error, /characterKey is required/u);
    assert.deepEqual(api.loadData().scheduledTasks, {});
});

test('15. oversized and control-character targets are rejected, never truncated', async t => {
    const { router } = await setup(t);
    let response = router.invoke('POST', '/timers', {
        body: timerBody('x'.repeat(513)),
    });
    assert.equal(response.statusCode, 400);
    response = router.invoke('POST', '/timers', {
        body: timerBody('alice', { characterId: 'bad\nid' }),
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(api.loadData().timers, {});
});

test('16. invalid intervals and oversized prompts are rejected without timer storms', async t => {
    const { router } = await setup(t);
    for (const intervalMinutes of [0, -1, 181, 1.5, Number.NaN]) {
        const response = router.invoke('POST', '/timers', {
            body: timerBody(`character-${String(intervalMinutes)}`, { intervalMinutes }),
        });
        assert.equal(response.statusCode, 400);
    }
    const response = router.invoke('POST', '/timers', {
        body: timerBody('alice', { prompt: 'p'.repeat(20_001) }),
    });
    assert.equal(response.statusCode, 400);
    assert.equal(api.activeTimers.size, 0);
});

test('17. failed migration write preserves the old active timer and config', async t => {
    const { router, paths } = await setup(t);
    router.invoke('POST', '/timers', {
        body: { id: 'default', characterId: 0, intervalMinutes: 30, prompt: 'legacy', enabled: true },
    });
    assert.ok(api.activeTimers.has('default'));
    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.dataFile) {
            const error = new Error('simulated disk failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    const alice = timerBody('alice', { migrateFromTimerId: 'default' });
    const response = router.invoke('POST', '/timers', { body: alice });
    fs.renameSync = renameSync;
    assert.equal(response.statusCode, 503);
    assert.ok(api.activeTimers.has('default'));
    assert.equal(api.activeTimers.has(alice.id), false);
    assert.equal(api.loadData().timers.default.prompt, 'legacy');
});

test('18. JSON persistence leaves no temporary file after an atomic commit', async t => {
    const { directory } = await setup(t);
    api.saveData({
        timers: {},
        scheduledTasks: {},
        scheduledTaskOutbox: {},
        marker: 'committed',
    });
    assert.equal(api.loadData().marker, 'committed');
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.includes('.tmp-')), []);
});

test('19. malformed queues fail closed and preserve the original bytes', async t => {
    const { paths } = await setup(t);
    for (const source of ['{bad json', '{}', '[null]']) {
        fs.writeFileSync(paths.queueFile, source);
        assert.throws(() => api.loadQueue(), error => error.code === 'AUTOPULSE_STORAGE_ERROR');
        assert.equal(fs.readFileSync(paths.queueFile, 'utf8'), source);
    }
});

test('20. a data read I/O failure is surfaced and never overwritten', async t => {
    const { paths } = await setup(t);
    fs.rmSync(paths.dataFile, { force: true });
    fs.mkdirSync(paths.dataFile);
    assert.throws(() => api.loadData(), error => error.code === 'AUTOPULSE_STORAGE_ERROR');
    assert.equal(fs.statSync(paths.dataFile).isDirectory(), true);
});

test('21. queue ACK removes disk and in-memory copies while reads are non-destructive', async t => {
    const { router } = await setup(t);
    api.appendQueueEvent({ id: 'one', type: 'x', data: {}, timestamp: 1 });
    api.appendQueueEvent({ id: 'two', type: 'x', data: {}, timestamp: 2 });
    assert.equal(router.invoke('GET', '/pending').body.events.length, 2);
    assert.equal(router.invoke('GET', '/pending').body.events.length, 2);
    const ack = router.invoke('POST', '/queue/ack', { body: { eventIds: ['one'] } });
    assert.equal(ack.body.removed, 1);
    assert.deepEqual(api.loadQueue().map(event => event.id), ['two']);
    assert.deepEqual(Array.from(api.pendingEvents.keys()), ['two']);
});

test('21a. DELETE queue clears disk and pending memory and is idempotent', async t => {
    const { router } = await setup(t);
    api.appendQueueEvent({ id: 'one', type: 'x', data: {}, timestamp: 1 });
    api.appendQueueEvent({ id: 'two', type: 'x', data: {}, timestamp: 2 });
    api.saveData({
        ...api.loadData(),
        scheduledTaskOutbox: {
            'scheduled:waiting': {
                id: 'scheduled:waiting',
                type: 'scheduled_task_trigger',
                data: { taskId: 'waiting' },
                timestamp: 3,
            },
        },
    });

    const cleared = router.invoke('DELETE', '/queue');
    assert.equal(cleared.statusCode, 200);
    assert.deepEqual(cleared.body, { success: true, removed: 2, queueSize: 0 });
    assert.deepEqual(api.loadQueue(), []);
    assert.equal(api.pendingEvents.size, 0);
    assert.deepEqual(router.invoke('GET', '/pending').body.events, []);
    assert.equal(router.invoke('GET', '/status').body.queueSize, 0);
    assert.deepEqual(api.loadData().scheduledTaskOutbox, {});

    const repeated = router.invoke('DELETE', '/queue');
    assert.deepEqual(repeated.body, { success: true, removed: 0, queueSize: 0 });
});

test('21b. failed DELETE queue preserves durable and pending copies for retry', async t => {
    const { router, paths } = await setup(t);
    api.appendQueueEvent({ id: 'one', type: 'x', data: {}, timestamp: 1 });
    api.appendQueueEvent({ id: 'two', type: 'x', data: {}, timestamp: 2 });
    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.queueFile) {
            const error = new Error('simulated queue clear failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });

    const failed = router.invoke('DELETE', '/queue');
    fs.renameSync = renameSync;
    assert.equal(failed.statusCode, 503);
    assert.deepEqual(api.loadQueue().map(event => event.id), ['one', 'two']);
    assert.deepEqual(Array.from(api.pendingEvents.keys()), ['one', 'two']);

    const retried = router.invoke('DELETE', '/queue');
    assert.deepEqual(retried.body, { success: true, removed: 2, queueSize: 0 });
});

test('21c. failed scheduled-outbox clear preserves every queued copy for retry', async t => {
    const { router, paths } = await setup(t);
    api.appendQueueEvent({ id: 'one', type: 'x', data: {}, timestamp: 1 });
    api.saveData({
        ...api.loadData(),
        scheduledTaskOutbox: {
            'scheduled:waiting': {
                id: 'scheduled:waiting',
                type: 'scheduled_task_trigger',
                data: { taskId: 'waiting' },
                timestamp: 2,
            },
        },
    });
    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.dataFile) {
            const error = new Error('simulated scheduled outbox clear failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });

    const failed = router.invoke('DELETE', '/queue');
    fs.renameSync = renameSync;
    assert.equal(failed.statusCode, 503);
    assert.deepEqual(api.loadQueue().map(event => event.id), ['one']);
    assert.deepEqual(Array.from(api.pendingEvents.keys()), ['one']);
    assert.deepEqual(Object.keys(api.loadData().scheduledTaskOutbox), ['scheduled:waiting']);

    const retried = router.invoke('DELETE', '/queue');
    assert.deepEqual(retried.body, { success: true, removed: 1, queueSize: 0 });
    assert.deepEqual(api.loadData().scheduledTaskOutbox, {});
});

test('22. a full durable queue rejects a new event without dropping old events', async t => {
    await setup(t);
    const queue = Array.from({ length: api.MAX_QUEUE_EVENTS }, (_, index) => ({
        id: `event-${index}`,
        type: 'test',
        data: {},
        timestamp: index,
    }));
    api.saveQueue(queue);
    assert.throws(
        () => api.appendQueueEvent({ id: 'overflow', type: 'test', data: {}, timestamp: 999 }),
        error => error.code === 'AUTOPULSE_QUEUE_FULL',
    );
    assert.equal(api.loadQueue().length, api.MAX_QUEUE_EVENTS);
    assert.equal(api.loadQueue().some(event => event.id === 'overflow'), false);
});

test('23. transient queue write failure leaves the prior queue intact for retry', async t => {
    const { paths } = await setup(t);
    api.saveQueue([{ id: 'durable', type: 'test', data: {}, timestamp: 1 }]);
    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.queueFile) {
            const error = new Error('simulated disk failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    assert.throws(
        () => api.appendQueueEvent({ id: 'retry-me', type: 'test', data: {}, timestamp: 2 }),
        error => error.code === 'AUTOPULSE_STORAGE_ERROR',
    );
    fs.renameSync = renameSync;
    assert.deepEqual(api.loadQueue().map(event => event.id), ['durable']);
});

test('24. restart restores the saved remaining countdown instead of a full interval', async t => {
    const nextTriggerAt = Date.now() + 15_000;
    const id = api.characterTimerId('alice');
    await setup(t, {
        timers: {
            [id]: {
                characterKey: 'alice',
                timerScope: 'character',
                characterId: '1',
                intervalMinutes: 30,
                prompt: '',
                enabled: true,
                nextTriggerAt,
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    });
    assert.ok(api.activeTimers.has(id));
    assert.equal(api.loadData().timers[id].nextTriggerAt, nextTriggerAt);
    assert.ok(api.activeTimers.get(id)._idleTimeout <= 15_000);
    assert.ok(api.activeTimers.get(id)._idleTimeout > 10_000);
});

test('25. an expired stored countdown is rescheduled without an immediate event storm', async t => {
    const id = api.characterTimerId('alice');
    await setup(t, {
        timers: {
            [id]: {
                characterKey: 'alice',
                timerScope: 'character',
                characterId: '1',
                intervalMinutes: 1,
                prompt: '',
                enabled: true,
                nextTriggerAt: Date.now() - 86_400_000,
            },
        },
        scheduledTasks: {},
        scheduledTaskOutbox: {},
    });
    assert.ok(api.loadData().timers[id].nextTriggerAt > Date.now());
    assert.deepEqual(api.loadQueue(), []);
    assert.ok(api.activeTimers.get(id)._idleTimeout > 50_000);
});

test('26. weekly tasks correctly accept and fire on Sunday (weekday zero)', async t => {
    await setup(t, {
        timers: {},
        scheduledTasks: {
            sunday: {
                name: 'Sunday',
                time: '12:34',
                repeatType: 'weekly',
                weekday: 0,
                timeZone: 'UTC',
                characterKey: 'avatar:sunday.png',
                characterId: '1',
                prompt: 'hello',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });
    api.runScheduledTaskCheck(new Date('2026-07-26T12:34:00Z'));
    const queue = api.loadQueue();
    assert.equal(queue.length, 1);
    assert.equal(queue[0].data.taskId, 'sunday');
});

test('27. scheduled matching honors the task IANA time zone', async t => {
    await setup(t);
    const task = {
        time: '00:00',
        repeatType: 'weekly',
        weekday: 0,
        timeZone: 'Asia/Tokyo',
        enabled: true,
    };
    const instant = new Date('2026-07-25T15:00:00Z');
    assert.equal(api.taskMatchesDate(task, instant), true);
    assert.equal(api.getZonedParts(instant, 'UTC').weekday, 6);
    assert.equal(api.getZonedParts(instant, 'Asia/Tokyo').weekday, 0);
});

test('28. scheduled outbox retry is idempotent across partial persistence failure', async t => {
    const { paths } = await setup(t, {
        timers: {},
        scheduledTasks: {
            daily: {
                name: 'Daily',
                time: '08:00',
                repeatType: 'daily',
                timeZone: 'UTC',
                characterKey: 'avatar:daily.png',
                characterId: '1',
                prompt: 'hello',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });
    const renameSync = fs.renameSync;
    let targetWrites = 0;
    fs.renameSync = (source, destination) => {
        if (destination === paths.dataFile || destination === paths.queueFile) {
            targetWrites += 1;
            if (targetWrites === 3) {
                const error = new Error('fail after queue commit');
                error.code = 'EIO';
                throw error;
            }
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    assert.throws(
        () => api.runScheduledTaskCheck(new Date('2026-07-27T08:00:00Z')),
        error => error.code === 'AUTOPULSE_STORAGE_ERROR',
    );
    fs.renameSync = renameSync;
    assert.equal(api.loadQueue().length, 1);
    assert.equal(Object.keys(api.loadData().scheduledTaskOutbox).length, 1);
    assert.equal(api.flushScheduledTaskOutbox(), 1);
    assert.equal(api.loadQueue().length, 1);
    assert.equal(Object.keys(api.loadData().scheduledTaskOutbox).length, 0);
});

test('29. jealousy config identifiers are bounded and hashed into safe filenames', async t => {
    const { router, paths } = await setup(t);
    const traversal = router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: '../outside' },
        body: { chance: 0 },
    });
    assert.equal(traversal.statusCode, 200);
    const files = fs.readdirSync(paths.jealousyConfigDirectory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^character-[a-z0-9]+-[a-z0-9]+\.json$/u);
    assert.equal(fs.existsSync(path.join(paths.dataDirectory, 'outside.json')), false);
    const longStableKey = `avatar:${'x'.repeat(300)}.png`;
    const longKeyWrite = router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: longStableKey },
        body: { model: 'test' },
    });
    assert.equal(longKeyWrite.statusCode, 200);
    const oversized = router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'x'.repeat(513) },
        body: {},
    });
    assert.equal(oversized.statusCode, 400);
    const read = router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: '../outside' },
    });
    assert.deepEqual(read.body.config, { chance: 0 });
    const longKeyRead = router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: longStableKey },
    });
    assert.deepEqual(longKeyRead.body.config, { model: 'test' });
});

test('30. character identity migration updates only exact stable-key references and is idempotent', async t => {
    const { router } = await setup(t);
    const oldQueueEvent = {
        id: 'queue-old',
        type: 'timer_trigger',
        data: {
            characterKey: 'avatar:old.png',
            characterId: '0',
            timerId: 'character:old',
        },
        timestamp: 1,
    };
    const numericOnlyEvent = {
        id: 'queue-numeric',
        type: 'timer_trigger',
        data: { characterId: '0', timerId: 'default' },
        timestamp: 2,
    };
    const otherEvent = {
        id: 'queue-other',
        type: 'timer_trigger',
        data: { characterKey: 'avatar:other.png', characterId: '1' },
        timestamp: 3,
    };
    api.saveQueue([oldQueueEvent, numericOnlyEvent, otherEvent]);
    api.saveData({
        timers: {},
        scheduledTasks: {
            matching: {
                name: 'Matching',
                time: '09:00',
                repeatType: 'daily',
                characterKey: 'avatar:old.png',
                characterId: '0',
                enabled: true,
            },
            numericOnly: {
                name: 'Numeric only',
                time: '10:00',
                repeatType: 'daily',
                characterId: '0',
                enabled: false,
            },
        },
        scheduledTaskOutbox: {
            outboxOld: {
                id: 'outboxOld',
                type: 'scheduled_task_trigger',
                data: { characterKey: 'avatar:old.png', characterId: '0' },
                timestamp: 4,
            },
        },
    });
    api.pendingEvents.set('queue-old', structuredClone(oldQueueEvent));
    api.pendingEvents.set('pending-only', {
        id: 'pending-only',
        type: 'timer_trigger',
        data: { characterKey: 'avatar:old.png', characterId: '0', timerId: 'character:old' },
        timestamp: 5,
    });
    api.pendingEvents.set('queue-numeric', structuredClone(numericOnlyEvent));

    const request = {
        oldCharacterKey: 'avatar:old.png',
        newCharacterKey: 'avatar:new.png',
        newCharacterId: 7,
        newTimerId: 'character:new',
    };
    const first = router.invoke('POST', '/character-identities/migrate', { body: request });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.body.migrated, {
        queue: 1,
        scheduledTaskOutbox: 1,
        scheduledTasks: 1,
        pendingEvents: 2,
    });

    const queue = api.loadQueue();
    assert.deepEqual(queue[0].data, {
        characterKey: 'avatar:new.png',
        characterId: '7',
        timerId: 'character:new',
    });
    assert.deepEqual(queue[1], numericOnlyEvent);
    assert.deepEqual(queue[2], otherEvent);
    const data = api.loadData();
    assert.equal(data.scheduledTasks.matching.characterKey, 'avatar:new.png');
    assert.equal(data.scheduledTasks.matching.characterId, '7');
    assert.equal(data.scheduledTasks.numericOnly.characterKey, undefined);
    assert.equal(data.scheduledTaskOutbox.outboxOld.data.characterKey, 'avatar:new.png');
    assert.equal(data.scheduledTaskOutbox.outboxOld.data.characterId, '7');
    assert.equal(api.pendingEvents.get('pending-only').data.characterKey, 'avatar:new.png');
    assert.equal(api.pendingEvents.get('pending-only').data.timerId, 'character:new');
    assert.deepEqual(api.pendingEvents.get('queue-numeric'), numericOnlyEvent);

    const second = router.invoke('POST', '/character-identities/migrate', { body: request });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.body.migrated, {
        queue: 0,
        scheduledTaskOutbox: 0,
        scheduledTasks: 0,
        pendingEvents: 0,
    });
});

test('31. character migration leaves every store untouched when the queue commit fails', async t => {
    const { router, paths } = await setup(t);
    const event = {
        id: 'old-event',
        type: 'timer_trigger',
        data: { characterKey: 'old', characterId: '0' },
        timestamp: 1,
    };
    api.saveQueue([event]);
    api.saveData({
        timers: {},
        scheduledTasks: {
            oldTask: {
                name: 'Old',
                time: '09:00',
                repeatType: 'daily',
                characterKey: 'old',
                characterId: '0',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });
    api.pendingEvents.set(event.id, structuredClone(event));

    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.queueFile) {
            const error = new Error('simulated queue migration failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    const request = { oldCharacterKey: 'old', newCharacterKey: 'new', newCharacterId: '9' };
    const failed = router.invoke('POST', '/character-identities/migrate', { body: request });
    fs.renameSync = renameSync;

    assert.equal(failed.statusCode, 503);
    assert.equal(api.loadQueue()[0].data.characterKey, 'old');
    assert.equal(api.loadData().scheduledTasks.oldTask.characterKey, 'old');
    assert.equal(api.pendingEvents.get(event.id).data.characterKey, 'old');

    const retried = router.invoke('POST', '/character-identities/migrate', { body: request });
    assert.equal(retried.statusCode, 200);
    assert.equal(api.loadQueue()[0].data.characterKey, 'new');
    assert.equal(api.loadData().scheduledTasks.oldTask.characterKey, 'new');
    assert.equal(api.pendingEvents.get(event.id).data.characterKey, 'new');
});

test('32. character migration resumes safely after queue commits but data commit fails', async t => {
    const { router, paths } = await setup(t);
    const event = {
        id: 'old-event',
        type: 'timer_trigger',
        data: { characterKey: 'old', characterId: '0' },
        timestamp: 1,
    };
    api.saveQueue([event]);
    api.saveData({
        timers: {},
        scheduledTasks: {
            oldTask: {
                name: 'Old',
                time: '09:00',
                repeatType: 'daily',
                characterKey: 'old',
                characterId: '0',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {
            oldOutbox: {
                id: 'oldOutbox',
                type: 'scheduled_task_trigger',
                data: { characterKey: 'old', characterId: '0' },
                timestamp: 2,
            },
        },
    });
    api.pendingEvents.set(event.id, structuredClone(event));

    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === paths.dataFile) {
            const error = new Error('simulated data migration failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    const request = { oldCharacterKey: 'old', newCharacterKey: 'new', newCharacterId: '9' };
    const failed = router.invoke('POST', '/character-identities/migrate', { body: request });
    fs.renameSync = renameSync;

    assert.equal(failed.statusCode, 503);
    assert.equal(api.loadQueue()[0].data.characterKey, 'new');
    assert.equal(api.pendingEvents.get(event.id).data.characterKey, 'new');
    assert.equal(api.loadData().scheduledTasks.oldTask.characterKey, 'old');
    assert.equal(api.loadData().scheduledTaskOutbox.oldOutbox.data.characterKey, 'old');

    const retried = router.invoke('POST', '/character-identities/migrate', { body: request });
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.body.migrated.queue, 0);
    assert.equal(retried.body.migrated.scheduledTasks, 1);
    assert.equal(retried.body.migrated.scheduledTaskOutbox, 1);
    assert.equal(api.loadData().scheduledTasks.oldTask.characterKey, 'new');
    assert.equal(api.loadData().scheduledTaskOutbox.oldOutbox.data.characterKey, 'new');
});

test('33. jealousy migration promotes old-only config and repeated calls are harmless', async t => {
    const { router } = await setup(t);
    assert.equal(router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
        body: { model: 'flash', apiKey: 'secret' },
    }).statusCode, 200);

    const body = { oldCharacterKey: 'old-key', newCharacterKey: 'new-key' };
    const first = router.invoke('POST', '/jealousy-config/migrate', { body });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.outcome, 'old_promoted');
    assert.equal(first.body.exists, true);
    assert.equal(first.body.removedOld, true);
    assert.deepEqual(first.body.config, { model: 'flash', apiKey: 'secret' });
    assert.equal(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, null);
    assert.deepEqual(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'new-key' },
    }).body.config, { model: 'flash', apiKey: 'secret' });

    const second = router.invoke('POST', '/jealousy-config/migrate', { body });
    assert.equal(second.statusCode, 200);
    assert.equal(second.body.outcome, 'new_preserved');
    assert.equal(second.body.removedOld, false);
    assert.deepEqual(second.body.config, { model: 'flash', apiKey: 'secret' });
});

test('34. jealousy migration preserves an existing new-key config and removes only old', async t => {
    const { router } = await setup(t);
    router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
        body: { model: 'old-model' },
    });
    router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'new-key' },
        body: { model: 'canonical-new-model' },
    });

    const response = router.invoke('POST', '/jealousy-config/migrate', {
        body: { oldCharacterKey: 'old-key', newCharacterKey: 'new-key' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.outcome, 'new_preserved');
    assert.equal(response.body.removedOld, true);
    assert.deepEqual(response.body.config, { model: 'canonical-new-model' });
    assert.equal(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, null);
    assert.deepEqual(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'new-key' },
    }).body.config, { model: 'canonical-new-model' });
});

test('35. jealousy migration write failure retains old for a clean retry', async t => {
    const { router } = await setup(t);
    router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
        body: { model: 'old-model' },
    });
    const newPath = api.safeJealousyFilePath('new-key').filePath;
    const renameSync = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (destination === newPath) {
            const error = new Error('simulated jealousy write failure');
            error.code = 'EIO';
            throw error;
        }
        return renameSync(source, destination);
    };
    t.after(() => { fs.renameSync = renameSync; });
    const body = { oldCharacterKey: 'old-key', newCharacterKey: 'new-key' };
    const failed = router.invoke('POST', '/jealousy-config/migrate', { body });
    fs.renameSync = renameSync;

    assert.equal(failed.statusCode, 503);
    assert.deepEqual(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, { model: 'old-model' });
    assert.equal(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'new-key' },
    }).body.config, null);

    const retried = router.invoke('POST', '/jealousy-config/migrate', { body });
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.body.outcome, 'old_promoted');
    assert.equal(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, null);
});

test('36. jealousy migration delete failure leaves two safe copies and retry keeps new', async t => {
    const { router } = await setup(t);
    router.invoke('PUT', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
        body: { model: 'old-model' },
    });
    const oldPath = api.safeJealousyFilePath('old-key').filePath;
    const unlinkSync = fs.unlinkSync;
    fs.unlinkSync = target => {
        if (target === oldPath) {
            const error = new Error('simulated jealousy delete failure');
            error.code = 'EIO';
            throw error;
        }
        return unlinkSync(target);
    };
    t.after(() => { fs.unlinkSync = unlinkSync; });
    const body = { oldCharacterKey: 'old-key', newCharacterKey: 'new-key' };
    const failed = router.invoke('POST', '/jealousy-config/migrate', { body });
    fs.unlinkSync = unlinkSync;

    assert.equal(failed.statusCode, 503);
    assert.deepEqual(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, { model: 'old-model' });
    assert.deepEqual(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'new-key' },
    }).body.config, { model: 'old-model' });

    const retried = router.invoke('POST', '/jealousy-config/migrate', { body });
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.body.outcome, 'new_preserved');
    assert.equal(retried.body.removedOld, true);
    assert.equal(router.invoke('GET', '/jealousy-config/:charId', {
        params: { charId: 'old-key' },
    }).body.config, null);
});

test('37. task API generates safe IDs and rejects unsafe IDs for new records', async t => {
    const { router } = await setup(t);
    const base = {
        name: 'Safe task',
        time: '09:00',
        repeatType: 'daily',
        characterKey: 'avatar:alice.png',
        characterId: '0',
        prompt: 'hello',
        enabled: true,
    };
    const generated = router.invoke('POST', '/tasks', { body: base });
    assert.equal(generated.statusCode, 200);
    assert.match(generated.body.taskId, /^[A-Za-z0-9_-]+$/u);
    assert.ok(api.loadData().scheduledTasks[generated.body.taskId]);

    const maliciousId = `task_'"><img src=x onerror=alert(1)>`;
    const rejected = router.invoke('POST', '/tasks', {
        body: { ...base, id: maliciousId },
    });
    assert.equal(rejected.statusCode, 400);
    assert.match(rejected.body.error, /letters, numbers, underscores, and hyphens/u);
    assert.equal(api.loadData().scheduledTasks[maliciousId], undefined);

    const reserved = router.invoke('POST', '/tasks', {
        body: { ...base, id: '__proto__' },
    });
    assert.equal(reserved.statusCode, 400);
    assert.match(reserved.body.error, /reserved/u);
    assert.equal(Object.prototype.hasOwnProperty.call(api.loadData().scheduledTasks, '__proto__'), false);
});

test('38. legacy unsafe task IDs remain readable, updateable, and deletable', async t => {
    const { router } = await setup(t);
    const legacyId = `legacy_/\n'"><img src=x onerror=alert(1)>`;
    api.saveData({
        timers: {},
        scheduledTasks: {
            [legacyId]: {
                name: 'Legacy unsafe ID',
                time: '09:00',
                repeatType: 'daily',
                characterKey: 'avatar:alice.png',
                characterId: '0',
                prompt: 'before',
                enabled: true,
            },
        },
        scheduledTaskOutbox: {},
    });

    const listed = router.invoke('GET', '/tasks');
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.body[legacyId].prompt, 'before');
    const updated = router.invoke('POST', '/tasks', {
        body: { id: legacyId, prompt: 'after', characterId: '1' },
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(api.loadData().scheduledTasks[legacyId].prompt, 'after');
    assert.equal(api.loadData().scheduledTasks[legacyId].characterId, '1');
    const deleted = router.invoke('DELETE', '/tasks/:id', {
        params: { id: legacyId },
    });
    assert.equal(deleted.statusCode, 200);
    assert.equal(deleted.body.removed, true);
    assert.equal(api.loadData().scheduledTasks[legacyId], undefined);
});

test('39. a pre-upgrade reserved task ID remains an own record without prototype mutation', async t => {
    const scheduledTasks = JSON.parse(`{
        "__proto__": {
            "name": "Legacy reserved ID",
            "time": "09:00",
            "repeatType": "daily",
            "characterKey": "avatar:alice.png",
            "characterId": "0",
            "prompt": "before",
            "enabled": true
        }
    }`);
    const { router } = await setup(t, {
        timers: {},
        scheduledTasks,
        scheduledTaskOutbox: {},
    });
    const listed = router.invoke('GET', '/tasks');
    assert.equal(Object.prototype.hasOwnProperty.call(listed.body, '__proto__'), true);
    assert.equal(Object.getPrototypeOf(listed.body), Object.prototype);

    const updated = router.invoke('POST', '/tasks', {
        body: { id: '__proto__', prompt: 'after' },
    });
    assert.equal(updated.statusCode, 200);
    const stored = api.loadData().scheduledTasks;
    assert.equal(Object.prototype.hasOwnProperty.call(stored, '__proto__'), true);
    assert.equal(stored.__proto__.prompt, 'after');
    assert.equal(Object.getPrototypeOf(stored), Object.prototype);

    const deleted = router.invoke('DELETE', '/tasks/:id', {
        params: { id: '__proto__' },
    });
    assert.equal(deleted.statusCode, 200);
    assert.equal(deleted.body.removed, true);
    assert.equal(Object.prototype.hasOwnProperty.call(api.loadData().scheduledTasks, '__proto__'), false);
});

test('40. every reserved timer ID survives create, persist, restart, update, restart, and delete', async t => {
    const { router, paths } = await setup(t);
    const reservedIds = ['__proto__', 'constructor', 'prototype'];

    for (const id of reservedIds) {
        const response = router.invoke('POST', '/timers', {
            body: {
                id,
                intervalMinutes: 30,
                prompt: `reserved timer ${id}`,
                enabled: true,
            },
        });
        assert.equal(response.statusCode, 200, id);
        assert.equal(response.body.timerId, id);
    }

    const stored = api.loadData().timers;
    assert.deepEqual(Object.keys(stored).sort(), [...reservedIds].sort());
    for (const id of reservedIds) {
        assert.equal(Object.prototype.hasOwnProperty.call(stored, id), true, id);
        assert.equal(stored[id].prompt, `reserved timer ${id}`);
        assert.equal(api.activeTimers.has(id), true);
    }
    const raw = JSON.parse(fs.readFileSync(paths.dataFile, 'utf8'));
    for (const id of reservedIds) {
        assert.equal(Object.prototype.hasOwnProperty.call(raw.timers, id), true, id);
    }

    await plugin.exit();
    const restartedRouter = createRouter();
    await plugin.init(restartedRouter);
    const restored = api.loadData().timers;
    assert.deepEqual(Object.keys(restored).sort(), [...reservedIds].sort());
    for (const id of reservedIds) {
        assert.equal(Object.prototype.hasOwnProperty.call(restored, id), true, id);
        assert.equal(restored[id].prompt, `reserved timer ${id}`);
        assert.equal(api.activeTimers.has(id), true);
    }

    for (const id of reservedIds) {
        const updated = restartedRouter.invoke('POST', '/timers', {
            body: {
                id,
                intervalMinutes: 45,
                prompt: `updated after restart ${id}`,
                enabled: true,
            },
        });
        assert.equal(updated.statusCode, 200, id);
        assert.equal(updated.body.timerId, id);
    }
    const updatedData = api.loadData().timers;
    const updatedRaw = JSON.parse(fs.readFileSync(paths.dataFile, 'utf8')).timers;
    for (const id of reservedIds) {
        assert.equal(Object.prototype.hasOwnProperty.call(updatedData, id), true, id);
        assert.equal(updatedData[id].prompt, `updated after restart ${id}`);
        assert.equal(Object.prototype.hasOwnProperty.call(updatedRaw, id), true, id);
        assert.equal(updatedRaw[id].prompt, `updated after restart ${id}`);
    }

    await plugin.exit();
    const updatedRestartRouter = createRouter();
    await plugin.init(updatedRestartRouter);
    const updatedAfterRestart = api.loadData().timers;
    for (const id of reservedIds) {
        assert.equal(Object.prototype.hasOwnProperty.call(updatedAfterRestart, id), true, id);
        assert.equal(updatedAfterRestart[id].prompt, `updated after restart ${id}`);
        assert.equal(api.activeTimers.has(id), true);
    }

    for (const id of reservedIds) {
        const removed = updatedRestartRouter.invoke('DELETE', '/timers/:id', {
            params: { id },
        });
        assert.equal(removed.statusCode, 200, id);
        assert.equal(removed.body.removed, true, id);
        assert.equal(Object.prototype.hasOwnProperty.call(api.loadData().timers, id), false, id);
        assert.equal(api.activeTimers.has(id), false, id);
    }
    const deletedRaw = JSON.parse(fs.readFileSync(paths.dataFile, 'utf8')).timers;
    assert.deepEqual(Object.keys(api.loadData().timers), []);
    assert.deepEqual(Object.keys(deletedRaw), []);
});

test('41. every reserved jealousy key survives create, list, restart, update, restart, and delete', async t => {
    const { router, paths } = await setup(t);
    const reservedKeys = ['__proto__', 'constructor', 'prototype'];
    for (const key of reservedKeys) {
        const response = router.invoke('PUT', '/jealousy-config/:charId', {
            params: { charId: key },
            body: { key, model: `model-${key}` },
        });
        assert.equal(response.statusCode, 200, key);
    }

    const firstList = router.invoke('GET', '/jealousy-configs');
    assert.equal(firstList.statusCode, 200);
    assert.equal(Object.getPrototypeOf(firstList.body.configs), Object.prototype);
    assert.deepEqual(Object.keys(firstList.body.configs).sort(), [...reservedKeys].sort());
    for (const key of reservedKeys) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(firstList.body.configs, key),
            true,
            key,
        );
        assert.deepEqual(firstList.body.configs[key], { key, model: `model-${key}` });
    }
    const serialized = JSON.parse(JSON.stringify(firstList.body));
    assert.deepEqual(Object.keys(serialized.configs).sort(), [...reservedKeys].sort());
    assert.equal(fs.readdirSync(paths.jealousyConfigDirectory).length, 3);

    await plugin.exit();
    const restartedRouter = createRouter();
    await plugin.init(restartedRouter);
    const secondList = restartedRouter.invoke('GET', '/jealousy-configs');
    assert.equal(secondList.statusCode, 200);
    assert.deepEqual(Object.keys(secondList.body.configs).sort(), [...reservedKeys].sort());
    for (const key of reservedKeys) {
        assert.deepEqual(secondList.body.configs[key], { key, model: `model-${key}` });
        const individual = restartedRouter.invoke('GET', '/jealousy-config/:charId', {
            params: { charId: key },
        });
        assert.deepEqual(individual.body.config, { key, model: `model-${key}` });
    }

    for (const key of reservedKeys) {
        const updated = restartedRouter.invoke('PUT', '/jealousy-config/:charId', {
            params: { charId: key },
            body: { key, model: `updated-${key}` },
        });
        assert.equal(updated.statusCode, 200, key);
    }
    const updatedList = restartedRouter.invoke('GET', '/jealousy-configs');
    assert.equal(updatedList.statusCode, 200);
    for (const key of reservedKeys) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(updatedList.body.configs, key),
            true,
            key,
        );
        assert.deepEqual(updatedList.body.configs[key], { key, model: `updated-${key}` });
    }

    await plugin.exit();
    const updatedRestartRouter = createRouter();
    await plugin.init(updatedRestartRouter);
    const updatedAfterRestart = updatedRestartRouter.invoke('GET', '/jealousy-configs');
    assert.equal(updatedAfterRestart.statusCode, 200);
    for (const key of reservedKeys) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(updatedAfterRestart.body.configs, key),
            true,
            key,
        );
        assert.deepEqual(updatedAfterRestart.body.configs[key], { key, model: `updated-${key}` });
        const individual = updatedRestartRouter.invoke('GET', '/jealousy-config/:charId', {
            params: { charId: key },
        });
        assert.deepEqual(individual.body.config, { key, model: `updated-${key}` });
    }

    for (const key of reservedKeys) {
        const removed = updatedRestartRouter.invoke('DELETE', '/jealousy-config/:charId', {
            params: { charId: key },
        });
        assert.equal(removed.statusCode, 200, key);
        assert.equal(removed.body.success, true, key);
        const individual = updatedRestartRouter.invoke('GET', '/jealousy-config/:charId', {
            params: { charId: key },
        });
        assert.equal(individual.body.config, null, key);
    }
    const deletedList = updatedRestartRouter.invoke('GET', '/jealousy-configs');
    assert.equal(deletedList.statusCode, 200);
    assert.deepEqual(Object.keys(deletedList.body.configs), []);
    assert.deepEqual(fs.readdirSync(paths.jealousyConfigDirectory), []);
});
