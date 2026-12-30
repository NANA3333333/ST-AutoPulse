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

async function waitFor(predicate, message = 'condition was not reached') {
    for (let turn = 0; turn < 50; turn++) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(message);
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
        return response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 1000 } });
    });
    const id = 'character:test:test';
    const p1 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 10 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 10 } });
    const p2 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 20 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 20 } });
    const p3 = harness.api.enqueueTimerSync(id, { id, intervalMinutes: 30 }, { scopeRevision: 0, characterKey: 'x', config: { enabled: true, intervalMinutes: 30 } });
    await Promise.resolve();
    assert.equal(calls.length, 1);
    first.resolve(response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 1000 } }));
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
    gates[0].resolve(response({ success: true, timer: {} }));
    gates[1].resolve(response({ success: true, timer: {} }));
    await Promise.all([p1, p2]);
});

test('failed migration retries with newest queued state and preserves intent', async () => {
    const first = deferred();
    const calls = [];
    const { api } = makeHarness(undefined, async (_url, options) => {
        calls.push(JSON.parse(options.body));
        if (calls.length === 1) return first.promise;
        return response({ success: true, timer: { enabled: true } });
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
    gate.resolve(response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 999999 } }));
    await sync;
    assert.equal(harness.api.__getState().nextTriggerTime, null);
});

test('local OFF overrides stale server ON during reconcile', async () => {
    const writes = [];
    const harness = makeHarness(undefined, async (url, options) => {
        if (url.endsWith('/timers')) writes.push(JSON.parse(options.body));
        return response({ success: true, timer: { enabled: false } });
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
    gate.resolve(response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 500000 } }));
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

test('plugin requests abort after 20 seconds with AUTOPULSE_PLUGIN_TIMEOUT', async () => {
    let timeoutCallback;
    let timeoutDelay;
    let clearedTimeoutId = null;
    let requestSignal;
    const harness = makeHarness(undefined, async (_url, options) => {
        requestSignal = options.signal;
        return new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
                const error = new Error('request aborted');
                error.name = 'AbortError';
                reject(error);
            }, { once: true });
        });
    });
    harness.sandbox.AbortController = AbortController;
    harness.sandbox.setTimeout = (callback, delay) => {
        timeoutCallback = callback;
        timeoutDelay = delay;
        return 77;
    };
    harness.sandbox.clearTimeout = timeoutId => {
        clearedTimeoutId = timeoutId;
    };

    const request = harness.api.pluginRequest('/status');
    await waitFor(() => typeof timeoutCallback === 'function', 'plugin timeout was not scheduled');
    assert.equal(timeoutDelay, 20_000);
    assert.equal(requestSignal.aborted, false);

    timeoutCallback();
    await assert.rejects(
        request,
        error => error.code === 'AUTOPULSE_PLUGIN_TIMEOUT'
            && /timed out after 20s/.test(error.message),
    );
    assert.equal(requestSignal.aborted, true);
    assert.equal(clearedTimeoutId, 77);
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

test('offline queue waits for an explicit decision and polling cannot bypass it', async () => {
    let queueReads = 0;
    let pendingReads = 0;
    let acknowledgements = 0;
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must wait';
    };
    const event = {
        id: 'evt-wait',
        type: 'timer_trigger',
        timestamp: 10,
        data: { characterKey: 'avatar:Alice.png', characterId: '0', prompt: 'wait' },
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            return response([event]);
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            return response({ events: [event] });
        }
        if (url.endsWith('/queue/ack')) acknowledgements++;
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), false);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueModalVisible, true);
    await harness.api.pollForEvents();

    assert.equal(queueReads, 1);
    assert.equal(pendingReads, 0);
    assert.equal(generations, 0);
    assert.equal(acknowledgements, 0);
});

test('an in-flight pending response cannot bypass a newly opened queue review', async () => {
    const pendingGate = deferred();
    const event = {
        id: 'evt-race',
        type: 'timer_trigger',
        timestamp: 10,
        data: { characterKey: 'avatar:Alice.png', characterId: '0', prompt: 'race' },
    };
    let queueReads = 0;
    let pendingReads = 0;
    let generations = 0;
    let acknowledgements = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must stay blocked';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            return response(queueReads === 1 ? [] : [event]);
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            return pendingGate.promise;
        }
        if (url.endsWith('/queue/ack')) acknowledgements++;
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    const poll = harness.api.pollForEvents();
    for (let turn = 0; turn < 5 && pendingReads === 0; turn++) await Promise.resolve();
    assert.equal(pendingReads, 1);

    assert.equal(await harness.api.openOfflineQueueManager(), true);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    pendingGate.resolve(response({ events: [event] }));
    await poll;

    assert.equal(generations, 0);
    assert.equal(acknowledgements, 0);
});

test('queue management stays locked until a live event acknowledgement finishes', async () => {
    const acknowledgementGate = deferred();
    const event = {
        id: 'evt-live-ack',
        type: 'timer_trigger',
        timestamp: 10,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            prompt: 'live event',
        },
    };
    let acknowledgementCalls = 0;
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'live reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response([]);
        }
        if (url.endsWith('/pending')) {
            return response({ events: [event] });
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementCalls++;
            return acknowledgementGate.promise;
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    const poll = harness.api.pollForEvents();
    await waitFor(() => acknowledgementCalls === 1, 'live event did not reach acknowledgement');
    assert.equal(harness.api.__getState().offlineQueueLiveConsumptionActive, true);
    assert.equal(await harness.api.openOfflineQueueManager(), false);
    assert.equal(await harness.api.clearOfflineQueue(), false);

    acknowledgementGate.resolve(response({ success: true, removed: 1 }));
    await poll;
    assert.equal(generations, 1);
    assert.equal(harness.api.__getState().offlineQueueLiveConsumptionActive, false);
});

test('concurrent offline queue inspections share one read and one decision', async () => {
    const queueGate = deferred();
    let queueReads = 0;
    const event = {
        id: 'evt-shared',
        type: 'timer_trigger',
        timestamp: 11,
        data: { characterKey: 'avatar:Alice.png', characterId: '0' },
    };
    const harness = makeHarness(undefined, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            return queueGate.promise;
        }
        return response({});
    });

    const first = harness.api.processOfflineQueue();
    const second = harness.api.processOfflineQueue();
    queueGate.resolve(response([event]));
    await Promise.all([first, second]);

    assert.equal(queueReads, 1);
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 1);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
});

test('clearing the offline queue works without a private chat or model call', async () => {
    let deleteCalls = 0;
    let generations = 0;
    const initial = makeContext({ characterId: null });
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must not run';
    };
    const event = {
        id: 'evt-clear',
        type: 'timer_trigger',
        timestamp: 12,
        data: { characterKey: 'avatar:Alice.png', characterId: '0' },
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response([event]);
        }
        if (url.endsWith('/queue') && options?.method === 'DELETE') {
            deleteCalls++;
            return response({ success: true, removed: 1, queueSize: 0 });
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(await harness.api.clearOfflineQueue(), true);
    assert.equal(deleteCalls, 1);
    assert.equal(generations, 0);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 0);
    assert.equal(harness.api.__getState().offlineQueueModalVisible, false);
});

test('failed offline queue clear remains blocked and never calls the model', async () => {
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must not run';
    };
    const event = {
        id: 'evt-retain',
        type: 'timer_trigger',
        timestamp: 13,
        data: { characterKey: 'avatar:Alice.png', characterId: '0' },
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response([event]);
        }
        if (url.endsWith('/queue') && options?.method === 'DELETE') {
            return response({ error: 'disk unavailable' }, { ok: false, status: 503, statusText: 'Unavailable' });
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(await harness.api.clearOfflineQueue(), false);
    assert.equal(generations, 0);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 1);
});

test('confirmed offline replay generates and acknowledges only after the explicit action', async () => {
    let queue = [{
        id: 'evt-confirmed',
        type: 'timer_trigger',
        timestamp: 14,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            prompt: 'approved',
            pressureLevel: 0,
        },
    }];
    let generations = 0;
    const acknowledgements = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'approved reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            const body = JSON.parse(options.body);
            acknowledgements.push(body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(generations, 0);
    assert.equal(await harness.api.processOfflineQueue({ confirmed: true }), true);
    assert.equal(generations, 1);
    assert.deepEqual(acknowledgements, [{ eventIds: ['evt-confirmed'] }]);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
});

test('offline queue summary separates current-character timer triggers from scheduled tasks', () => {
    const { api } = makeHarness();
    const summary = api.summarizeOfflineQueue([
        {
            id: 'alice-timer',
            type: 'timer_trigger',
            data: { characterKey: 'avatar:Alice.png', characterId: '0' },
        },
        {
            id: 'alice-task',
            type: 'scheduled_task_trigger',
            data: { characterKey: 'avatar:Alice.png', characterId: '0' },
        },
        {
            id: 'bob-timer',
            type: 'timer_trigger',
            data: { characterKey: 'avatar:Bob.png', characterId: '1' },
        },
    ]);

    assert.deepEqual({ ...summary }, {
        total: 3,
        currentCharacter: 2,
        currentTimerTriggers: 1,
        currentScheduledTasks: 1,
        otherCharacters: 1,
        unsafeLegacy: 0,
    });
});

test('single offline replay merges current timers into one current-time message and leaves tasks and other roles queued', async () => {
    const now = Date.now();
    let queue = [
        {
            id: 'alice-timer-1',
            type: 'timer_trigger',
            timestamp: now - 3 * 60 * 60 * 1000,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'older proactive-contact instruction',
                pressureLevel: 1,
            },
        },
        {
            id: 'alice-task-1',
            type: 'scheduled_task_trigger',
            timestamp: now - 2 * 60 * 60 * 1000,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                taskId: 'tea',
                taskName: 'Tea reminder',
                prompt: 'scheduled task must remain separate',
            },
        },
        {
            id: 'alice-timer-2',
            type: 'timer_trigger',
            timestamp: now - 60 * 60 * 1000,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'latest proactive-contact instruction',
                pressureLevel: 3,
            },
        },
        {
            id: 'bob-timer-1',
            type: 'timer_trigger',
            timestamp: now - 30 * 60 * 1000,
            data: {
                characterKey: 'avatar:Bob.png',
                characterId: '1',
                timerId: 'character:bob',
                prompt: 'Bob must stay queued',
                pressureLevel: 2,
            },
        },
    ];
    const acknowledgements = [];
    const generatedPrompts = [];
    const initial = makeContext();
    initial.extensionSettings[MODULE_NAME] = {
        pressureEnabled: true,
        pressureMaxLevel: 4,
    };
    initial.generateQuietPrompt = async ({ quietPrompt }) => {
        generatedPrompts.push(quietPrompt);
        return 'Alice sends one natural return message';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            const body = JSON.parse(options.body);
            acknowledgements.push(body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), false);
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );

    assert.equal(generatedPrompts.length, 1);
    assert.match(generatedPrompts[0], /共错过了 2 次触发/);
    assert.match(generatedPrompts[0], /最早触发于/);
    assert.match(generatedPrompts[0], /最后触发于/);
    assert.match(generatedPrompts[0], /只生成一条此刻发送的/);
    assert.match(generatedPrompts[0], /不要逐条补发/);
    assert.match(generatedPrompts[0], /latest proactive-contact instruction/);
    assert.doesNotMatch(generatedPrompts[0], /scheduled task must remain separate|Bob must stay queued/);
    assert.deepEqual(acknowledgements, [{
        eventIds: ['alice-timer-1', 'alice-timer-2'],
    }]);
    assert.deepEqual(queue.map(event => event.id), ['alice-task-1', 'bob-timer-1']);
    assert.equal(initial.chat.length, 2);
    assert.match(initial.chat[1].extra.autopulse_event_id, /^offline_aggregate_/);
    assert.deepEqual(
        Array.from(initial.chat[1].extra.autopulse_event_ids),
        ['alice-timer-1', 'alice-timer-2'],
    );
    assert.equal(initial.chat[1].extra.autopulse_event_timestamp, null);
    assert.equal(initial.chat[1].extra.autopulse_pressure, 3);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.deepEqual(
        harness.api.__getState().offlineQueueSnapshot.map(event => event.id),
        ['alice-task-1', 'bob-timer-1'],
    );
});

test('single offline replay retries only its ACK after a durably saved aggregate message', async () => {
    let queue = [
        {
            id: 'aggregate-retry-1',
            type: 'timer_trigger',
            timestamp: 100,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'come back naturally',
                pressureLevel: 0,
            },
        },
        {
            id: 'aggregate-retry-2',
            type: 'timer_trigger',
            timestamp: 200,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'come back naturally',
                pressureLevel: 1,
            },
        },
    ];
    let generations = 0;
    let acknowledgementAttempts = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'one persisted aggregate reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementAttempts++;
            if (acknowledgementAttempts === 1) {
                return response(
                    { error: 'temporary ACK failure' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            const body = JSON.parse(options.body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        false,
    );
    assert.equal(generations, 1);
    assert.equal(acknowledgementAttempts, 1);
    assert.equal(initial.chat.length, 2);
    const aggregateMarker = initial.chat[1].extra.autopulse_event_id;

    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );
    assert.equal(generations, 1);
    assert.equal(acknowledgementAttempts, 2);
    assert.equal(initial.chat.length, 2);
    assert.equal(initial.chat[1].extra.autopulse_event_id, aggregateMarker);
    assert.deepEqual(queue, []);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
});

test('single offline replay requires reconfirmation when the same event IDs change action-critical payload', async () => {
    for (const mutation of [
        event => { event.data.prompt = 'changed prompt'; },
        event => { event.data.pressureLevel = 4; },
    ]) {
        const queue = [{
            id: 'same-logical-id',
            type: 'timer_trigger',
            timestamp: 300,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'reviewed prompt',
                pressureLevel: 1,
            },
        }];
        let generations = 0;
        let acknowledgements = 0;
        const initial = makeContext();
        initial.generateQuietPrompt = async () => {
            generations++;
            return 'must require another confirmation';
        };
        const harness = makeHarness(initial, async (url) => {
            if (url.endsWith('/queue')) return response(structuredClone(queue));
            if (url.endsWith('/queue/ack')) acknowledgements++;
            return response({});
        });

        assert.equal(await harness.api.processOfflineQueue(), false);
        mutation(queue[0]);
        assert.equal(
            await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
            false,
        );
        assert.equal(generations, 0);
        assert.equal(acknowledgements, 0);
        assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
        assert.equal(
            harness.api.__getState().offlineQueueSnapshot[0].data.prompt,
            queue[0].data.prompt,
        );
        assert.equal(
            harness.api.__getState().offlineQueueSnapshot[0].data.pressureLevel,
            queue[0].data.pressureLevel,
        );
    }
});

test('ignoring the current character ACKs its timers and tasks with zero model calls or chat writes', async () => {
    let queue = [
        {
            id: 'alice-ignore-timer',
            type: 'timer_trigger',
            timestamp: 1,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'do not generate this timer',
            },
        },
        {
            id: 'alice-ignore-task',
            type: 'scheduled_task_trigger',
            timestamp: 2,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                taskId: 'alice-task',
                taskName: 'Alice task',
                prompt: 'do not generate this task',
            },
        },
        {
            id: 'bob-keep-timer',
            type: 'timer_trigger',
            timestamp: 3,
            data: {
                characterKey: 'avatar:Bob.png',
                characterId: '1',
                timerId: 'character:bob',
                prompt: 'keep Bob timer queued',
            },
        },
        {
            id: 'bob-keep-task',
            type: 'scheduled_task_trigger',
            timestamp: 4,
            data: {
                characterKey: 'avatar:Bob.png',
                characterId: '1',
                taskId: 'bob-task',
                taskName: 'Bob task',
                prompt: 'keep Bob task queued',
            },
        },
    ];
    let generations = 0;
    let saveCalls = 0;
    let renderCalls = 0;
    const acknowledgements = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must not be generated';
    };
    initial.saveChat = async () => {
        saveCalls++;
    };
    initial.addOneMessage = () => {
        renderCalls++;
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            const body = JSON.parse(options.body);
            acknowledgements.push(body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), false);
    assert.equal(await harness.api.ignoreCurrentOfflineQueue(), true);

    assert.equal(generations, 0);
    assert.equal(saveCalls, 0);
    assert.equal(renderCalls, 0);
    assert.equal(initial.chat.length, 1);
    assert.deepEqual(acknowledgements, [{
        eventIds: ['alice-ignore-timer', 'alice-ignore-task'],
    }]);
    assert.deepEqual(queue.map(event => event.id), ['bob-keep-timer', 'bob-keep-task']);
    assert.deepEqual(
        harness.api.__getState().offlineQueueSnapshot.map(event => event.id),
        ['bob-keep-timer', 'bob-keep-task'],
    );
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
});

test('single offline replay rejects missing or duplicate timer IDs before any model call or ACK', async () => {
    const invalidQueues = [
        [
            {
                id: 'valid-id',
                type: 'timer_trigger',
                timestamp: 1,
                data: { characterKey: 'avatar:Alice.png', characterId: '0' },
            },
            {
                type: 'timer_trigger',
                timestamp: 2,
                data: { characterKey: 'avatar:Alice.png', characterId: '0' },
            },
        ],
        [
            {
                id: 'duplicate-id',
                type: 'timer_trigger',
                timestamp: 1,
                data: { characterKey: 'avatar:Alice.png', characterId: '0' },
            },
            {
                id: 'duplicate-id',
                type: 'timer_trigger',
                timestamp: 2,
                data: { characterKey: 'avatar:Alice.png', characterId: '0' },
            },
        ],
    ];

    for (const queue of invalidQueues) {
        let generations = 0;
        let acknowledgements = 0;
        const initial = makeContext();
        initial.generateQuietPrompt = async () => {
            generations++;
            return 'must never generate';
        };
        const harness = makeHarness(initial, async (url) => {
            if (url.endsWith('/queue')) return response(structuredClone(queue));
            if (url.endsWith('/queue/ack')) acknowledgements++;
            return response({});
        });

        await harness.api.processOfflineQueue();
        assert.equal(
            await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
            false,
        );
        assert.equal(generations, 0);
        assert.equal(acknowledgements, 0);
        assert.equal(initial.chat.length, 1);
        assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    }
});

test('single retry after a saved A+B batch generates only a newly arrived C event', async () => {
    const timerEvent = (id, timestamp, prompt) => ({
        id,
        type: 'timer_trigger',
        timestamp,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt,
            pressureLevel: 0,
        },
    });
    let queue = [
        timerEvent('batch-a', 100, 'A prompt'),
        timerEvent('batch-b', 200, 'B prompt'),
    ];
    let generations = 0;
    let acknowledgementAttempts = 0;
    const acknowledgementBodies = [];
    const generatedPrompts = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async ({ quietPrompt }) => {
        generations++;
        generatedPrompts.push(quietPrompt);
        return `aggregate reply ${generations}`;
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementAttempts++;
            const body = JSON.parse(options.body);
            acknowledgementBodies.push(body);
            if (acknowledgementAttempts === 1) {
                return response(
                    { error: 'ACK response lost' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        false,
    );
    assert.equal(generations, 1);
    assert.deepEqual(
        Array.from(initial.chat[1].extra.autopulse_event_ids),
        ['batch-a', 'batch-b'],
    );

    queue.push(timerEvent('batch-c', 300, 'C prompt'));
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        false,
        'the newly changed queue must require a fresh confirmation',
    );
    assert.equal(generations, 1);

    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );
    assert.equal(generations, 2);
    assert.match(generatedPrompts[1], /共错过了 1 次触发/);
    assert.match(generatedPrompts[1], /C prompt/);
    assert.doesNotMatch(generatedPrompts[1], /A prompt|B prompt/);
    assert.equal(initial.chat.length, 3);
    assert.deepEqual(
        Array.from(initial.chat[2].extra.autopulse_event_ids),
        ['batch-c'],
    );
    assert.deepEqual(queue, []);
    assert.deepEqual(
        new Set(acknowledgementBodies.slice(1).flatMap(body => body.eventIds)),
        new Set(['batch-a', 'batch-b', 'batch-c']),
    );
});

test('single retry with only persisted event B remaining performs zero model calls and only repairs its ACK', async () => {
    const timerEvent = (id, timestamp) => ({
        id,
        type: 'timer_trigger',
        timestamp,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'same aggregate prompt',
            pressureLevel: 0,
        },
    });
    const eventA = timerEvent('partial-a', 100);
    const eventB = timerEvent('partial-b', 200);
    let queue = [eventA, eventB];
    let generations = 0;
    let acknowledgementAttempts = 0;
    const acknowledgementBodies = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'one saved A+B reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementAttempts++;
            const body = JSON.parse(options.body);
            acknowledgementBodies.push(body);
            if (acknowledgementAttempts === 1) {
                queue = [eventB];
                return response(
                    { error: 'partial ACK connection failure' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        false,
    );
    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);

    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );

    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);
    assert.deepEqual(acknowledgementBodies.at(-1), { eventIds: ['partial-b'] });
    assert.deepEqual(queue, []);
});

test('confirmed single replay reports failure when ACK leaves all or part of the requested batch queued', async () => {
    for (const retainedCount of [2, 1]) {
        const originalQueue = [
            {
                id: `ack-residual-${retainedCount}-a`,
                type: 'timer_trigger',
                timestamp: 100,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    timerId: 'character:alice',
                    prompt: 'aggregate safely',
                },
            },
            {
                id: `ack-residual-${retainedCount}-b`,
                type: 'timer_trigger',
                timestamp: 200,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    timerId: 'character:alice',
                    prompt: 'aggregate safely',
                },
            },
        ];
        let queue = structuredClone(originalQueue);
        let generations = 0;
        const initial = makeContext();
        initial.generateQuietPrompt = async () => {
            generations++;
            return 'durably saved aggregate';
        };
        const harness = makeHarness(initial, async (url, options) => {
            if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
                return response(structuredClone(queue));
            }
            if (url.endsWith('/queue/ack')) {
                if (retainedCount === 1) queue = [queue[1]];
                return response({
                    success: true,
                    removed: retainedCount === 2 ? 0 : 1,
                });
            }
            if (url === '/api/chats/get') {
                return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
            }
            return response({});
        });

        await harness.api.processOfflineQueue();
        assert.equal(
            await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
            false,
            `retaining ${retainedCount} requested event(s) cannot be reported as success`,
        );
        assert.equal(generations, 1);
        assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
        assert.equal(harness.api.__getState().offlineQueueSnapshot.length, retainedCount);
    }
});

test('failed ACK response is reconciled as success when a fresh queue read proves the server removed the batch', async () => {
    let queue = [{
        id: 'ack-response-lost',
        type: 'timer_trigger',
        timestamp: 100,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'save once',
        },
    }];
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'persisted before ACK response failed';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            queue = [];
            return response(
                { error: 'response connection closed after commit' },
                { ok: false, status: 503, statusText: 'Unavailable' },
            );
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );
    assert.equal(generations, 1);
    assert.deepEqual(queue, []);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
    assert.deepEqual(harness.api.__getState().offlineQueueSnapshot, []);
});

test('duplicate IDs anywhere in the queue fail closed for single, all, and ignore actions', async () => {
    const collisionQueues = {
        'timer/task': [
            {
                id: 'cross-type-duplicate',
                type: 'timer_trigger',
                timestamp: 1,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    timerId: 'character:alice',
                },
            },
            {
                id: 'cross-type-duplicate',
                type: 'scheduled_task_trigger',
                timestamp: 2,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    taskId: 'task-alice',
                    taskName: 'Alice task',
                },
            },
        ],
        'Alice/Bob': [
            {
                id: 'cross-role-duplicate',
                type: 'timer_trigger',
                timestamp: 1,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    timerId: 'character:alice',
                },
            },
            {
                id: 'cross-role-duplicate',
                type: 'timer_trigger',
                timestamp: 2,
                data: {
                    characterKey: 'avatar:Bob.png',
                    characterId: '1',
                    timerId: 'character:bob',
                },
            },
        ],
        'unsafe/safe': [
            {
                id: 'unsafe-safe-duplicate',
                type: 'timer_trigger',
                timestamp: 1,
                data: {
                    characterId: '99',
                    timerId: 'legacy-default',
                },
            },
            {
                id: 'unsafe-safe-duplicate',
                type: 'timer_trigger',
                timestamp: 2,
                data: {
                    characterKey: 'avatar:Alice.png',
                    characterId: '0',
                    timerId: 'character:alice',
                },
            },
        ],
    };
    const actions = {
        single: api => api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        all: api => api.processOfflineQueue({ confirmed: true }),
        ignore: api => api.ignoreCurrentOfflineQueue(),
    };

    for (const [collisionName, queue] of Object.entries(collisionQueues)) {
        for (const [actionName, runAction] of Object.entries(actions)) {
            let generations = 0;
            let acknowledgements = 0;
            const initial = makeContext();
            initial.generateQuietPrompt = async () => {
                generations++;
                return 'must not generate for an ambiguous event ID';
            };
            const harness = makeHarness(initial, async (url) => {
                if (url.endsWith('/queue')) return response(structuredClone(queue));
                if (url.endsWith('/queue/ack')) {
                    acknowledgements++;
                    return response({ success: true, removed: 0 });
                }
                if (url === '/api/chats/get') {
                    return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
                }
                return response({});
            });

            await harness.api.processOfflineQueue();
            await runAction(harness.api);

            assert.equal(
                generations,
                0,
                `${collisionName}/${actionName}: duplicate ID must be rejected before model generation`,
            );
            assert.equal(
                acknowledgements,
                0,
                `${collisionName}/${actionName}: duplicate ID must be rejected before every ACK, including legacy cleanup`,
            );
            assert.equal(
                initial.chat.length,
                1,
                `${collisionName}/${actionName}: fail-closed validation must not write chat`,
            );
        }
    }
});

test('all-mode replay rejects a current-character event without an ID before model generation', async () => {
    const queue = [{
        type: 'timer_trigger',
        timestamp: 1,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'must not be generated without an ACK identity',
        },
    }];
    let generations = 0;
    let acknowledgements = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must not generate';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) return response(structuredClone(queue));
        if (url.endsWith('/queue/ack')) acknowledgements++;
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true }),
        false,
    );
    assert.equal(generations, 0);
    assert.equal(acknowledgements, 0);
    assert.equal(initial.chat.length, 1);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
});

test('single replay discards an in-flight result after Alice to Bob to Alice ABA scope changes', async () => {
    const generationGate = deferred();
    const queue = [{
        id: 'aba-alice-event',
        type: 'timer_trigger',
        timestamp: 1,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'must be discarded after ABA navigation',
        },
    }];
    let generations = 0;
    let acknowledgements = 0;
    const alice = makeContext();
    alice.generateQuietPrompt = async () => {
        generations++;
        return generationGate.promise;
    };
    const harness = makeHarness(alice, async (url) => {
        if (url.endsWith('/queue')) return response(structuredClone(queue));
        if (url.endsWith('/queue/ack')) {
            acknowledgements++;
            return response({ success: true, removed: 1 });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(alice.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    const replay = harness.api.processOfflineQueue({ confirmed: true, mode: 'single' });
    await waitFor(() => generations === 1, 'single replay never reached model generation');

    const bob = makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: alice.extensionSettings[MODULE_NAME],
    });
    harness.setContext(bob);
    harness.api.__setCharacterScopeRevision(1);
    harness.setContext(alice);
    harness.api.__setCharacterScopeRevision(2);
    generationGate.resolve('stale ABA generation');

    assert.equal(await replay, false);
    assert.equal(generations, 1);
    assert.equal(acknowledgements, 0);
    assert.equal(alice.chat.length, 1);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
});

test('clear remains blocked while a confirmed replay waits for its post-ACK queue verification', async () => {
    const verificationGate = deferred();
    let queue = [{
        id: 'verify-lock-event',
        type: 'timer_trigger',
        timestamp: 1,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'verify before reporting success',
        },
    }];
    let queueReads = 0;
    let deleteCalls = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => 'durably persisted before verification';
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            queueReads++;
            if (queueReads === 3) return verificationGate.promise;
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue') && options?.method === 'DELETE') {
            deleteCalls++;
            queue = [];
            return response({ success: true, removed: 1, queueSize: 0 });
        }
        if (url.endsWith('/queue/ack')) {
            const body = JSON.parse(options.body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    const replay = harness.api.processOfflineQueue({ confirmed: true, mode: 'single' });
    await waitFor(() => queueReads === 3, 'replay did not reach post-ACK queue verification');

    assert.equal(harness.api.__getState().offlineQueueReviewState, 'processing');
    assert.equal(harness.api.__getState().offlineQueueProcessingAction, 'single');
    assert.equal(await harness.api.clearOfflineQueue(), false);
    assert.equal(deleteCalls, 0);

    verificationGate.resolve(response([]));
    assert.equal(await replay, true);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
    assert.equal(harness.api.__getState().offlineQueueProcessingAction, null);
});

test('switching from single to all after a saved A+B batch only repairs the failed ACK', async () => {
    let queue = [
        {
            id: 'single-to-all-a',
            type: 'timer_trigger',
            timestamp: 100,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'aggregate A',
            },
        },
        {
            id: 'single-to-all-b',
            type: 'timer_trigger',
            timestamp: 200,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                timerId: 'character:alice',
                prompt: 'aggregate B',
            },
        },
    ];
    let generations = 0;
    let acknowledgementAttempts = 0;
    const acknowledgementBodies = [];
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'one saved A+B aggregate';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementAttempts++;
            const body = JSON.parse(options.body);
            acknowledgementBodies.push(body);
            if (acknowledgementAttempts === 1) {
                return response(
                    { error: 'first ACK failed' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        false,
    );
    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);

    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true }),
        true,
    );
    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);
    assert.equal(acknowledgementAttempts, 2);
    assert.deepEqual(acknowledgementBodies.at(-1), {
        eventIds: ['single-to-all-a', 'single-to-all-b'],
    });
    assert.deepEqual(queue, []);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
});

test('a live pending message with a failed ACK enters review and single replay does not call the model again', async () => {
    const event = {
        id: 'live-saved-ack-failed',
        type: 'timer_trigger',
        timestamp: 100,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
            prompt: 'live event must be generated once',
            pressureLevel: 1,
        },
    };
    let queue = [];
    let generations = 0;
    let acknowledgementAttempts = 0;
    let pendingReads = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'one durably saved live reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            queue = [event];
            return response({ events: [structuredClone(event)] });
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementAttempts++;
            if (acknowledgementAttempts === 1) {
                return response(
                    { error: 'live ACK failed' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            const body = JSON.parse(options.body);
            queue = queue.filter(item => !body.eventIds.includes(item.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    await harness.api.pollForEvents();

    assert.equal(pendingReads, 1);
    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);
    assert.equal(acknowledgementAttempts, 1);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.deepEqual(
        harness.api.__getState().offlineQueueSnapshot.map(item => item.id),
        ['live-saved-ack-failed'],
    );

    assert.equal(
        await harness.api.processOfflineQueue({ confirmed: true, mode: 'single' }),
        true,
    );
    assert.equal(generations, 1);
    assert.equal(initial.chat.length, 2);
    assert.equal(acknowledgementAttempts, 2);
    assert.deepEqual(queue, []);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'ready');
});

test('failed in-flight clear with an invalidated epoch automatically re-reviews the latest queue', async () => {
    const deleteGate = deferred();
    const oldEvent = {
        id: 'clear-old-snapshot',
        type: 'timer_trigger',
        timestamp: 1,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
        },
    };
    const latestEvent = {
        id: 'clear-latest-snapshot',
        type: 'timer_trigger',
        timestamp: 2,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            timerId: 'character:alice',
        },
    };
    let queue = [oldEvent];
    let deleteCalls = 0;
    let queueReads = 0;
    const harness = makeHarness(undefined, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            queueReads++;
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue') && options?.method === 'DELETE') {
            deleteCalls++;
            return deleteGate.promise;
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), false);
    const clear = harness.api.clearOfflineQueue();
    await waitFor(() => deleteCalls === 1, 'clear did not reach its DELETE request');

    queue = [latestEvent];
    assert.equal(harness.api.invalidateOfflineQueueReview('clear-race'), true);
    deleteGate.resolve(response(
        { error: 'DELETE storage failure' },
        { ok: false, status: 503, statusText: 'Unavailable' },
    ));

    assert.equal(await clear, false);
    assert.ok(queueReads >= 2, 'failed stale clear must perform a fresh durable queue read');
    const state = harness.api.__getState();
    assert.equal(state.offlineQueueReviewState, 'review');
    assert.equal(state.offlineQueueReviewedEpoch, state.offlineQueueReviewEpoch);
    assert.equal(state.offlineQueueModalVisible, true);
    assert.deepEqual(state.offlineQueueSnapshot.map(event => event.id), ['clear-latest-snapshot']);
});

test('failed first confirmed replay event stays queued and blocks later automatic retries', async () => {
    const queue = [
        {
            id: 'evt-confirmed-save-failed',
            type: 'timer_trigger',
            timestamp: 14,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'first must fail safely',
            },
        },
        {
            id: 'evt-confirmed-must-wait',
            type: 'timer_trigger',
            timestamp: 15,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'second must not run',
            },
        },
    ];
    let generations = 0;
    let acknowledgementCalls = 0;
    let pendingReads = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'generated but not durably saved';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgementCalls++;
            return response({ success: true, removed: 0 });
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            return response({ events: structuredClone(queue) });
        }
        if (url === '/api/chats/get') {
            return response([]);
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), false);
    assert.equal(await harness.api.processOfflineQueue({ confirmed: true }), false);
    assert.equal(generations, 1);
    assert.equal(acknowledgementCalls, 0);
    assert.equal(initial.chat.length, 1);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 2);
    assert.equal(harness.api.__getState().offlineQueueModalVisible, true);

    await harness.api.pollForEvents();
    assert.equal(pendingReads, 0);
    assert.equal(generations, 1);
    assert.equal(acknowledgementCalls, 0);
});

test('queue management cannot reset or clear an in-flight confirmed replay', async () => {
    let queue = [{
        id: 'evt-in-flight',
        type: 'timer_trigger',
        timestamp: 14,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            prompt: 'approved',
        },
    }];
    let deleteCalls = 0;
    let generations = 0;
    let releaseDelay;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'in-flight reply';
    };
    const harness = makeHarness(initial, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue') && options?.method === 'DELETE') {
            deleteCalls++;
            return response({ success: true, removed: queue.length, queueSize: 0 });
        }
        if (url.endsWith('/queue/ack')) {
            const body = JSON.parse(options.body);
            queue = queue.filter(event => !body.eventIds.includes(event.id));
            return response({ success: true, removed: body.eventIds.length });
        }
        if (url === '/api/chats/get') {
            return response([{ chat_metadata: {} }, structuredClone(initial.chat.at(-1))]);
        }
        return response({});
    });
    await harness.api.processOfflineQueue();
    harness.sandbox.setTimeout = callback => {
        releaseDelay = callback;
        return 1;
    };

    const replay = harness.api.processOfflineQueue({ confirmed: true });
    await waitFor(() => typeof releaseDelay === 'function', 'confirmed replay did not reach its delay gate');
    assert.equal(typeof releaseDelay, 'function');
    const duplicateReplay = harness.api.processOfflineQueue({ confirmed: true });
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'processing');
    assert.equal(await harness.api.openOfflineQueueManager(), false);
    assert.equal(await harness.api.clearOfflineQueue(), false);
    assert.equal(deleteCalls, 0);

    releaseDelay();
    assert.deepEqual(await Promise.all([replay, duplicateReplay]), [true, true]);
    assert.equal(generations, 1);
    assert.equal(deleteCalls, 0);
});

test('confirmed replay freezes the selected character and chat before any paid generation', async () => {
    const queue = [
        {
            id: 'evt-alice',
            type: 'timer_trigger',
            timestamp: 14,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'Alice only',
            },
        },
        {
            id: 'evt-bob',
            type: 'timer_trigger',
            timestamp: 15,
            data: {
                characterKey: 'avatar:Bob.png',
                characterId: '1',
                prompt: 'Bob only',
            },
        },
    ];
    let releaseDelay;
    let generations = 0;
    const acknowledgements = [];
    const alice = makeContext();
    alice.generateQuietPrompt = async () => {
        generations++;
        return 'must not generate after switching';
    };
    const harness = makeHarness(alice, async (url, options) => {
        if (url.endsWith('/queue') && (options?.method || 'GET') === 'GET') {
            return response(structuredClone(queue));
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgements.push(JSON.parse(options.body));
            return response({ success: true, removed: 1 });
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    harness.sandbox.setTimeout = callback => {
        releaseDelay = callback;
        return 1;
    };
    const replay = harness.api.processOfflineQueue({ confirmed: true });
    await waitFor(() => typeof releaseDelay === 'function', 'confirmed replay did not reach its delay gate');

    const bob = makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        settings: alice.extensionSettings[MODULE_NAME],
    });
    bob.generateQuietPrompt = alice.generateQuietPrompt;
    harness.setContext(bob);
    harness.api.__setCharacterScopeRevision(1);
    releaseDelay();

    assert.equal(await replay, false);
    assert.equal(generations, 0);
    assert.deepEqual(acknowledgements, []);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 2);
});

test('a long polling gap rechecks the durable queue before reading pending events', async () => {
    const event = {
        id: 'evt-after-sleep',
        type: 'timer_trigger',
        timestamp: 17,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            prompt: 'wait for confirmation',
        },
    };
    let queueReads = 0;
    let pendingReads = 0;
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must remain blocked';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            return response(queueReads === 1 ? [] : [event]);
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            return response({ events: [event] });
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    harness.api.__setOfflineQueueLastPollTickAt(Date.now() - 20000);
    await harness.api.pollForEvents();

    assert.equal(queueReads, 2);
    assert.equal(pendingReads, 0);
    assert.equal(generations, 0);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueModalVisible, true);
});

test('a pending failure invalidates a ready gate even when connection UI is already offline', async () => {
    const event = {
        id: 'evt-after-outage',
        type: 'timer_trigger',
        timestamp: 18,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
            prompt: 'must require review after outage',
        },
    };
    let backlogExists = false;
    let queueReads = 0;
    let pendingReads = 0;
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must remain blocked';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/status')) return response({ apiVersion: 3, capabilities: ['character_timers_v1'] });
        if (url.endsWith('/queue')) {
            queueReads++;
            return response(backlogExists ? [event] : []);
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            if (pendingReads === 1) {
                return response(
                    { error: 'server unavailable' },
                    { ok: false, status: 503, statusText: 'Unavailable' },
                );
            }
            return response({ events: [event] });
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    await harness.api.pollForEvents();
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'unchecked');

    backlogExists = true;
    await harness.api.pollForEvents();
    assert.equal(queueReads, 2);
    assert.equal(pendingReads, 1);
    assert.equal(generations, 0);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueModalVisible, true);
});

test('opening a role rechecks events accumulated while another or no private chat was active', async () => {
    for (const origin of ['bob', 'none']) {
        const event = {
            id: `evt-inactive-alice-${origin}`,
            type: 'timer_trigger',
            timestamp: 18,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'must wait for Alice confirmation',
            },
        };
        let backlogExists = false;
        let queueReads = 0;
        let pendingReads = 0;
        let generations = 0;
        const initial = origin === 'bob'
            ? makeContext({ characterId: 1, chatId: 'bob-chat' })
            : makeContext({ characterId: null, chatId: '' });
        initial.generateQuietPrompt = async () => {
            generations++;
            return 'must remain blocked';
        };
        const harness = makeHarness(initial, async (url) => {
            if (url.endsWith('/queue')) {
                queueReads++;
                return response(backlogExists ? [event] : []);
            }
            if (url.endsWith('/pending')) {
                pendingReads++;
                return response({ events: [event] });
            }
            return response({});
        });

        assert.equal(await harness.api.processOfflineQueue(), true);
        backlogExists = true;
        if (origin === 'bob') {
            await harness.api.pollForEvents();
            assert.equal(pendingReads, 1);
        }

        const alice = makeContext();
        alice.generateQuietPrompt = initial.generateQuietPrompt;
        harness.setContext(alice);
        harness.api.__setCharacterScopeRevision(1);
        assert.equal(await harness.api.handleOfflineQueueChatChanged(alice), false);
        await harness.api.pollForEvents();

        assert.equal(queueReads, 2, `${origin}: newly opened Alice must force one durable queue read`);
        assert.equal(pendingReads, origin === 'bob' ? 1 : 0, `${origin}: review must block another pending read`);
        assert.equal(generations, 0, `${origin}: accumulated Alice event must not auto-generate`);
        assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
        assert.equal(harness.api.__getState().offlineQueueModalVisible, true);
    }
});

test('a second resume invalidation cannot be overwritten by an older empty queue response', async () => {
    const firstResumeRead = deferred();
    const event = {
        id: 'evt-newer-resume',
        type: 'timer_trigger',
        timestamp: 18,
        data: {
            characterKey: 'avatar:Alice.png',
            characterId: '0',
        },
    };
    let queueReads = 0;
    const harness = makeHarness(undefined, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            if (queueReads === 1) return response([]);
            if (queueReads === 2) return firstResumeRead.promise;
            return response([event]);
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    const firstResume = harness.api.handleOfflineQueueResume('pageshow');
    await waitFor(() => queueReads === 2, 'first resume review did not begin');
    const secondResume = harness.api.handleOfflineQueueResume('online');
    firstResumeRead.resolve(response([]));
    await Promise.all([firstResume, secondResume]);

    assert.equal(queueReads, 3);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueSnapshot[0].id, 'evt-newer-resume');
});

test('a failed live queue generation pauses all automatic retries for explicit review', async () => {
    const events = [
        {
            id: 'evt-failed-first',
            type: 'timer_trigger',
            timestamp: 19,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'first',
            },
        },
        {
            id: 'evt-must-wait',
            type: 'timer_trigger',
            timestamp: 20,
            data: {
                characterKey: 'avatar:Alice.png',
                characterId: '0',
                prompt: 'second',
            },
        },
    ];
    let queueReads = 0;
    let pendingReads = 0;
    let generations = 0;
    let acknowledgements = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return '';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            queueReads++;
            return response(queueReads === 1 ? [] : events);
        }
        if (url.endsWith('/pending')) {
            pendingReads++;
            return response({ events });
        }
        if (url.endsWith('/queue/ack')) {
            acknowledgements++;
        }
        return response({});
    });

    assert.equal(await harness.api.processOfflineQueue(), true);
    await harness.api.pollForEvents();
    assert.equal(generations, 1);
    assert.equal(acknowledgements, 0);
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
    assert.equal(harness.api.__getState().offlineQueueModalVisible, true);

    await harness.api.pollForEvents();
    assert.equal(pendingReads, 1);
    assert.equal(generations, 1);
});

test('a changed offline queue requires a fresh confirmation before any generation', async () => {
    const first = {
        id: 'evt-one',
        type: 'timer_trigger',
        timestamp: 15,
        data: { characterKey: 'avatar:Alice.png', characterId: '0' },
    };
    const second = {
        id: 'evt-two',
        type: 'timer_trigger',
        timestamp: 16,
        data: { characterKey: 'avatar:Alice.png', characterId: '0' },
    };
    let reads = 0;
    let generations = 0;
    const initial = makeContext();
    initial.generateQuietPrompt = async () => {
        generations++;
        return 'must reconfirm';
    };
    const harness = makeHarness(initial, async (url) => {
        if (url.endsWith('/queue')) {
            reads++;
            return response(reads === 1 ? [first] : [second]);
        }
        return response({});
    });

    await harness.api.processOfflineQueue();
    assert.equal(await harness.api.processOfflineQueue({ confirmed: true }), false);
    assert.equal(generations, 0);
    assert.equal(harness.api.__getState().offlineQueueSnapshot.length, 1);
    assert.equal(harness.api.__getState().offlineQueueSnapshot[0].id, 'evt-two');
    assert.equal(harness.api.__getState().offlineQueueReviewState, 'review');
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

test('guided tour starts at SillyTavern Extensions, expands AutoPulse, then covers only private controls', () => {
    const { api } = makeHarness();
    const selectors = [...api.guidedTourSteps].map(step => step.selector);
    assert.deepEqual(selectors, [
        '#extensions-settings-button > .drawer-toggle',
        '#autopulse_settings > .inline-drawer > .inline-drawer-toggle',
        '#autopulse_server_overview',
        '.autopulse-character-scope',
        '#autopulse_enabled',
        '#autopulse_interval_range',
        '#autopulse_prompt',
        '#autopulse_trigger_now',
    ]);
    assert.deepEqual(
        [...api.guidedTourSteps].slice(0, 2).map(step => step.action),
        [api.guidedTourActions.OPEN_EXTENSIONS, api.guidedTourActions.OPEN_AUTOPULSE],
    );
    assert.deepEqual(
        [...api.guidedTourSteps].slice(0, 2).map(step => [...step.fallbackSelectors]),
        [
            ['#extensions-settings-button > .drawer-toggle > .drawer-icon'],
            ['#autopulse_settings .inline-drawer-toggle'],
        ],
    );
    assert.equal([...api.guidedTourSteps].length, 8);
    assert.equal(selectors.some(selector => selector.startsWith('#rm_group')), false);
});

test('guided tour entry steps wait for real drawer state instead of treating hidden settings as open', () => {
    let extensionsClosed = true;
    let autoPulseHidden = true;
    const extensionsBlock = {
        hidden: false,
        classList: {
            contains(className) {
                return className === 'closedDrawer' && extensionsClosed;
            },
        },
    };
    const autoPulseContent = {
        hidden: false,
        classList: { contains() { return false; } },
    };
    const fakeRoot = {
        querySelector(selector) {
            if (selector === '#rm_extensions_block') return extensionsBlock;
            if (selector.includes('inline-drawer-content')) {
                return {
                    ...autoPulseContent,
                    hidden: autoPulseHidden,
                };
            }
            return null;
        },
    };
    const { api } = makeHarness();
    assert.equal(api.isExtensionsSettingsOpen(fakeRoot), false);
    assert.equal(api.isAutoPulseSettingsOpen(fakeRoot), false);
    extensionsClosed = false;
    assert.equal(api.isExtensionsSettingsOpen(fakeRoot), true);
    assert.equal(api.isAutoPulseSettingsOpen(fakeRoot), false);
    autoPulseHidden = false;
    assert.equal(api.isAutoPulseSettingsOpen(fakeRoot), true);
});

test('guided tour waits for animation completion and a non-zero next target', () => {
    let nextTargetHeight = 0;
    let innerAnimating = true;
    const extensionsBlock = {
        hidden: false,
        classList: { contains() { return false; } },
    };
    const innerContent = {
        hidden: false,
        classList: { contains() { return false; } },
    };
    const innerToggle = {
        getBoundingClientRect() {
            return { width: 20, height: nextTargetHeight };
        },
    };
    const serverOverview = {
        getBoundingClientRect() {
            return { width: 120, height: nextTargetHeight };
        },
    };
    const fakeRoot = {
        querySelector(selector) {
            if (selector === '#rm_extensions_block') return extensionsBlock;
            if (selector.includes('inline-drawer-content')) return innerContent;
            if (selector.includes('inline-drawer-toggle')) return innerToggle;
            if (selector === '#autopulse_server_overview') return serverOverview;
            return null;
        },
    };
    const harness = makeHarness();
    harness.sandbox.$ = () => ({ is: () => innerAnimating });
    assert.equal(harness.api.isGuidedTourActionReadyToAdvance(0, fakeRoot), false);
    nextTargetHeight = 20;
    assert.equal(harness.api.isGuidedTourActionReadyToAdvance(0, fakeRoot), true);
    assert.equal(harness.api.isGuidedTourActionReadyToAdvance(1, fakeRoot), false);
    innerAnimating = false;
    assert.equal(harness.api.isGuidedTourActionReadyToAdvance(1, fakeRoot), true);
});

test('guided tour target lookup uses a clickable selector fallback', () => {
    const fallback = {
        getBoundingClientRect() {
            return { width: 32, height: 32 };
        },
    };
    const root = {
        querySelector(selector) {
            return selector === '#fallback' ? fallback : null;
        },
    };
    const { api } = makeHarness();
    assert.equal(api.findVisibleTourTarget(['#missing', '#fallback'], root), fallback);
});

test('guided tour start leaves the SillyTavern settings drawers for the user to open', () => {
    const start = SOURCE.slice(
        SOURCE.indexOf('function startGuidedTour('),
        SOURCE.indexOf('function normalizeIndependentApiEndpoint('),
    );
    assert.ok(start.length > 0);
    assert.doesNotMatch(start, /ensureGuidedTourSurfaceVisible\(\)/);
    assert.doesNotMatch(start, /aria-modal="true"/);
    assert.match(start, /aria-describedby="autopulse_tour_body"/);
    assert.match(SOURCE, /waitingForTargetAction[\s\S]*guidedTourState\.next\.disabled\s*=\s*waitingForTargetAction/);
    assert.match(SOURCE, /target\.addEventListener\?\.\('click',\s*guidedTourState\.targetActionHandler\)/);
    assert.match(SOURCE, /target\.addEventListener\?\.\('keydown',\s*guidedTourState\.targetActionKeyHandler\)/);
    assert.match(SOURCE, /if\s*\(event\.key\s*===\s*'Escape'\)[\s\S]*?stopGuidedTour\(false\)/);
});

test('automatic first-run tour waits for a visible native SillyTavern dialog', () => {
    let dialogOpen = true;
    let starts = 0;
    const popup = {
        hidden: false,
        getBoundingClientRect() {
            return { width: 480, height: 320 };
        },
    };
    const extensionsToggle = {
        hidden: false,
        getBoundingClientRect() {
            return { width: 32, height: 32 };
        },
    };
    const fakeRoot = {
        querySelector(selector) {
            if (selector === 'dialog[open]') return dialogOpen ? popup : null;
            if (selector === '#shadow_popup') return null;
            if (selector === '#extensions-settings-button > .drawer-toggle') return extensionsToggle;
            return null;
        },
    };
    const { api } = makeHarness();
    const startTour = () => { starts++; };

    assert.equal(api.hasVisibleNativeBlockingPopup(fakeRoot), true);
    assert.equal(api.tryStartAutomaticGuidedTour(fakeRoot, startTour), false);
    assert.equal(starts, 0);

    dialogOpen = false;
    assert.equal(api.hasVisibleNativeBlockingPopup(fakeRoot), false);
    assert.equal(api.tryStartAutomaticGuidedTour(fakeRoot, startTour), true);
    assert.equal(starts, 1);
});

test('automatic first-run scheduler keeps polling and resumes after the native dialog closes', () => {
    let dialogOpen = true;
    let starts = 0;
    const queuedTimeouts = [];
    const queuedIntervals = [];
    const clearedIntervals = [];
    const popup = {
        hidden: false,
        getBoundingClientRect() {
            return { width: 480, height: 320 };
        },
    };
    const extensionsToggle = {
        hidden: false,
        getBoundingClientRect() {
            return { width: 32, height: 32 };
        },
    };
    const fakeRoot = {
        querySelector(selector) {
            if (selector === 'dialog[open]') return dialogOpen ? popup : null;
            if (selector === '#shadow_popup') return null;
            if (selector === '#extensions-settings-button > .drawer-toggle') return extensionsToggle;
            return null;
        },
    };
    const harness = makeHarness();
    harness.sandbox.setTimeout = callback => {
        queuedTimeouts.push(callback);
        return 41;
    };
    harness.sandbox.setInterval = callback => {
        queuedIntervals.push(callback);
        return 71;
    };
    harness.sandbox.clearInterval = timerId => {
        clearedIntervals.push(timerId);
    };

    harness.api.scheduleAutomaticGuidedTour({
        root: fakeRoot,
        startTour: () => { starts++; },
        delayMs: 700,
        pollMs: 250,
    });
    assert.equal(queuedTimeouts.length, 1);
    queuedTimeouts[0]();
    assert.equal(starts, 0);
    assert.equal(queuedIntervals.length, 1);

    dialogOpen = false;
    queuedIntervals[0]();
    assert.equal(starts, 1);
    assert.deepEqual(clearedIntervals, [71]);
});

test('automatic first-run tour also waits until the Extensions entry has a visible box', () => {
    let entryHeight = 0;
    let starts = 0;
    const extensionsToggle = {
        hidden: false,
        getBoundingClientRect() {
            return { width: 32, height: entryHeight };
        },
    };
    const fakeRoot = {
        querySelector(selector) {
            if (selector === 'dialog[open]' || selector === '#shadow_popup') return null;
            if (selector === '#extensions-settings-button > .drawer-toggle') return extensionsToggle;
            return null;
        },
    };
    const { api } = makeHarness();
    const startTour = () => { starts++; };

    assert.equal(api.isAutomaticGuidedTourSurfaceReady(fakeRoot), false);
    assert.equal(api.tryStartAutomaticGuidedTour(fakeRoot, startTour), false);
    assert.equal(starts, 0);

    entryHeight = 32;
    assert.equal(api.isAutomaticGuidedTourSurfaceReady(fakeRoot), true);
    assert.equal(api.tryStartAutomaticGuidedTour(fakeRoot, startTour), true);
    assert.equal(starts, 1);
});

test('popup gating is limited to automatic startup and manual replay remains immediate', () => {
    const start = SOURCE.slice(
        SOURCE.indexOf('function startGuidedTour('),
        SOURCE.indexOf('function normalizeIndependentApiEndpoint('),
    );
    assert.match(start, /cancelAutomaticGuidedTourWait\(\);/);
    assert.doesNotMatch(start, /hasVisibleNativeBlockingPopup|isAutomaticGuidedTourSurfaceReady/);
    assert.match(
        SOURCE,
        /\$\('#autopulse_start_tour, #autopulse_restart_tour'\)\.on\('click',\s*\(\)\s*=>\s*startGuidedTour\(\)\)/,
    );
    assert.match(
        SOURCE,
        /if\s*\(!getSettings\(\)\.onboardingCompleted\)\s*\{\s*scheduleAutomaticGuidedTour\(\);\s*\}/,
    );
});

test('guided tour controls do not trigger SillyTavern outside-drawer dismissal', () => {
    const start = SOURCE.slice(
        SOURCE.indexOf('function startGuidedTour('),
        SOURCE.indexOf('function normalizeIndependentApiEndpoint('),
    );
    assert.match(start, /const keepSettingsDrawerOpen = event => event\.stopPropagation\(\);/);
    assert.match(start, /popover\.addEventListener\('mousedown', keepSettingsDrawerOpen\);/);
    assert.match(
        start,
        /popover\.addEventListener\('touchstart', keepSettingsDrawerOpen, \{ passive: true \}\);/,
    );
    assert.doesNotMatch(
        start,
        /guidedTourState\.target\.addEventListener\('(mousedown|touchstart)', keepSettingsDrawerOpen/,
    );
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
        /\.autopulse-tour-pointer\s*\{[^}]*display:\s*grid;/s,
    );
    assert.match(
        STYLE,
        /\.autopulse-tour-pointer\[hidden\]\s*\{[^}]*display:\s*none\s*!important;/s,
    );
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-popover\s*\{[^}]*left:\s*12px\s*!important;[^}]*top:\s*auto\s*!important;[^}]*right:\s*12px;[^}]*bottom:\s*12px;[^}]*bottom:\s*max\(12px,\s*env\(safe-area-inset-bottom,\s*0px\)\);/s,
    );
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-popover::before\s*\{[^}]*display:\s*none;/s,
    );
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-pointer:not\(\[hidden\]\)\s*\{[^}]*display:\s*grid;/s,
    );
    assert.match(
        STYLE,
        /@media\s*\(max-width:\s*600px\)[\s\S]*?\.autopulse-tour-actions\s*>\s*\.menu_button\s*\{[^}]*min-width:\s*0;[^}]*white-space:\s*normal;/s,
    );
});

test('coachmark overlay stays above the highlighted target shadow', () => {
    const overlayZ = Number(STYLE.match(/\.autopulse-tour-overlay\s*\{[^}]*z-index:\s*(\d+);/s)?.[1]);
    const targetZ = Number(STYLE.match(/\.autopulse-tour-target\s*\{[^}]*z-index:\s*(\d+)\s*!important;/s)?.[1]);
    assert.ok(Number.isFinite(overlayZ));
    assert.ok(Number.isFinite(targetZ));
    assert.ok(overlayZ > targetZ, `overlay z-index ${overlayZ} must be above target ${targetZ}`);
    assert.match(STYLE, /\.autopulse-tour-popover\s*\{[^}]*z-index:\s*1;/s);
    assert.match(STYLE, /\.autopulse-tour-overlay\s*\{[^}]*pointer-events:\s*none;/s);
    assert.match(STYLE, /\.autopulse-tour-action-target\s*\{[^}]*cursor:\s*pointer\s*!important;/s);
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
    const settings = { jealousyCharacters: ['avatar:Alice.png', '0'] };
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
    assert.deepEqual(Array.from(settings.pendingJealousyIndexes), ['0']);
});

test('reorder before first upgrade never promotes or deletes a numeric API key', async () => {
    const ctx = makeContext();
    ctx.characters.reverse();
    const calls = [];
    const configs = { 0: { apiKey: 'fixture' }, 'avatar:Alice.png': { apiKey: 'stable' } };
    const { api } = makeHarness(ctx, async (url, options) => {
        calls.push(options.method);
        return response({ success: true, configs });
    });
    await api.loadJealousyCharConfigs();
    assert.deepEqual(calls, ['GET']);
    assert.deepEqual(Array.from(api.migrateJealousyConfigMap(configs).pendingIndexes), ['0']);
    assert.equal(api.__getJealousyState().configs['avatar:Bob.png'], undefined);
    assert.equal(api.__getJealousyState().configs['avatar:Alice.png'].apiKey, 'stable');
});

test('reorder while private chat is loading cancels independent generation', async () => {
    const ctx = makeContext();
    const gate = deferred();
    const calls = [];
    const { api } = makeHarness(ctx, async url => {
        calls.push(url);
        return gate.promise;
    });
    api.__setJealousyState({ configs: { 'avatar:Alice.png': { apiEndpoint: 'https://a.invalid', apiKey: 'fixture' } } });
    const request = api.callJealousyAPI('0', 'test');
    ctx.characters.reverse();
    gate.resolve(response([{ mes: 'Alice private' }]));
    await assert.rejects(request, /角色已变更/);
    assert.deepEqual(calls, ['/api/chats/get']);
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
            return response({ success: true, taskId: writes[0].id, task: writes[0] });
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
        return response((options?.method || 'GET') === 'DELETE' ? { success: true, removed: true } : {});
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

test('jealousy notifications persist without timers or a three-message cap until their accessible close button is clicked', async () => {
    const harness = makeHarness();
    const removalCallbacks = [];
    harness.sandbox.setTimeout = callback => {
        removalCallbacks.push(callback);
        return removalCallbacks.length;
    };

    harness.api.showJealousyPopup('Alice', '/alice.png', 'Where did you go?');
    harness.api.showJealousyPopup('Bob', '/bob.png', 'I saw that.');
    harness.api.showJealousyPopup('Carol', '/carol.png', 'Who was that?');
    harness.api.showJealousyPopup('Diana', '/diana.png', 'Answer me.');

    const container = harness.sandbox.document.getElementById('autopulse_jealousy_container');
    assert.equal(container.children.length, 4);
    assert.equal(removalCallbacks.length, 0);

    const firstPopup = container.children[0];
    const firstClose = firstPopup.querySelector('.autopulse-jealousy-close');
    assert.equal(firstClose.tagName, 'BUTTON');
    assert.equal(firstClose.textContent, '×');
    assert.equal(firstClose.getAttribute('type'), 'button');
    assert.equal(firstClose.getAttribute('aria-label'), '关闭 Alice 的嫉妒消息');

    await firstClose.emit('click');
    assert.equal(firstPopup.classList.contains('autopulse-jealousy-exit'), true);
    assert.equal(container.children.length, 4);
    assert.equal(removalCallbacks.length, 1);

    removalCallbacks.shift()();
    assert.equal(container.children.length, 3);
    assert.equal(container.children[0].querySelector('.autopulse-jealousy-name').textContent, 'Bob 💢');
});

test('jealousy popup preserves the complete message instead of truncating after 200 characters', () => {
    const harness = makeHarness();
    const fullMessage = `${'很在意。'.repeat(60)}正文结尾标记`;

    harness.api.showJealousyPopup('Alice', '/alice.png', fullMessage);

    const popup = harness.sandbox.document
        .getElementById('autopulse_jealousy_container')
        .children[0];
    assert.equal(popup.querySelector('.autopulse-jealousy-body').textContent, fullMessage);
    assert.match(popup.querySelector('.autopulse-jealousy-body').textContent, /正文结尾标记$/);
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
        return response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 60000 } });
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
    syncGate.resolve(response({ success: true, timer: { enabled: true, nextTriggerAt: Date.now() + 60000 } }));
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
                apiVersion: 3, capabilities: ['character_timers_v1'],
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

test('jealousy context depth zero sends no private-chat messages to an independent provider', async () => {
    const ctx = makeContext({
        characterId: 1,
        chatId: 'bob-chat',
        chat: [{ is_user: true, mes: 'BOB_PRIVATE_CONTEXT_MUST_NOT_LEAK' }],
    });
    let privateChatReads = 0;
    const harness = makeHarness(ctx, async (url) => {
        if (url === '/api/chats/get') {
            privateChatReads++;
            return response([
                { chat_metadata: {} },
                { is_user: true, mes: 'ALICE_PRIVATE_CONTEXT_MUST_NOT_LEAK' },
            ]);
        }
        return response({});
    });
    const aliceKey = harness.api.getStableCharacterKey(ctx.characters[0]);
    harness.api.getSettings().jealousyContextDepth = 0;
    harness.api.__setJealousyState({
        contextCache: {
            [aliceKey]: [{ role: 'assistant', content: 'CACHED_PRIVATE_CONTEXT_MUST_NOT_LEAK' }],
        },
    });

    const messages = await harness.api.buildIsolatedJealousyMessages(
        '0',
        'JEALOUSY_INSTRUCTION',
        false,
        '',
    );
    const serialized = JSON.stringify(messages);

    assert.equal(privateChatReads, 0);
    assert.match(serialized, /Alice|JEALOUSY_INSTRUCTION/);
    assert.doesNotMatch(serialized, /PRIVATE_CONTEXT_MUST_NOT_LEAK/);
    assert.deepEqual(
        Array.from(harness.api.takeRecentJealousyMessages(['secret'], 0.5)),
        [],
    );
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

const htmlResponse = () => ({ ...response(null), json: async () => { throw new SyntaxError('<!DOCTYPE fixture'); } });
const backlog = { id: 'test', timestamp: 1, type: 'timer_trigger', data: { characterKey: 'avatar:Alice.png' } };

test('HTML, malformed JSON and invalid queue shapes never authorize pending on reconnect', async () => {
    for (const invalid of [htmlResponse(), response(null), response({}), response([null]), response([{}]),
        { ...response([]), json: async () => JSON.parse('[') }, response([], { ok: false, status: 403 })]) {
        let reads = 0;
        let paid = 0;
        const ctx = makeContext();
        ctx.generateQuietPrompt = () => paid++;
        const urls = [];
        const { api } = makeHarness(ctx, async url => {
            urls.push(url);
            if (url.endsWith('/queue')) return reads++ ? response([backlog]) : invalid;
            return response({ events: [backlog] });
        });
        await api.pollForEvents();
        assert.equal(api.__getState().offlineQueueReviewState, 'unchecked');
        await api.pollForEvents();
        assert.equal(api.__getState().offlineQueueReviewState, 'review');
        assert.equal(urls.every(url => url.endsWith('/queue')), true);
        assert.equal(paid, 0);
    }
});

test('runtime status failure blocks even a previously reviewed queue until compatibility returns', async () => {
    let status = response({ apiVersion: 3, capabilities: ['character_timers_v1'] });
    let pending = 0;
    const { api } = makeHarness(undefined, async url => {
        if (url.endsWith('/status')) return status;
        if (url.endsWith('/queue')) return response([]);
        pending++;
        return response({ events: [] });
    });
    assert.equal(await api.checkServerConnection(), true);
    await api.pollForEvents();
    for (status of [htmlResponse(), response({ apiVersion: 2, capabilities: [] }), response({ apiVersion: 3 })]) {
        assert.equal(await api.checkServerConnection(), false);
        await api.pollForEvents();
        assert.equal(pending, 1);
    }
});

test('invalid pending, ACK and clear responses cannot count as success', async () => {
    for (const [path, method, payload] of [
        ['/pending', 'GET', { events: [backlog, backlog] }],
        ['/pending', 'GET', { events: {} }],
        ['/queue/ack', 'POST', { success: true }],
        ['/queue', 'DELETE', { success: true, removed: 1, queueSize: 1 }],
    ]) {
        const { api } = makeHarness(undefined, async () => response(payload));
        await assert.rejects(api.pluginRequest(path, method), /响应无效/);
    }
});

test('config PUT reports safe errors and never caches failed saves', async () => {
    for (const [result, expected] of [
        [htmlResponse(), /安装/], [response({ success: 'true', error: 'fixture' }), /版本/],
        [response({ success: true }, { ok: false, status: 403 }), /403/],
        [response({ error: 'fixture' }, { ok: false, status: 500 }), /500/],
    ]) {
        const { api } = makeHarness(undefined, async () => result);
        const saved = await api.saveJealousyCharConfig('0', { apiKey: 'fixture' });
        assert.equal(saved.success, false);
        assert.match(saved.error, expected);
        assert.doesNotMatch(saved.error, /fixture|DOCTYPE/);
        assert.equal(Object.keys(api.__getJealousyState().configs).length, 0);
    }
});

test('responses rejected before POST and timed out generation releases lock without retry', async () => {
    let signal, expire;
    const calls = [];
    const { api, sandbox } = makeHarness(undefined, async (url, options) => {
        calls.push(url);
        signal = options.signal;
        return new Promise(() => {});
    });
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = callback => { expire = callback; };
    api.getSettings().jealousyContextDepth = 0;
    const config = { apiEndpoint: 'https://a.invalid/v1/responses', apiKey: 'fixture' };
    api.__setJealousyState({ configs: { 'avatar:Alice.png': config } });
    await assert.rejects(api.callJealousyAPI('0', 'request'), /responses/);
    config.apiEndpoint = 'https://a.invalid/v1';
    const generation = api.generateJealousyMessage('0');
    await waitFor(() => signal);
    expire();
    await generation;
    assert.equal(signal.aborted, true);
    assert.deepEqual(calls, ['https://a.invalid/v1/chat/completions']);
    assert.equal(api.__getState().isGenerating, false);
});

test('native routes bind only non-secret fields and never switch profile or fall back on failure', async () => {
    const ctx = makeContext();
    let fallback = 0;
    ctx.generateRaw = () => fallback++;
    const calls = [];
    ctx.ConnectionManagerRequestService = {
        getSupportedProfiles: () => [{ id: 'one' }, { id: 'two' }],
        sendRequest: async id => { calls.push(id); return { content: 'profile' }; },
    };
    ctx.providerRequests = {
        hasKey: () => true,
        send: async req => { calls.push(req.url); return response({ choices: [{ message: { content: 'host' } }] }); },
    };
    const { api, sandbox } = makeHarness(ctx);
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = () => 7;
    const settings = api.getSettings();
    settings.jealousyContextDepth = 0;
    const config = { apiKey: 'fixture', apiEndpoint: 'https://a.invalid/v1/chat/completions', maxTokens: 120 };
    api.bindJealousyRoute('avatar:Alice.png', 'profile:one', config);
    api.bindJealousyRoute('avatar:Bob.png', 'profile:two', config);
    assert.equal(await api.callJealousyAPI('0', 'request'), 'profile');
    assert.equal(await api.callJealousyAPI('1', 'request'), 'profile');
    ctx.ConnectionManagerRequestService = null;
    await assert.rejects(api.callJealousyAPI('1', 'request'));
    api.bindJealousyRoute('avatar:Alice.png', 'host', config);
    assert.equal(await api.callJealousyAPI('0', 'request'), 'host');
    assert.equal(fallback, 0);
    assert.deepEqual(calls, ['one', 'two', config.apiEndpoint]);
    assert.doesNotMatch(JSON.stringify(settings), /fixture/);
});

test('an HTML content type cannot masquerade as an empty JSON queue', async () => {
    const { api } = makeHarness(undefined, async () => ({
        ...response([]), headers: { get: () => 'text/html; charset=utf-8' },
    }));
    assert.equal(await api.processOfflineQueue(), false);
    assert.equal(api.__getState().offlineQueueReviewState, 'unchecked');
});

test('legacy 404 makes exactly one POST and never echoes provider errors', async () => {
    const calls = [];
    const { api, sandbox } = makeHarness(undefined, async (url, options) => {
        calls.push([url, options.method]);
        return response({ error: 'sensitive provider details' }, { ok: false, status: 404 });
    });
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = () => 7;
    api.getSettings().jealousyContextDepth = 0;
    api.__setJealousyState({ configs: { 'avatar:Alice.png': { apiEndpoint: 'https://a.invalid', apiKey: 'fixture' } } });
    await assert.rejects(api.callJealousyAPI('0', 'test'), error =>
        /未重试/.test(error.message) && !/sensitive|fixture/.test(error.message));
    assert.deepEqual(calls, [['https://a.invalid/v1/chat/completions', 'POST']]);
});

test('host route refuses credentials in URLs and missing native keys', () => {
    const { api, context } = makeHarness();
    context.providerRequests = { hasKey: () => true };
    for (const apiEndpoint of ['http://a.invalid', 'https://user:fixture@a.invalid', 'https://a.invalid/?key=fixture']) {
        assert.throws(() => api.bindJealousyRoute('avatar:Alice.png', 'host', { apiEndpoint }));
    }
    context.providerRequests.hasKey = () => false;
    assert.throws(() => api.bindJealousyRoute('avatar:Alice.png', 'host', { apiEndpoint: 'https://a.invalid' }));
    assert.equal(Object.keys(api.getSettings().jealousyBindings).length, 0);
});
