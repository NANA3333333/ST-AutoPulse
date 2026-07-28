const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const STYLE = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
const MODULE_NAME = 'ST-AutoPulse';

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function response(payload, { ok = true, status = 200, statusText = 'OK' } = {}) {
    return {
        ok,
        status,
        statusText,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
    };
}

function makeDomElement(tagName = 'div') {
    const attributes = new Map();
    const listeners = new Map();
    const element = {
        tagName: String(tagName).toUpperCase(),
        className: '',
        id: '',
        title: '',
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        children: [],
        parentNode: null,
        parentElement: null,
        style: {
            removeProperty(property) {
                delete this[property];
            },
        },
        setAttribute(name, value) {
            const text = String(value);
            attributes.set(String(name), text);
            if (name === 'class') this.className = text;
            if (name === 'id') this.id = text;
            if (name === 'title') this.title = text;
            this[String(name)] = text;
        },
        getAttribute(name) {
            if (name === 'class') return this.className || null;
            if (name === 'id') return this.id || null;
            return attributes.get(String(name)) ?? null;
        },
        appendChild(child) {
            child.parentNode = this;
            child.parentElement = this;
            this.children.push(child);
            return child;
        },
        removeChild(child) {
            const index = this.children.indexOf(child);
            if (index >= 0) this.children.splice(index, 1);
            child.parentNode = null;
            child.parentElement = null;
            return child;
        },
        remove() {
            this.parentNode?.removeChild?.(this);
        },
        contains(candidate) {
            if (candidate === this) return true;
            return this.children.some(child => child.contains?.(candidate));
        },
        addEventListener(type, listener) {
            const list = listeners.get(type) || [];
            list.push(listener);
            listeners.set(type, list);
        },
        async emit(type, properties = {}) {
            const event = {
                target: this,
                currentTarget: this,
                stopPropagation() {},
                preventDefault() {},
                ...properties,
            };
            for (const listener of listeners.get(type) || []) {
                await listener.call(this, event);
            }
        },
        querySelector(selector) {
            return findDomElement(this, selector);
        },
        querySelectorAll(selector) {
            return findDomElements(this, selector);
        },
        getBoundingClientRect() {
            return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
        },
        scrollIntoView() {},
        focus() {},
    };
    Object.defineProperty(element, 'firstChild', {
        get() {
            return this.children[0] || null;
        },
    });
    element.classList = {
        add(...names) {
            const classes = new Set(element.className.split(/\s+/).filter(Boolean));
            names.forEach(name => classes.add(name));
            element.className = [...classes].join(' ');
        },
        remove(...names) {
            const removed = new Set(names);
            element.className = element.className
                .split(/\s+/)
                .filter(name => name && !removed.has(name))
                .join(' ');
        },
        contains(name) {
            return element.className.split(/\s+/).includes(name);
        },
        toggle(name, force) {
            const enabled = force ?? !this.contains(name);
            if (enabled) this.add(name);
            else this.remove(name);
            return enabled;
        },
    };
    return element;
}

function domElementMatches(element, selector) {
    if (selector.startsWith('.')) {
        return element.className.split(/\s+/).includes(selector.slice(1));
    }
    if (selector.startsWith('#')) return element.id === selector.slice(1);
    return element.tagName.toLowerCase() === selector.toLowerCase();
}

function findDomElements(root, selector) {
    const matches = [];
    for (const child of root.children || []) {
        if (domElementMatches(child, selector)) matches.push(child);
        matches.push(...findDomElements(child, selector));
    }
    return matches;
}

function findDomElement(root, selector) {
    return findDomElements(root, selector)[0] || null;
}

function makeDocument() {
    const body = makeDomElement('body');
    return {
        activeElement: null,
        body,
        querySelector(selector) {
            return findDomElement(body, selector);
        },
        getElementById(id) {
            return findDomElement(body, `#${id}`);
        },
        addEventListener() {},
        removeEventListener() {},
        createElement(tagName) {
            return makeDomElement(tagName);
        },
    };
}

function makeContext({
    characterId = 0,
    groupId = null,
    chatId = 'alice-chat',
    characters = [
        {
            name: 'Alice',
            avatar: 'Alice.png',
            chat: 'alice-chat',
            description: 'kind',
            personality: 'steady',
        },
        {
            name: 'Bob',
            avatar: 'Bob.png',
            chat: 'bob-chat',
            description: 'brisk',
            personality: 'direct',
        },
    ],
    settings = null,
    chat = [{ is_user: true, mes: 'hello' }],
} = {}) {
    return {
        characterId,
        groupId,
        chatId,
        characters,
        chat,
        name1: 'User',
        name2: characters[characterId]?.name || 'Character',
        extensionSettings: settings ? { [MODULE_NAME]: settings } : {},
        saveSettingsDebounced() {},
        getRequestHeaders() {
            return { 'Content-Type': 'application/json' };
        },
        getThumbnailUrl(_type, avatar) {
            return `/thumbnail/${avatar}`;
        },
        async generateQuietPrompt() {
            return 'hello from character';
        },
        addOneMessage() {},
        async saveChat() {},
        eventTypes: {
            MESSAGE_RECEIVED: 'message_received',
        },
        eventSource: {
            async emit() {},
            on() {},
        },
    };
}

function makeHarness(context = makeContext(), fetchImpl = async () => response({}), selectorValues = {}, testMode = true) {
    function makeJqueryObject(selector) {
        let jqueryObject;
        jqueryObject = new Proxy({}, {
            get(_target, property) {
                if (property === 'length') return 1;
                if (property === 'prop' || property === 'val') {
                    return function valueMethod(value) {
                        if (arguments.length === 0) return selectorValues[selector];
                        selectorValues[selector] = value;
                        return jqueryObject;
                    };
                }
                return () => jqueryObject;
            },
        });
        return jqueryObject;
    }
    const document = makeDocument();
    const sandbox = {
        __ctx: context,
        __AUTOPULSE_TEST_MODE__: testMode,
        console: { log() {}, warn() {}, error() {} },
        structuredClone,
        fetch: (...args) => sandbox.__fetch(...args),
        __fetch: fetchImpl,
        SillyTavern: { getContext: () => sandbox.__ctx },
        toastr: { info() {}, warning() {}, error() {}, success() {} },
        Notification: function Notification() {},
        window: {
            location: { origin: 'http://localhost' },
            innerWidth: 1024,
            innerHeight: 768,
            addEventListener() {},
            removeEventListener() {},
        },
        document,
        URL,
        Math: Object.create(Math),
        Date,
        Promise,
        Map,
        Set,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Error,
        TypeError,
        JSON,
        encodeURIComponent,
        setTimeout: (fn) => {
            if (typeof fn === 'function') fn();
            return 1;
        },
        clearTimeout() {},
        setInterval: () => 1,
        clearInterval() {},
        requestAnimationFrame: (fn) => fn(),
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
        $: selector => makeJqueryObject(selector),
        jQuery: () => {},
    };
    sandbox.window.document = document;
    sandbox.window.getComputedStyle = sandbox.getComputedStyle;
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox, { filename: 'index.js' });
    const api = sandbox.__AutoPulseTestExports;
    return {
        api,
        sandbox,
        get context() { return sandbox.__ctx; },
        setContext(next) { sandbox.__ctx = next; },
        setFetch(next) { sandbox.__fetch = next; },
    };
}

test('timer config defaults to disabled and 30 minutes', () => {
    const { api } = makeHarness();
    assert.deepEqual({ ...api.normalizeTimerConfig() }, {
        enabled: false,
        intervalMinutes: 30,
        prompt: '',
    });
});

test('timer config clamps interval and prompt length', () => {
    const { api } = makeHarness();
    assert.equal(api.normalizeTimerConfig({ intervalMinutes: -5 }).intervalMinutes, 1);
    assert.equal(api.normalizeTimerConfig({ intervalMinutes: 999 }).intervalMinutes, 180);
    assert.equal(api.normalizeTimerConfig({ prompt: 'x'.repeat(25000) }).prompt.length, 20000);
});

test('character timer ID is deterministic and URL-safe', () => {
    const { api } = makeHarness();
    const first = api.makeCharacterTimerId('avatar:Alice.png');
    assert.equal(first, api.makeCharacterTimerId('avatar:Alice.png'));
    assert.match(first, /^character:[0-9a-z]+:[0-9a-z]+$/);
});

test('different stable keys produce different timer IDs', () => {
    const { api } = makeHarness();
    assert.notEqual(
        api.makeCharacterTimerId('avatar:Alice.png'),
        api.makeCharacterTimerId('avatar:Bob.png'),
    );
});

test('avatar identity is normalized across slash variants', () => {
    const { api } = makeHarness();
    assert.equal(api.normalizeAvatarIdentity('\\cards\\\\Alice.png'), 'cards/Alice.png');
});

test('avatar key survives character list reordering', () => {
    const ctx = makeContext();
    const harness = makeHarness(ctx);
    const alice = harness.api.getCharacterDescriptor();
    harness.setContext(makeContext({
        characterId: 1,
        characters: [ctx.characters[1], ctx.characters[0]],
        chatId: 'alice-chat',
    }));
    const reorderedAlice = harness.api.getCharacterDescriptor();
    assert.equal(alice.characterKey, reorderedAlice.characterKey);
    assert.equal(alice.timerId, reorderedAlice.timerId);
});

test('profile fallback survives reordering when avatar is absent', () => {
    const alice = { name: 'Alice', avatar: '', chat: 'a', description: 'kind', personality: 'steady' };
    const bob = { name: 'Bob', avatar: '', chat: 'b', description: 'brisk', personality: 'direct' };
    const harness = makeHarness(makeContext({ characterId: 0, characters: [alice, bob] }));
    const first = harness.api.getCharacterDescriptor();
    harness.setContext(makeContext({ characterId: 1, characters: [bob, alice], chatId: 'a' }));
    assert.equal(first.characterKey, harness.api.getCharacterDescriptor().characterKey);
});

test('fresh installation starts at migration v1 and does not inherit a timer', () => {
    const { api } = makeHarness();
    const settings = api.getSettings();
    const config = api.getCharacterTimerConfig(api.getCharacterDescriptor());
    assert.equal(settings.characterTimerMigrationVersion, 1);
    assert.equal(config.enabled, false);
    assert.equal(settings.characterTimerMigrationPending, null);
});

test('legacy singleton settings are claimed only by the initial character', () => {
    const legacy = { enabled: true, intervalMinutes: 17, prompt: 'legacy', lastTimerId: 'default' };
    const harness = makeHarness(makeContext({ settings: legacy }));
    const alice = harness.api.getCharacterDescriptor();
    const aliceConfig = harness.api.getCharacterTimerConfig(alice);
    assert.equal(aliceConfig.enabled, true);
    assert.equal(aliceConfig.intervalMinutes, 17);
    assert.equal(harness.api.getSettings().characterTimerMigrationKey, alice.characterKey);

    harness.setContext(makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: harness.api.getSettings(),
    }));
    const bobConfig = harness.api.getCharacterTimerConfig(harness.api.getCharacterDescriptor());
    assert.equal(bobConfig.enabled, false);
});

test('Alice → Bob → Alice restores independent local settings', () => {
    const harness = makeHarness();
    const alice = harness.api.getCharacterDescriptor();
    harness.api.updateCharacterTimerConfig({ enabled: true, intervalMinutes: 11, prompt: 'A' }, alice);
    const shared = harness.api.getSettings();
    harness.setContext(makeContext({ characterId: 1, chatId: 'bob-chat', settings: shared }));
    const bob = harness.api.getCharacterDescriptor();
    harness.api.updateCharacterTimerConfig({ enabled: true, intervalMinutes: 22, prompt: 'B' }, bob);
    harness.setContext(makeContext({ characterId: 0, chatId: 'alice-chat', settings: shared }));
    assert.equal(harness.api.getCharacterTimerConfig(harness.api.getCharacterDescriptor()).intervalMinutes, 11);
    assert.equal(shared.characterTimers[bob.characterKey].intervalMinutes, 22);
});

test('group chats cannot acquire a private character timer', () => {
    const { api } = makeHarness(makeContext({ groupId: 'group-1' }));
    assert.equal(api.getCharacterDescriptor(), null);
});

test('v3 payload contains canonical character scope fields', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const payload = api.buildCharacterTimerPayload(descriptor, {
        enabled: true,
        intervalMinutes: 12,
        prompt: 'ping',
    });
    assert.equal(payload.id, descriptor.timerId);
    assert.equal(payload.timerScope, 'character');
    assert.equal(payload.characterKey, descriptor.characterKey);
    assert.equal(payload.characterId, '0');
});

test('server capability requires API v3 and character_timers_v1', () => {
    const { api } = makeHarness();
    assert.equal(api.serverSupportsCharacterTimers({ apiVersion: 3, capabilities: ['character_timers_v1'] }), true);
    assert.equal(api.serverSupportsCharacterTimers({ apiVersion: 2, capabilities: ['character_timers_v1'] }), false);
    assert.equal(api.serverSupportsCharacterTimers({ apiVersion: 3, capabilities: [] }), false);
});

test('stable legacy characterKey wins migration ownership', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const status = {
        timers: {
            oldAlice: { characterKey: descriptor.characterKey, characterId: '99' },
            default: { pausedReason: 'legacy_missing_character_key' },
        },
    };
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, api.getSettings()), 'oldAlice');
});

test('quarantined default belongs only to provisional migration character', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const settings = api.getSettings();
    settings.characterTimerMigrationKey = descriptor.characterKey;
    const status = { timers: { default: { pausedReason: 'legacy_missing_character_key' } } };
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, settings), 'default');
    settings.characterTimerMigrationKey = 'avatar:someone-else.png';
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, settings), null);
});

test('quarantined default blocks unsafe numeric characterId inference', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const settings = api.getSettings();
    settings.characterTimerMigrationKey = 'avatar:someone-else.png';
    const status = {
        timers: {
            default: { pausedReason: 'legacy_missing_character_key' },
            numericGuess: { characterId: descriptor.characterId },
        },
    };
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, settings), null);
});

test('stable Bob timer remains selectable beside a quarantined default', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const status = {
        timers: {
            default: { pausedReason: 'legacy_missing_character_key' },
            bobStable: { characterKey: descriptor.characterKey },
        },
    };
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, api.getSettings()), 'bobStable');
});

test('invalid legacy target is excluded from owner inference', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    const status = {
        timers: {
            broken: {
                characterId: descriptor.characterId,
                pausedReason: 'legacy_invalid_character_target',
            },
        },
    };
    assert.equal(api.selectLegacyMigrationCandidate(status, descriptor, api.getSettings()), null);
});

test('existing canonical timer never requests migration', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    assert.equal(api.selectLegacyMigrationCandidate({
        timers: {
            [descriptor.timerId]: { characterKey: descriptor.characterKey },
            default: { pausedReason: 'legacy_missing_character_key' },
        },
    }, descriptor, api.getSettings()), null);
});

test('same timer writes serialize and 10→20→30 coalesces to latest', async () => {
    const first = deferred();
    const calls = [];
    const harness = makeHarness(undefined, async (_url, options) => {
        calls.push(JSON.parse(options.body));
        if (calls.length === 1) return first.promise;
        return response({ timer: { enabled: true, nextTriggerAt: Date.now() + 1000 } });
    });
    const id = 'character:test:test';
    const p1 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 10 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 10 } });
    const p2 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 20 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 20 } });
    const p3 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 30 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 30 } });
    await Promise.resolve();
    assert.equal(calls.length, 1);
    first.resolve(response({ timer: { enabled: true, nextTriggerAt: Date.now() + 1000 } }));
    await Promise.all([p1, p2, p3]);
    assert.deepEqual(calls.map(call => call.intervalMinutes), [10, 30]);
    assert.equal(harness.api.__getState().syncQueueSize, 0);
});

test('different character timer IDs may sync concurrently', async () => {
    const gates = [deferred(), deferred()];
    let calls = 0;
    const { api } = makeHarness(undefined, async () => gates[calls++].promise);
    const p1 = api.enqueueTimerSync('character:a:a', { id: 'character:a:a' }, {});
    const p2 = api.enqueueTimerSync('character:b:b', { id: 'character:b:b' }, {});
    await Promise.resolve();
    assert.equal(calls, 2);
    gates[0].resolve(response({}));
    gates[1].resolve(response({}));
    await Promise.all([p1, p2]);
});

test('failed migration retries with newest queued state and preserves intent', async () => {
    const first = deferred();
    const calls = [];
    const { api } = makeHarness(undefined, async (_url, options) => {
        calls.push(JSON.parse(options.body));
        if (calls.length === 1) return first.promise;
        return response({ timer: { enabled: true } });
    });
    const id = 'character:a:a';
    const p1 = api.enqueueTimerSync(id, {
        id,
        intervalMinutes: 10,
        migrateFromTimerId: 'default',
    }, {});
    const p2 = api.enqueueTimerSync(id, { id, intervalMinutes: 44 }, {});
    first.reject(new Error('temporary write failure'));
    await Promise.all([p1, p2]);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].intervalMinutes, 44);
    assert.equal(calls[1].migrateFromTimerId, 'default');
});

test('in-flight response cannot repaint countdown after rapid role switch', async () => {
    const gate = deferred();
    const harness = makeHarness(undefined, async () => gate.promise);
    const alice = harness.api.getCharacterDescriptor();
    const config = harness.api.updateCharacterTimerConfig({ enabled: true, intervalMinutes: 10 }, alice);
    const sync = harness.api.syncTimerToServer({ descriptor: alice, config, force: true });
    harness.setContext(makeContext({ characterId: 1, chatId: 'bob-chat', settings: harness.api.getSettings() }));
    gate.resolve(response({ timer: { enabled: true, nextTriggerAt: Date.now() + 999999 } }));
    await sync;
    assert.equal(harness.api.__getState().nextTriggerTime, null);
});

test('local OFF overrides stale server ON during reconcile', async () => {
    const writes = [];
    const harness = makeHarness(undefined, async (url, options) => {
        if (url.endsWith('/timers')) writes.push(JSON.parse(options.body));
        return response({ timer: { enabled: false } });
    });
    const descriptor = harness.api.getCharacterDescriptor();
    const status = {
        apiVersion: 3,
        capabilities: ['character_timers_v1'],
        timers: {
            [descriptor.timerId]: {
                enabled: true,
                intervalMinutes: 30,
                prompt: '',
                characterKey: descriptor.characterKey,
            },
        },
    };
    await harness.api.reconcileCurrentCharacterTimer(status);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].enabled, false);
});

test('visiting a new disabled character does not create a server timer', async () => {
    let calls = 0;
    const harness = makeHarness(undefined, async () => {
        calls++;
        return response({});
    });
    const descriptor = harness.api.getCharacterDescriptor();
    const result = await harness.api.syncTimerToServer({ descriptor });
    assert.equal(result, true);
    assert.equal(calls, 0);
});

test('reset response is ignored after switching to another role', async () => {
    const gate = deferred();
    const harness = makeHarness(undefined, async () => gate.promise);
    const reset = harness.api.resetServerTimer();
    harness.setContext(makeContext({ characterId: 1, chatId: 'bob-chat', settings: harness.api.getSettings() }));
    gate.resolve(response({ timer: { enabled: true, nextTriggerAt: Date.now() + 500000 } }));
    await reset;
    assert.equal(harness.api.__getState().nextTriggerTime, null);
});

test('event stable characterKey beats stale numeric index', () => {
    const { api } = makeHarness();
    const descriptor = api.getCharacterDescriptor();
    assert.equal(api.eventTargetsCurrentCharacter({
        data: { characterKey: descriptor.characterKey, characterId: '99' },
    }), true);
    assert.equal(api.eventTargetsCurrentCharacter({
        data: { characterKey: 'avatar:other.png', characterId: descriptor.characterId },
    }), false);
});

test('untargeted legacy queue event is never consumed by an arbitrary private chat', () => {
    const { api } = makeHarness();
    assert.equal(api.eventTargetsCurrentCharacter({ data: {} }), false);
    assert.equal(api.eventTargetsCurrentCharacter({}), false);
});

test('numeric-only legacy event is quarantined even when array index currently matches', () => {
    const { api } = makeHarness();
    assert.equal(api.eventTargetsCurrentCharacter({
        type: 'scheduled_task_trigger',
        data: { characterId: '0' },
    }), false);
    assert.equal(api.eventTargetsCurrentCharacter({
        type: 'timer_trigger',
        data: { characterId: '0' },
    }), false);
});

test('offline numeric-only legacy event is explicitly acknowledged and dropped', async () => {
    const acknowledgements = [];
    const { api } = makeHarness(undefined, async (url, options) => {
        if (url.endsWith('/queue') && (!options || options.method === 'GET')) {
            return response([{
                id: 'evt-unsafe',
                type: 'scheduled_task_trigger',
                data: { characterId: '0', prompt: 'unsafe' },
            }]);
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgements.push(JSON.parse(options.body));
            return response({ success: true, removed: 1 });
        }
        return response({});
    });
    await api.processOfflineQueue();
    assert.deepEqual(acknowledgements, [{ eventIds: ['evt-unsafe'] }]);
});

test('stable event for another role is deferred without acknowledgement', async () => {
    let ackCalls = 0;
    const { api } = makeHarness(undefined, async (url) => {
        if (url.endsWith('/queue')) {
            return response([{
                id: 'evt-bob',
                type: 'timer_trigger',
                data: { characterKey: 'avatar:Bob.png', characterId: '1' },
            }]);
        }
        if (url.endsWith('/queue/ack')) ackCalls++;
        return response({});
    });
    await api.processOfflineQueue();
    assert.equal(ackCalls, 0);
});

test('generation result is discarded when chat switches', async () => {
    const generation = deferred();
    const initial = makeContext();
    initial.generateQuietPrompt = async () => generation.promise;
    const harness = makeHarness(initial);
    const run = harness.api.handleTrigger('', 'test');
    harness.setContext(makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: harness.api.getSettings(),
    }));
    generation.resolve('stale Alice output');
    assert.equal(await run, false);
    assert.equal(initial.chat.length, 1);
});

test('saveChat resolving without durable marker fails read-back and rolls back', async () => {
    const initial = makeContext();
    const harness = makeHarness(initial, async (url) => {
        if (url === '/api/chats/get') return response([]);
        return response({});
    });
    assert.equal(await harness.api.handleTrigger('', 'test', { eventId: 'evt-lost' }), false);
    assert.equal(initial.chat.length, 1);
});

test('durably persisted marker succeeds and emits standard message event', async () => {
    const initial = makeContext();
    const emitted = [];
    initial.eventSource.emit = async (...args) => emitted.push(args);
    const harness = makeHarness(initial, async (url) => {
        if (url === '/api/chats/get') {
            const inserted = initial.chat.at(-1);
            return response([{ chat_metadata: {} }, structuredClone(inserted)]);
        }
        return response({});
    });
    assert.equal(await harness.api.handleTrigger('', 'test', { eventId: 'evt-saved' }), true);
    assert.equal(initial.chat.at(-1).extra.autopulse_event_id, 'evt-saved');
    assert.equal(emitted[0][0], 'message_received');
});

test('already persisted event marker skips paid generation', async () => {
    let generated = 0;
    const initial = makeContext({
        chat: [
            { is_user: true, mes: 'hello' },
            { extra: { autopulse_event_id: 'evt-existing' }, mes: 'saved' },
        ],
    });
    initial.generateQuietPrompt = async () => {
        generated++;
        return 'duplicate';
    };
    const { api } = makeHarness(initial);
    assert.equal(await api.handleTrigger('', 'retry', { eventId: 'evt-existing' }), true);
    assert.equal(generated, 0);
});

test('provider failure is not retried through legacy generation signature', async () => {
    let calls = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        calls++;
        throw new Error('HTTP 429 rate limit');
    };
    const { api } = makeHarness(initial);
    await assert.rejects(api.callGenerateQuietPrompt('x'), /429/);
    assert.equal(calls, 1);
});

test('provider unsupported-parameter text is not mistaken for a JS signature failure', async () => {
    let calls = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        calls++;
        throw new Error('Provider rejected unsupported parameter: response_format');
    };
    const { api } = makeHarness(initial);
    await assert.rejects(api.callGenerateQuietPrompt('x'), /unsupported parameter/);
    assert.equal(calls, 1);
});

test('provider TypeError mentioning unsupported quietPrompt parameter is still not retried', async () => {
    let calls = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        calls++;
        throw new TypeError('Provider rejected unsupported parameter: quietPrompt');
    };
    const { api } = makeHarness(initial);
    await assert.rejects(api.callGenerateQuietPrompt('x'), /unsupported parameter/);
    assert.equal(calls, 1);
});

test('signature incompatibility falls back once to legacy string API', async () => {
    const args = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async (arg) => {
        args.push(arg);
        if (typeof arg === 'object') throw new TypeError('expected string argument');
        return 'ok';
    };
    const { api } = makeHarness(initial);
    assert.equal(await api.callGenerateQuietPrompt('x'), 'ok');
    assert.equal(args.length, 2);
    assert.equal(args[1], 'x');
});

test('independent API endpoints normalize without duplicate version paths', () => {
    const { api } = makeHarness();
    assert.equal(api.normalizeIndependentApiEndpoint('https://example.test/v1'), 'https://example.test/v1/chat/completions');
    assert.equal(api.normalizeIndependentApiEndpoint('https://example.test/v1/chat/completions'), 'https://example.test/v1/chat/completions');
});

test('coachmark chooses the right side when space is available', () => {
    const { api } = makeHarness();
    assert.deepEqual({ ...api.computeCoachmarkPosition(
        { left: 100, right: 200, top: 100, bottom: 150, width: 100, height: 50 },
        { width: 300, height: 180 },
        { width: 1000, height: 700 },
    ) }, { left: 216, top: 35, placement: 'right' });
});

test('detached coachmark is centered and clamped in viewport', () => {
    const { api } = makeHarness();
    assert.deepEqual({ ...api.computeCoachmarkPosition(null, { width: 300, height: 180 }, { width: 900, height: 600 }) }, {
        left: 300,
        top: 210,
        placement: 'center',
    });
});

test('guided tour covers only private AutoPulse controls', () => {
    const { api } = makeHarness();
    const selectors = [...api.guidedTourSteps].map(step => step.selector);
    assert.deepEqual(selectors, [
        '#autopulse_connection_status',
        '.autopulse-character-scope',
        '#autopulse_enabled',
        '#autopulse_interval_range',
        '#autopulse_prompt',
        '#autopulse_trigger_now',
    ]);
    assert.equal(selectors.some(selector => selector.startsWith('#rm_group')), false);
});

test('onboarding and tour actions override narrow global menu button sizing', () => {
    assert.match(
        STYLE,
        /\.autopulse-onboarding-actions\s*>\s*\.menu_button,\s*\.autopulse-tour-actions\s*>\s*\.menu_button\s*\{[^}]*width:\s*auto\s*!important;[^}]*writing-mode:\s*horizontal-tb;[^}]*word-break:\s*keep-all;/s,
    );
    assert.match(
        STYLE,
        /\.autopulse-tour-actions\s*>\s*\.menu_button\s*\{[^}]*min-width:\s*5\.5rem;[^}]*white-space:\s*nowrap;/s,
    );
});

test('mobile coachmark clears inline left and top before bottom docking', () => {
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-popover\s*\{[^}]*left:\s*12px\s*!important;[^}]*top:\s*auto\s*!important;[^}]*right:\s*12px;[^}]*bottom:\s*12px;[^}]*bottom:\s*max\(12px,\s*env\(safe-area-inset-bottom,\s*0px\)\);/s,
    );
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-popover::before\s*\{[^}]*display:\s*none;/s,
    );
});

test('coachmark overlay stays above the highlighted target shadow', () => {
    const overlayZ = Number(STYLE.match(/\.autopulse-tour-overlay\s*\{[^}]*z-index:\s*(\d+);/s)?.[1]);
    const targetZ = Number(STYLE.match(/\.autopulse-tour-target\s*\{[^}]*z-index:\s*(\d+)\s*!important;/s)?.[1]);
    assert.ok(Number.isFinite(overlayZ));
    assert.ok(Number.isFinite(targetZ));
    assert.ok(overlayZ > targetZ, `overlay z-index ${overlayZ} must be above target ${targetZ}`);
    assert.match(STYLE, /\.autopulse-tour-popover\s*\{[^}]*z-index:\s*1;/s);
});

test('guided tour temporarily removes SillyTavern root transforms from fixed positioning', () => {
    assert.match(SOURCE, /classList\?\.add\('autopulse-tour-active'\)/);
    assert.match(SOURCE, /classList\?\.remove\('autopulse-tour-active'\)/);
    assert.match(
        STYLE,
        /html\.autopulse-tour-active\s*\{[^}]*-webkit-transform:\s*none\s*!important;[^}]*transform:\s*none\s*!important;[^}]*-webkit-perspective:\s*none\s*!important;[^}]*perspective:\s*none\s*!important;/s,
    );
});

test('main client preserves a legitimate jealousy chance of 0%', () => {
    const harness = makeHarness(makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: {
            jealousyEnabled: true,
            jealousyChance: 0,
            jealousyCharacters: ['avatar:Alice.png'],
        },
    }));
    let scheduled = 0;
    harness.sandbox.Math.random = () => 0;
    harness.sandbox.setTimeout = () => {
        scheduled++;
        return 1;
    };
    assert.equal(harness.api.normalizePercentage(0), 0);
    harness.api.tryTriggerJealousy('0');
    assert.equal(scheduled, 0);
});

test('delayed jealousy revalidates enabled state before generation', async () => {
    const settings = {
        jealousyEnabled: true,
        jealousyChance: 100,
        jealousyDelayMin: 1,
        jealousyDelayMax: 1,
        jealousyCharacters: ['avatar:Alice.png'],
    };
    const ctx = makeContext({ characterId: 1, chatId: 'bob-chat', settings });
    let scheduledCallback;
    let generated = 0;
    ctx.generateQuietPrompt = async () => {
        generated++;
        return 'jealous';
    };
    const harness = makeHarness(ctx);
    harness.sandbox.Math.random = () => 0;
    harness.sandbox.setTimeout = callback => {
        scheduledCallback = callback;
        return 1;
    };
    harness.api.tryTriggerJealousy('0');
    assert.equal(typeof scheduledCallback, 'function');
    harness.api.getSettings().jealousyEnabled = false;
    await scheduledCallback();
    assert.equal(generated, 0);
});

test('jealousy whitelist remains attached to Alice after character reordering', () => {
    const settings = { jealousyCharacters: ['0'] };
    const firstContext = makeContext({ characterId: 0, settings });
    const harness = makeHarness(firstContext);
    const aliceKey = harness.api.migrateJealousyCharacterSelection(harness.api.getSettings(), firstContext)[0];
    const reordered = makeContext({
        characterId: 1,
        characters: [firstContext.characters[1], firstContext.characters[0]],
        settings: harness.api.getSettings(),
        chatId: 'alice-chat',
    });
    harness.setContext(reordered);
    assert.equal(harness.api.isJealousyCharacterSelected('1'), true);
    assert.equal(harness.api.isJealousyCharacterSelected('0'), false);
    assert.equal(harness.api.getSettings().jealousyCharacters[0], aliceKey);
});

test('numeric jealousy API config migrates to stable key and survives reorder', () => {
    const firstContext = makeContext();
    const harness = makeHarness(firstContext);
    const aliceKey = harness.api.getStableCharacterKey(firstContext.characters[0]);
    const migrated = harness.api.migrateJealousyConfigMap({
        0: { apiEndpoint: 'https://alice.example/v1', apiKey: 'secret-a' },
    }, firstContext);
    assert.equal(migrated.configs[aliceKey].apiEndpoint, 'https://alice.example/v1');
    const reordered = makeContext({
        characterId: 1,
        characters: [firstContext.characters[1], firstContext.characters[0]],
    });
    assert.equal(harness.api.resolveJealousyConfigKey('1', reordered), aliceKey);
    assert.equal(migrated.configs[harness.api.resolveJealousyConfigKey('0', reordered)], undefined);
});

test('stable jealousy config wins conflict and numeric alias becomes deletion-only', () => {
    const ctx = makeContext();
    const harness = makeHarness(ctx);
    const aliceKey = harness.api.getStableCharacterKey(ctx.characters[0]);
    const migrated = harness.api.migrateJealousyConfigMap({
        [aliceKey]: { apiEndpoint: 'https://stable.example/v1', apiKey: 'stable' },
        0: { apiEndpoint: 'https://legacy.example/v1', apiKey: 'legacy' },
    }, ctx);
    assert.equal(migrated.configs[aliceKey].apiEndpoint, 'https://stable.example/v1');
    assert.equal(migrated.legacyMigrations[0].promote, false);
});

test('failed jealousy config list load preserves cache and marks it unknown', async () => {
    const harness = makeHarness();
    const oldKey = 'avatar:Alice.png';
    harness.api.__setJealousyState({
        configs: {
            [oldKey]: { apiEndpoint: 'https://old.example/v1', apiKey: 'keep-me' },
        },
        configsLoadedSuccessfully: true,
    });
    harness.setFetch(async () => {
        throw new Error('temporary list failure');
    });
    await harness.api.loadJealousyCharConfigs();
    const state = harness.api.__getJealousyState();
    assert.equal(state.configsLoadedSuccessfully, false);
    assert.equal(state.configs[oldKey].apiKey, 'keep-me');
});

test('avatar rename rekeys all local character state and preserves stable new config conflict', () => {
    const harness = makeHarness();
    const settings = harness.api.getSettings();
    const oldKey = 'avatar:Alice.png';
    const newKey = 'avatar:Alice Renamed.png';
    settings.characterTimers[oldKey] = { enabled: true, intervalMinutes: 19, prompt: 'old timer' };
    settings.characterTimerMigrationKey = oldKey;
    settings.characterTimerMigrationPending = { characterKey: oldKey, legacyTimerId: 'default' };
    settings.jealousyCharacters = [oldKey, 'avatar:Bob.png'];
    harness.api.__setJealousyState({
        configs: {
            [oldKey]: { apiEndpoint: 'https://old.example/v1', apiKey: 'old' },
            [newKey]: { apiEndpoint: 'https://new.example/v1', apiKey: 'new' },
        },
        contextCache: {
            [oldKey]: [{ role: 'assistant', content: 'old context' }],
            [newKey]: [{ role: 'assistant', content: 'new context wins' }],
        },
    });
    const record = harness.api.queueCharacterRenameMigration('Alice.png', 'Alice Renamed.png');
    const state = harness.api.__getJealousyState();
    assert.equal(settings.characterTimers[oldKey], undefined);
    assert.equal(settings.characterTimers[newKey].intervalMinutes, 19);
    assert.equal(settings.characterTimerMigrationKey, newKey);
    assert.equal(settings.characterTimerMigrationPending.characterKey, newKey);
    assert.ok(settings.jealousyCharacters.includes(newKey));
    assert.ok(!settings.jealousyCharacters.includes(oldKey));
    assert.equal(state.contextCache[newKey][0].content, 'new context wins');
    assert.equal(state.configs[newKey].apiEndpoint, 'https://new.example/v1');
    assert.equal(record.jealousyNewWins, true);
});

test('avatar rename hash rule matches normal stable key for >512-character avatar paths', () => {
    const { api } = makeHarness();
    const avatar = `${'folder/'.repeat(100)}Alice.png`;
    assert.equal(api.avatarCharacterKey(avatar), api.getStableCharacterKey({ avatar }));
    assert.match(api.avatarCharacterKey(avatar), /^avatar-hash:/);
});

test('rename migrates timer and durable references using resolved post-reorder character ID', async () => {
    const original = makeContext();
    const harness = makeHarness(original);
    const settings = harness.api.getSettings();
    const oldKey = 'avatar:Alice.png';
    const newKey = 'avatar:Alice Renamed.png';
    settings.characterTimers[oldKey] = { enabled: true, intervalMinutes: 21, prompt: 'renamed timer' };
    harness.api.__setJealousyState({
        configs: { [oldKey]: { apiEndpoint: 'https://alice.example/v1', apiKey: 'alice-key' } },
        contextCache: {},
    });
    const record = harness.api.queueCharacterRenameMigration('Alice.png', 'Alice Renamed.png');
    const renamedAlice = { ...original.characters[0], avatar: 'Alice Renamed.png', name: 'Alice Renamed' };
    const reorderedContext = makeContext({
        characterId: 1,
        chatId: 'alice-chat',
        characters: [original.characters[1], renamedAlice],
        settings,
    });
    harness.setContext(reorderedContext);
    const calls = [];
    harness.setFetch(async (url, options) => {
        const method = options?.method || 'GET';
        const body = options?.body ? JSON.parse(options.body) : null;
        calls.push({ url, method, body });
        if (url.endsWith('/character-identities/migrate')) {
            return response({
                success: true,
                migrated: {
                    queue: 1,
                    scheduledTaskOutbox: 1,
                    scheduledTasks: 1,
                    pendingEvents: 1,
                },
            });
        }
        if (url.endsWith('/jealousy-config/migrate')) {
            return response({
                success: true,
                exists: true,
                config: { apiEndpoint: 'https://alice.example/v1', apiKey: 'alice-key' },
                outcome: 'old_promoted',
                removedOld: true,
            });
        }
        return response({ success: true, timer: { enabled: true } });
    });
    assert.equal(await harness.api.processCharacterRenameMigrations(), true);
    assert.equal(settings.characterRenameMigrations.length, 0);
    const timerWrite = calls.find(call => call.url.endsWith('/timers'));
    assert.equal(timerWrite.body.id, record.newTimerId);
    assert.equal(timerWrite.body.migrateFromTimerId, record.oldTimerId);
    assert.equal(timerWrite.body.characterKey, newKey);
    assert.equal(timerWrite.body.characterId, '1');
    const referenceWrite = calls.find(call => call.url.endsWith('/character-identities/migrate'));
    assert.deepEqual({ ...referenceWrite.body }, {
        oldCharacterKey: oldKey,
        newCharacterKey: newKey,
        newCharacterId: '1',
        newTimerId: record.newTimerId,
    });
    const configMigration = calls.find(call => call.url.endsWith('/jealousy-config/migrate'));
    assert.deepEqual({ ...configMigration.body }, {
        oldCharacterKey: oldKey,
        newCharacterKey: newKey,
    });
});

test('rename reference failure retains staged retry without repeating completed timer migration', async () => {
    const original = makeContext();
    const harness = makeHarness(original);
    const settings = harness.api.getSettings();
    const oldKey = 'avatar:Alice.png';
    const newKey = 'avatar:Alice Renamed.png';
    settings.characterTimers[oldKey] = { enabled: true, intervalMinutes: 20, prompt: '' };
    harness.api.queueCharacterRenameMigration('Alice.png', 'Alice Renamed.png');
    harness.setContext(makeContext({
        characterId: 0,
        characters: [{ ...original.characters[0], avatar: 'Alice Renamed.png' }, original.characters[1]],
        settings,
    }));
    let timerWrites = 0;
    let referenceWrites = 0;
    harness.setFetch(async (url, options) => {
        if (url.endsWith('/timers')) timerWrites++;
        if (url.endsWith('/character-identities/migrate')) {
            referenceWrites++;
            if (referenceWrites === 1) {
                return response({ error: 'temporary' }, { ok: false, status: 503, statusText: 'Unavailable' });
            }
            return response({ success: true, migrated: {} });
        }
        if (url.endsWith('/jealousy-config/migrate')) {
            return response({
                success: true,
                exists: false,
                config: null,
                outcome: 'not_found',
                removedOld: false,
            });
        }
        return response({ success: true, timer: { enabled: true } });
    });
    assert.equal(await harness.api.processCharacterRenameMigrations(), false);
    assert.equal(settings.characterRenameMigrations.length, 1);
    assert.equal(settings.characterRenameMigrations[0].timerDone, true);
    assert.equal(settings.characterRenameMigrations[0].referencesDone, false);
    assert.equal(settings.characterRenameMigrations[0].jealousyDone, false);
    assert.equal(settings.characterRenameMigrations[0].tasksDone, false);
    assert.equal(await harness.api.processCharacterRenameMigrations(), true);
    assert.equal(timerWrites, 1);
    assert.equal(referenceWrites, 2);
    assert.equal(settings.characterRenameMigrations.length, 0);
});

test('rename stable jealousy config conflict uses server-side new-wins migration only', async () => {
    const original = makeContext();
    const harness = makeHarness(original);
    const settings = harness.api.getSettings();
    const oldKey = 'avatar:Alice.png';
    const newKey = 'avatar:Alice Renamed.png';
    settings.characterTimers[oldKey] = { enabled: false, intervalMinutes: 30, prompt: '' };
    harness.api.__setJealousyState({
        configs: {
            [oldKey]: { apiEndpoint: 'https://old.example/v1', apiKey: 'old' },
            [newKey]: { apiEndpoint: 'https://new.example/v1', apiKey: 'new' },
        },
    });
    harness.api.queueCharacterRenameMigration('Alice.png', 'Alice Renamed.png');
    harness.setContext(makeContext({
        characters: [{ ...original.characters[0], avatar: 'Alice Renamed.png' }, original.characters[1]],
        settings,
    }));
    const configCalls = [];
    harness.setFetch(async (url, options) => {
        if (url.endsWith('/character-identities/migrate')) {
            return response({ success: true, migrated: {} });
        }
        if (url.includes('/jealousy-config/')) {
            configCalls.push({
                url,
                method: options.method,
                body: JSON.parse(options.body),
            });
            return response({
                success: true,
                exists: true,
                config: { apiEndpoint: 'https://new.example/v1', apiKey: 'new' },
                outcome: 'new_preserved',
                removedOld: true,
            });
        }
        return response({ success: true, timer: { enabled: false } });
    });
    await harness.api.processCharacterRenameMigrations();
    assert.deepEqual(configCalls.map(call => [call.url.split('/api/plugins/autopulse')[1], call.method]), [
        ['/jealousy-config/migrate', 'POST'],
    ]);
    assert.deepEqual({ ...configCalls[0].body }, {
        oldCharacterKey: oldKey,
        newCharacterKey: newKey,
    });
    assert.equal(harness.api.__getJealousyState().configs[newKey].apiEndpoint, 'https://new.example/v1');
});

test('rename keeps unknown old jealousy config until server migration succeeds and retries only unfinished stage', async () => {
    const original = makeContext();
    const harness = makeHarness(original);
    const settings = harness.api.getSettings();
    const oldKey = 'avatar:Alice.png';
    const newKey = 'avatar:Alice Renamed.png';
    const config = { apiEndpoint: 'https://old.example/v1', apiKey: 'must-survive' };
    settings.characterTimers[oldKey] = { enabled: false, intervalMinutes: 30, prompt: '' };
    harness.api.__setJealousyState({
        configs: { [oldKey]: config },
        configsLoadedSuccessfully: false,
    });
    harness.api.queueCharacterRenameMigration('Alice.png', 'Alice Renamed.png');
    harness.setContext(makeContext({
        characters: [{ ...original.characters[0], avatar: 'Alice Renamed.png' }, original.characters[1]],
        settings,
    }));

    let timerWrites = 0;
    let referenceWrites = 0;
    let configWrites = 0;
    harness.setFetch(async (url) => {
        if (url.endsWith('/timers')) timerWrites++;
        if (url.endsWith('/character-identities/migrate')) {
            referenceWrites++;
            return response({ success: true, migrated: {} });
        }
        if (url.endsWith('/jealousy-config/migrate')) {
            configWrites++;
            if (configWrites === 1) {
                return response({ error: 'disk busy' }, { ok: false, status: 503, statusText: 'Unavailable' });
            }
            return response({
                success: true,
                exists: true,
                config,
                outcome: 'old_promoted',
                removedOld: true,
            });
        }
        return response({ success: true, timer: { enabled: false } });
    });

    assert.equal(await harness.api.processCharacterRenameMigrations(), false);
    let state = harness.api.__getJealousyState();
    assert.equal(state.configs[oldKey].apiKey, 'must-survive');
    assert.equal(settings.characterRenameMigrations[0].referencesDone, true);
    assert.equal(settings.characterRenameMigrations[0].jealousyDone, false);

    assert.equal(await harness.api.processCharacterRenameMigrations(), true);
    state = harness.api.__getJealousyState();
    assert.equal(state.configs[oldKey], undefined);
    assert.equal(state.configs[newKey].apiKey, 'must-survive');
    assert.equal(timerWrites, 1);
    assert.equal(referenceWrites, 1);
    assert.equal(configWrites, 2);
});

test('private scheduled task carries stable character key', async () => {
    const writes = [];
    const harness = makeHarness(
        makeContext(),
        async (url, options) => {
            if (url.endsWith('/tasks')) writes.push(JSON.parse(options.body));
            return response({ success: true });
        },
        {
            '#autopulse_task_name': 'Morning ping',
            '#autopulse_task_time': '09:30',
            '#autopulse_task_repeat': 'daily',
            '#autopulse_task_weekday': '1',
            '#autopulse_task_date': '',
            '#autopulse_task_prompt': 'Say hello',
        },
    );
    const descriptor = harness.api.getCharacterDescriptor();
    await harness.api.onAddTask();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].characterKey, descriptor.characterKey);
    assert.equal(writes[0].characterId, descriptor.characterId);
});

test('new task IDs are server-safe and legacy dangerous IDs use an encoded delete route', async () => {
    const calls = [];
    const harness = makeHarness(makeContext(), async (url, options) => {
        calls.push({ url, method: options?.method || 'GET' });
        return response((options?.method || 'GET') === 'DELETE' ? { success: true } : {});
    });
    const malicious = 'legacy/../x?y=1#z\n\"><img src=x onerror=alert(1)>';
    const item = harness.api.createTaskListItem(malicious, {
        name: malicious,
        time: malicious,
        repeatType: malicious,
        enabled: true,
    });

    assert.match(harness.api.createSafeTaskId(123456, 0.123456), /^[A-Za-z0-9_-]+$/);
    assert.equal(item.getAttribute('data-task-id'), malicious);
    assert.equal(item.querySelector('.autopulse-task-name').textContent, malicious);
    assert.equal(item.querySelector('.autopulse-task-schedule').textContent, `${malicious} · ${malicious}`);
    assert.equal(item.querySelectorAll('img').length, 0);

    await item.querySelector('.autopulse-task-delete').emit('click');
    const deletion = calls.find(call => call.method === 'DELETE');
    assert.equal(deletion.url, `/api/plugins/autopulse/tasks/${encodeURIComponent(malicious)}`);
});

test('malicious role, avatar and regex strings remain literal DOM values', () => {
    const harness = makeHarness();
    const payload = '\"><img src=x onerror=globalThis.__xss=1>';
    const avatarPayload = 'x\" onerror=\"globalThis.__xss=2';

    harness.api.showJealousyPopup(payload, avatarPayload, payload);
    const container = harness.sandbox.document.getElementById('autopulse_jealousy_container');
    const popup = container.children[0];
    assert.equal(popup.innerHTML, '');
    assert.equal(popup.querySelector('.autopulse-jealousy-avatar').getAttribute('src'), avatarPayload);
    assert.equal(popup.querySelector('.autopulse-jealousy-avatar').getAttribute('alt'), payload);
    assert.equal(popup.querySelector('.autopulse-jealousy-name').textContent, `${payload} 💢`);
    assert.equal(popup.querySelector('.autopulse-jealousy-body').textContent, payload);
    assert.equal(popup.querySelectorAll('img').length, 1);

    const chip = harness.api.createJealousyCharacterChip(
        { name: payload },
        'avatar:malicious.png',
        0,
        true,
        true,
        avatarPayload,
    );
    assert.equal(chip.getAttribute('title'), payload);
    assert.equal(chip.querySelector('.autopulse-char-chip-avatar').getAttribute('src'), avatarPayload);
    assert.equal(chip.querySelector('.autopulse-char-chip-name').textContent, payload);
    assert.equal(chip.querySelectorAll('img').length, 1);

    const row = harness.api.createJealousyRegexRuleRow({
        pattern: payload,
        replacement: avatarPayload,
        flags: 'g\" autofocus onfocus=\"globalThis.__xss=3',
    }, 0);
    assert.equal(row.querySelector('.autopulse-regex-pattern').value, payload);
    assert.equal(row.querySelector('.autopulse-regex-replacement').value, avatarPayload);
    assert.equal(
        row.querySelector('.autopulse-regex-flags').value,
        'g\" autofocus onfocus=\"globalThis.__xss=3',
    );
    assert.equal(row.children.length, 4);
});

test('stored DOM renderers do not interpolate untrusted attribute values', () => {
    assert.doesNotMatch(SOURCE, /popup\.innerHTML\s*=/);
    assert.doesNotMatch(SOURCE, /data-task-id="\$\{/);
    assert.doesNotMatch(SOURCE, /value="\$\{escapeHtml/);
    assert.match(SOURCE, /pluginRequest\(getTaskDeleteEndpoint\(id\), 'DELETE'\)/);
});

test('group chat explicitly rejects scheduled task creation', async () => {
    let writes = 0;
    const harness = makeHarness(
        makeContext({ groupId: 'group-1' }),
        async () => {
            writes++;
            return response({});
        },
        { '#autopulse_task_name': 'Must not save' },
    );
    await harness.api.onAddTask();
    assert.equal(writes, 0);
});

test('return reaction is cancelled when its character scope changes', async () => {
    const harness = makeHarness();
    const aliceKey = harness.api.getCharacterDescriptor().characterKey;
    harness.api.__setReturnReactionState({ pending: true, targetKey: aliceKey, level: 2 });
    harness.setContext(makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: harness.api.getSettings(),
    }));
    harness.api.scheduleReturnReaction(0);
    assert.equal(harness.api.__getState().pendingReturnReaction, false);
    assert.equal(harness.api.__getState().pendingReturnReactionTargetKey, null);
});

test('return reaction uses durable read-back and rolls back swallowed save', async () => {
    const settings = {
        pressureEnabled: true,
        pressureReturnEnabled: true,
        characterTimers: {},
        characterTimerMigrationVersion: 1,
    };
    const ctx = makeContext({ settings });
    const harness = makeHarness(ctx, async (url) => {
        if (url === '/api/chats/get') return response([]);
        return response({});
    });
    const key = harness.api.getCharacterDescriptor().characterKey;
    harness.api.__setReturnReactionState({ pending: true, targetKey: key, level: 2 });
    await harness.api.handleReturnReaction();
    assert.equal(ctx.chat.length, 1);
    assert.equal(harness.api.__getState().pendingReturnReaction, false);
});

test('user message syncs pressure state then resets the same character timer', async () => {
    const calls = [];
    const harness = makeHarness(undefined, async (url, options) => {
        calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
        return response({ timer: { enabled: true, nextTriggerAt: Date.now() + 60000 } });
    });
    const descriptor = harness.api.getCharacterDescriptor();
    const config = harness.api.updateCharacterTimerConfig({ enabled: true, intervalMinutes: 18 }, descriptor);
    assert.equal(await harness.api.refreshTimerAfterUserMessage(descriptor, config, 0), true);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.endsWith('/timers'));
    assert.equal(calls[0].body.characterKey, descriptor.characterKey);
    assert.ok(calls[1].url.endsWith('/reset'));
    assert.match(calls[1].url, new RegExp(encodeURIComponent(descriptor.timerId)));
});

test('user-message reset is skipped if role changes while sync is in flight', async () => {
    const syncGate = deferred();
    const calls = [];
    const harness = makeHarness(undefined, async (url, options) => {
        calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
        if (calls.length === 1) return syncGate.promise;
        return response({});
    });
    const alice = harness.api.getCharacterDescriptor();
    const config = harness.api.updateCharacterTimerConfig({ enabled: true }, alice);
    const refresh = harness.api.refreshTimerAfterUserMessage(alice, config, 0);
    harness.setContext(makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: harness.api.getSettings(),
    }));
    syncGate.resolve(response({ timer: { enabled: true, nextTriggerAt: Date.now() + 60000 } }));
    assert.equal(await refresh, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.characterKey, alice.characterKey);
});

test('trigger countdown uses authoritative server nextTriggerAt', async () => {
    const ctx = makeContext();
    const harness = makeHarness(ctx);
    const descriptor = harness.api.getCharacterDescriptor();
    harness.api.updateCharacterTimerConfig({ enabled: true, intervalMinutes: 1 }, descriptor);
    const authoritative = Date.now() + 987654;
    harness.setFetch(async (url) => {
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(ctx.chat.at(-1))]);
        }
        if (url.endsWith('/status')) {
            return response({
                timers: {
                    [descriptor.timerId]: {
                        enabled: true,
                        pressureLevel: 2,
                        nextTriggerAt: authoritative,
                    },
                },
            });
        }
        return response({});
    });
    assert.equal(await harness.api.handleTrigger('', 'manual'), true);
    assert.equal(harness.api.__getState().nextTriggerTime, authoritative);
});

test('A→B jealousy fallback uses isolated A card and A private chat via generateRaw', async () => {
    const characters = [
        {
            name: 'Alice',
            avatar: 'Alice.png',
            chat: 'alice-chat',
            description: 'Alice persona only',
            personality: 'gentle',
        },
        {
            name: 'Bob',
            avatar: 'Bob.png',
            chat: 'bob-chat',
            description: 'Bob persona only',
            personality: 'stern',
        },
    ];
    const ctx = makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        characters,
        chat: [{ is_user: true, mes: 'BOB_PRIVATE_CONTEXT' }],
    });
    let rawArgs;
    let quietCalls = 0;
    ctx.generateRaw = async args => {
        rawArgs = args;
        return 'Alice isolated reply';
    };
    ctx.generateQuietPrompt = async () => {
        quietCalls++;
        return 'unsafe';
    };
    const harness = makeHarness(ctx, async (url) => {
        if (url === '/api/chats/get') {
            return response([
                { chat_metadata: {} },
                { is_user: true, mes: 'ALICE_PRIVATE_CONTEXT' },
                { is_user: false, mes: 'ALICE_ASSISTANT_REPLY' },
            ]);
        }
        return response({});
    });
    assert.equal(await harness.api.callJealousyAPI('0', 'Express jealousy as Alice'), 'Alice isolated reply');
    const serializedPrompt = JSON.stringify(rawArgs.prompt);
    assert.match(serializedPrompt, /Alice persona only/);
    assert.match(serializedPrompt, /ALICE_PRIVATE_CONTEXT/);
    assert.doesNotMatch(serializedPrompt, /Bob persona only|BOB_PRIVATE_CONTEXT/);
    const assistantMessage = rawArgs.prompt.find(message => message.role === 'assistant');
    const userMessages = rawArgs.prompt.filter(message => message.role === 'user');
    assert.equal(assistantMessage?.name, 'Alice');
    assert.ok(userMessages.every(message => message.name === 'User'));
    assert.equal(quietCalls, 0);
});

test('jealousy fallback refuses unsafe impersonation when generateRaw is unavailable', async () => {
    const ctx = makeContext({ characterId: 1, chatId: 'bob-chat' });
    delete ctx.generateRaw;
    const harness = makeHarness(ctx, async (url) => {
        if (url === '/api/chats/get') return response([{ chat_metadata: {} }]);
        return response({});
    });
    await assert.rejects(
        harness.api.callJealousyAPI('0', 'jealous'),
        /generateRaw|独立 API/,
    );
});

test('text-completion generateRaw receives cloned named messages and cannot mutate cached A context', async () => {
    const ctx = makeContext({ characterId: 1, chatId: 'bob-chat' });
    const prompts = [];
    ctx.generateRaw = async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        prompt.find(message => message.role === 'assistant').content = 'MUTATED_BY_TEXT_BACKEND';
        prompt.pop();
        return 'ok';
    };
    let chatReads = 0;
    const harness = makeHarness(ctx, async (url) => {
        if (url === '/api/chats/get') {
            chatReads++;
            if (chatReads === 1) {
                return response([
                    { chat_metadata: {} },
                    { is_user: false, mes: 'ORIGINAL_ALICE_ASSISTANT' },
                ]);
            }
            throw new Error('temporary read failure');
        }
        return response({});
    });
    await harness.api.callJealousyAPI('0', 'first');
    await harness.api.callJealousyAPI('0', 'second');
    assert.match(prompts[0], /ORIGINAL_ALICE_ASSISTANT/);
    assert.match(prompts[1], /ORIGINAL_ALICE_ASSISTANT/);
    assert.doesNotMatch(prompts[1], /MUTATED_BY_TEXT_BACKEND/);
    assert.match(prompts[1], /"name":"Alice"/);
});

test('initialization is idempotent and does not register an undefined APP_READY event', async () => {
    const ctx = makeContext();
    let initCalls = 0;
    let listenerCalls = 0;
    ctx.eventTypes = {};
    ctx.eventSource.on = () => {
        listenerCalls++;
    };
    const harness = makeHarness(ctx);
    harness.api.__setExtensionInitializer(async () => {
        initCalls++;
    });
    await Promise.all([
        harness.api.bootstrapAutoPulse(),
        harness.api.bootstrapAutoPulse(),
    ]);
    assert.equal(initCalls, 1);
    assert.equal(listenerCalls, 0);
    assert.equal(harness.api.registerContextEvent(ctx, undefined, () => {}), false);
});

test('ST 1.18 character lifecycle uses valid refresh events and no CHARACTERS_LOADED alias', () => {
    assert.match(SOURCE, /CHARACTER_PAGE_LOADED/);
    assert.match(SOURCE, /CHARACTER_DUPLICATED/);
    assert.match(SOURCE, /CHARACTER_DELETED/);
    assert.match(SOURCE, /CHARACTER_RENAMED/);
    assert.doesNotMatch(SOURCE, /CHARACTERS_LOADED/);
});

test('guided tour expands the AutoPulse drawer before spotlight positioning', () => {
    let toggleClicks = 0;
    const toggle = { click() { toggleClicks++; } };
    const drawer = {
        querySelector() { return toggle; },
    };
    const content = {
        hidden: true,
        parentElement: drawer,
        style: { removeProperty() {} },
    };
    const settingsRoot = {
        parentElement: null,
        querySelector(selector) {
            return selector === '.inline-drawer-content' ? content : null;
        },
        scrollIntoView() {},
    };
    const fakeRoot = {
        querySelector(selector) {
            return selector === '#autopulse_settings' ? settingsRoot : null;
        },
    };
    const { api } = makeHarness();
    assert.equal(api.ensureGuidedTourSurfaceVisible(fakeRoot), true);
    assert.equal(toggleClicks, 1);
});

test('guided tour opens the closed ST 1.18 Extensions drawer before AutoPulse inline drawer', () => {
    const clickOrder = [];
    const extensionsBlock = {
        hidden: false,
        classList: {
            contains(className) {
                return className === 'closedDrawer';
            },
        },
    };
    const outerToggle = {
        click() {
            clickOrder.push('extensions');
        },
    };
    const innerToggle = {
        click() {
            clickOrder.push('autopulse');
        },
    };
    const innerDrawer = {
        querySelector() {
            return innerToggle;
        },
    };
    const innerContent = {
        hidden: true,
        parentElement: innerDrawer,
        style: { removeProperty() {} },
    };
    const settingsRoot = {
        parentElement: null,
        querySelector(selector) {
            return selector === '.inline-drawer-content' ? innerContent : null;
        },
        scrollIntoView() {},
    };
    const st118Root = {
        querySelector(selector) {
            if (selector === '#rm_extensions_block') return extensionsBlock;
            if (selector === '#extensions-settings-button > .drawer-toggle') return outerToggle;
            if (selector === '#autopulse_settings') return settingsRoot;
            return null;
        },
    };
    const { api } = makeHarness();
    assert.equal(api.ensureGuidedTourSurfaceVisible(st118Root), true);
    assert.deepEqual(clickOrder, ['extensions', 'autopulse']);
});

test('production mode exposes no AutoPulse test hooks', () => {
    const harness = makeHarness(makeContext(), async () => response({}), {}, false);
    assert.equal(harness.api, undefined);
    assert.equal(harness.sandbox.__AutoPulseTestExports, undefined);
});
