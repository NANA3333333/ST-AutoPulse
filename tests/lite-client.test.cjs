const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lite = require('../ST-AutoPulse-Lite/index.js');
const SOURCE = fs.readFileSync(
    path.join(__dirname, '..', 'ST-AutoPulse-Lite', 'index.js'),
    'utf8',
);

function makeDomElement(tagName = 'div') {
    const attributes = new Map();
    const listeners = new Map();
    const element = {
        tagName: String(tagName).toUpperCase(),
        className: '',
        id: '',
        textContent: '',
        innerHTML: '',
        children: [],
        parentNode: null,
        parentElement: null,
        setAttribute(name, value) {
            const text = String(value);
            attributes.set(String(name), text);
            if (name === 'class') this.className = text;
            if (name === 'id') this.id = text;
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
        addEventListener(type, listener) {
            const list = listeners.get(type) || [];
            list.push(listener);
            listeners.set(type, list);
        },
        click() {
            for (const listener of listeners.get('click') || []) {
                listener.call(this, { type: 'click', target: this });
            }
        },
        querySelector(selector) {
            return findDomElements(this, selector)[0] || null;
        },
        querySelectorAll(selector) {
            return findDomElements(this, selector);
        },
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
    };
    return element;
}

function findDomElements(root, selector) {
    const matches = [];
    for (const child of root.children || []) {
        const matchesSelector = selector.startsWith('.')
            ? child.className.split(/\s+/).includes(selector.slice(1))
            : selector.startsWith('#')
                ? child.id === selector.slice(1)
                : child.tagName.toLowerCase() === selector.toLowerCase();
        if (matchesSelector) matches.push(child);
        matches.push(...findDomElements(child, selector));
    }
    return matches;
}

function makeDocument() {
    const body = makeDomElement('body');
    return {
        body,
        querySelector(selector) {
            return findDomElements(body, selector)[0] || null;
        },
        getElementById(id) {
            return findDomElements(body, `#${id}`)[0] || null;
        },
        createElement(tagName) {
            return makeDomElement(tagName);
        },
    };
}

function character(name, avatar, extra = {}) {
    return {
        name,
        avatar,
        description: `${name} description`,
        personality: `${name} personality`,
        scenario: `${name} scenario`,
        first_mes: `${name} hello`,
        chat: `${name}.jsonl`,
        ...extra,
    };
}

function createContext({
    characterId = 0,
    groupId = null,
    chatId = 'Alice.jsonl',
    characters = [character('Alice', 'alice.png'), character('Bob', 'bob.png')],
    chat = [{ is_user: true, mes: 'hello' }],
    generated = 'I missed you.',
    saveChat = async () => undefined,
    emitted = [],
} = {}) {
    return {
        characterId,
        groupId,
        chatId,
        characters,
        chat,
        name1: 'User',
        name2: characters[Number(characterId)]?.name || 'Character',
        extensionSettings: {
            'ST-AutoPulse-Lite': structuredClone(lite.DEFAULT_SETTINGS),
        },
        getCurrentChatId: () => chatId,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getThumbnailUrl: (_type, avatar) => `/thumb/${avatar}`,
        generateQuietPrompt: async () => generated,
        addOneMessage: () => undefined,
        saveChat,
        saveSettingsDebounced: () => undefined,
        eventTypes: {
            MESSAGE_RECEIVED: 'message_received',
            CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
        },
        eventSource: {
            emit: async (...args) => emitted.push(args),
        },
    };
}

let currentContext;
let originalFetch;
let originalToastr;
let originalDocument;

test.beforeEach(() => {
    lite.__clearAsyncState();
    currentContext = createContext();
    global.SillyTavern = { getContext: () => currentContext };
    originalFetch = global.fetch;
    originalToastr = global.toastr;
    originalDocument = global.document;
    global.toastr = {
        info() {},
        warning() {},
        success() {},
        error() {},
    };
    global.document = makeDocument();
    global.fetch = async () => ({
        ok: true,
        json: async () => [{ chat_metadata: {} }, ...currentContext.chat],
    });
});

test.afterEach(() => {
    lite.__clearAsyncState();
    global.fetch = originalFetch;
    global.toastr = originalToastr;
    global.document = originalDocument;
    delete global.SillyTavern;
});

test('characterId=0 is a valid private character target', () => {
    assert.equal(lite.hasCharacterId(currentContext), true);
    assert.equal(lite.hasPrivateChat(currentContext), true);
    assert.equal(lite.capturePrivateTarget(currentContext).characterId, '0');
});

test('group chat is rejected even when a transient member characterId exists', async () => {
    let generateCalls = 0;
    currentContext.groupId = 'group-1';
    currentContext.generateQuietPrompt = async () => {
        generateCalls++;
        return 'must not happen';
    };
    assert.equal(await lite.handleTrigger('', 'test'), false);
    assert.equal(generateCalls, 0);
    assert.equal(currentContext.chat.length, 1);
});

test('avatar-backed stable key survives character array reordering', () => {
    const alice = character('Alice', 'alice.png');
    const bob = character('Bob', 'bob.png');
    const before = lite.getStableCharacterKey(alice, 0);
    const reordered = [bob, alice];
    assert.equal(lite.getStableCharacterKey(reordered[1], 1), before);
    assert.equal(lite.findCharacterByKey({ characters: reordered }, before).id, '1');
});

test('profile fingerprint fallback survives reordering when avatar is absent', () => {
    const alice = character('Alice', '');
    const keyAtZero = lite.getStableCharacterKey(alice, 0);
    const keyAtFive = lite.getStableCharacterKey({ ...alice }, 5);
    assert.equal(keyAtFive, keyAtZero);
    assert.match(keyAtZero, /^profile:/);
});

test('legacy jealousy indexes await confirmation', () => {
    const settings = { jealousyCharacters: ['0', '1'] };
    const keys = lite.normalizeJealousyCharacterKeys(settings, currentContext);
    assert.deepEqual(keys, []);
    assert.deepEqual(settings.pendingJealousyIndexes, ['0', '1']);
});

test('zero jealousy chance never schedules, including Math.random() = 0', () => {
    const settings = currentContext.extensionSettings['ST-AutoPulse-Lite'];
    settings.jealousyEnabled = true;
    settings.jealousyChance = 0;
    settings.jealousyCharacters = ['avatar:alice.png'];
    const originalRandom = Math.random;
    Math.random = () => 0;
    try {
        assert.equal(lite.tryTriggerJealousy(lite.getCharacterRef(currentContext, 0)), false);
        assert.equal(lite.__getState().jealousyTimeout, null);
    } finally {
        Math.random = originalRandom;
    }
});

test('delayed jealousy revalidates settings before generation', async () => {
    const settings = currentContext.extensionSettings['ST-AutoPulse-Lite'];
    settings.jealousyEnabled = true;
    settings.jealousyChance = 100;
    settings.jealousyDelayMin = 1;
    settings.jealousyDelayMax = 1;
    settings.jealousyCharacters = ['avatar:alice.png'];

    let callback;
    let generated = 0;
    currentContext.generateQuietPrompt = async () => {
        generated++;
        return 'jealous';
    };
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = fn => {
        callback = fn;
        return 123;
    };
    try {
        assert.equal(lite.tryTriggerJealousy(lite.getCharacterRef(currentContext, 0)), true);
        settings.jealousyEnabled = false;
        await callback();
        assert.equal(generated, 0);
    } finally {
        global.setTimeout = originalSetTimeout;
    }
});

test('jealousy macros expand using the original character, not current name2', () => {
    currentContext.name2 = 'Bob';
    const alice = currentContext.characters[0];
    const expanded = lite.expandOriginalCharacterMacros(
        '{{char}} sees {{user}}; {{description}}; <CHAR>/<USER>',
        alice,
        currentContext,
    );
    assert.equal(expanded, 'Alice sees User; Alice description; Alice/User');
});

test('generation result is discarded after an immutable chat target switch', async () => {
    let resolveGeneration;
    currentContext.generateQuietPrompt = () => new Promise(resolve => {
        resolveGeneration = resolve;
    });
    const aliceChat = currentContext.chat;
    const operation = lite.handleTrigger('', 'race');

    currentContext = createContext({
        characterId: 1,
        chatId: 'Bob.jsonl',
        chat: [{ is_user: true, mes: 'hello Bob' }],
    });
    resolveGeneration('stale Alice output');

    assert.equal(await operation, false);
    assert.equal(aliceChat.length, 1);
    assert.equal(currentContext.chat.length, 1);
});

test('successful save is read back before standard ST message events fire', async () => {
    const emitted = [];
    currentContext = createContext({ emitted });
    global.fetch = async () => ({
        ok: true,
        json: async () => [{ chat_metadata: {} }, ...currentContext.chat],
    });

    assert.equal(await lite.handleTrigger('', 'verified'), true);
    assert.equal(currentContext.chat.length, 2);
    assert.deepEqual(emitted.map(item => item[0]), [
        'message_received',
        'character_message_rendered',
    ]);
});

test('swallowed save is detected by read-back and rolled back safely', async () => {
    let removed = false;
    const insertedNode = {
        dataset: {},
        remove: () => { removed = true; },
    };
    global.document = {
        querySelector: () => insertedNode,
    };
    global.fetch = async () => ({
        ok: true,
        json: async () => [{ chat_metadata: {} }, { is_user: true, mes: 'hello' }],
    });

    assert.equal(await lite.handleTrigger('', 'swallowed'), false);
    assert.equal(currentContext.chat.length, 1);
    assert.equal(removed, true);
});

test('thrown save failure rolls back the exact inserted message', async () => {
    currentContext.saveChat = async () => {
        throw new Error('disk full');
    };
    assert.equal(await lite.handleTrigger('', 'save-error'), false);
    assert.equal(currentContext.chat.length, 1);
});

test('target validation detects same-character cross-window changes', () => {
    const target = lite.capturePrivateTarget(currentContext);
    currentContext = createContext({
        characterId: 0,
        chatId: 'Alice-second-window.jsonl',
        chat: [{ is_user: true, mes: 'another window' }],
    });
    assert.equal(lite.targetStillActive(target, currentContext), false);
});

test('pressure and pending return state are cleared on chat change', () => {
    lite.__setState({
        pressureLevel: 4,
        pendingReturnReaction: true,
        returnReactionLevel: 4,
        pressureChatKey: 'old',
    });
    currentContext = createContext({
        characterId: 1,
        chatId: 'Bob.jsonl',
        chat: [{ is_user: true, mes: 'Bob window' }],
    });
    lite.clearPressureForChatChange(currentContext);
    const state = lite.__getState();
    assert.equal(state.pressureLevel, 0);
    assert.equal(state.pendingReturnReaction, false);
    assert.equal(state.returnReactionLevel, 0);
    assert.equal(state.pressureChatKey, 'avatar:bob.png::Bob.jsonl');
});

test('Lite jealousy popup keeps malicious name, avatar URL, and message as literal DOM values', () => {
    const payload = '\"><img src=x onerror=globalThis.__liteXss=1>';
    const avatarPayload = 'x\" onerror=\"globalThis.__liteXss=2';
    lite.showJealousyPopup(payload, avatarPayload, payload);

    const container = global.document.getElementById('autopulse_jealousy_container');
    const popup = container.children[0];
    const avatar = popup.querySelector('.autopulse-jealousy-avatar');
    const closeButton = popup.querySelector('.autopulse-jealousy-close');
    assert.equal(popup.innerHTML, '');
    assert.equal(avatar.getAttribute('src'), avatarPayload);
    assert.equal(avatar.getAttribute('alt'), payload);
    assert.equal(avatar.getAttribute('onerror'), null);
    assert.equal(popup.querySelector('.autopulse-jealousy-name').textContent, `${payload} 💢`);
    assert.equal(popup.querySelector('.autopulse-jealousy-body').textContent, payload);
    assert.equal(popup.querySelectorAll('img').length, 1);
    assert.equal(closeButton.tagName, 'BUTTON');
    assert.equal(closeButton.textContent, '×');
    assert.equal(closeButton.getAttribute('type'), 'button');
    assert.equal(closeButton.getAttribute('aria-label'), `关闭 ${payload} 的嫉妒消息`);
});

test('Lite jealousy popup preserves the complete message body beyond 200 characters', () => {
    const longMessage = `${'这是一段完整的嫉妒正文。'.repeat(24)}\n结尾标记`;
    assert.ok(longMessage.length > 200);

    lite.showJealousyPopup('Alice', '/alice.png', longMessage);

    const container = global.document.getElementById('autopulse_jealousy_container');
    const body = container.children[0].querySelector('.autopulse-jealousy-body');
    assert.equal(body.textContent, longMessage);
    assert.equal(body.textContent.endsWith('结尾标记'), true);
});

test('Lite jealousy popups persist without timers or a three-message cap until explicitly closed', () => {
    const timers = [];
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (callback, delay) => {
        timers.push({ callback, delay });
        return timers.length;
    };
    try {
        for (let index = 1; index <= 4; index++) {
            lite.showJealousyPopup(`角色${index}`, `/avatar-${index}.png`, `消息${index}`);
        }

        const container = global.document.getElementById('autopulse_jealousy_container');
        assert.equal(container.children.length, 4);
        assert.equal(timers.length, 0, 'creating a popup must not schedule auto-dismiss');

        const popupToClose = container.children[1];
        const retainedPopup = container.children[0];
        popupToClose.querySelector('.autopulse-jealousy-close').click();

        assert.equal(container.children.length, 4, 'popup remains during the exit animation');
        assert.equal(popupToClose.classList.contains('autopulse-jealousy-exit'), true);
        assert.deepEqual(timers.map(timer => timer.delay), [300]);

        timers[0].callback();
        assert.equal(container.children.length, 3);
        assert.equal(popupToClose.parentNode, null);
        assert.equal(retainedPopup.parentNode, container);
    } finally {
        global.setTimeout = originalSetTimeout;
    }
});

test('Lite character picker keeps malicious attributes and avatar URL on their intended nodes', () => {
    const payload = '\"><img src=x onerror=globalThis.__liteXss=3>';
    const avatarPayload = 'x\" onerror=\"globalThis.__liteXss=4';
    const characterKey = `avatar:${payload}`;
    const chip = lite.createJealousyCharacterChip(
        { name: payload },
        characterKey,
        0,
        true,
        avatarPayload,
    );
    const avatar = chip.querySelector('.autopulse-char-chip-avatar');

    assert.equal(chip.getAttribute('data-key'), characterKey);
    assert.equal(chip.getAttribute('title'), payload);
    assert.equal(chip.getAttribute('onerror'), null);
    assert.equal(avatar.getAttribute('src'), avatarPayload);
    assert.equal(avatar.getAttribute('alt'), payload);
    assert.equal(avatar.getAttribute('onerror'), null);
    assert.equal(chip.querySelector('.autopulse-char-chip-name').textContent, payload);
    assert.equal(chip.querySelectorAll('img').length, 1);
    assert.equal(chip.children.length, 2);
});

test('Lite renderers contain no dynamic HTML attribute interpolation', () => {
    assert.doesNotMatch(SOURCE, /popup\.innerHTML\s*=/);
    assert.doesNotMatch(SOURCE, /src="\$\{avatarUrl/);
    assert.doesNotMatch(SOURCE, /title="\$\{/);
    assert.doesNotMatch(SOURCE, /data-key="\$\{/);
});

test('Lite uses only the original card for jealousy and stops on a mid-request reorder', async () => {
    let prompt;
    currentContext.generateQuietPrompt = () => assert.fail('must not use active chat');
    currentContext.chat = [{ mes: 'private-other' }];
    currentContext.generateRaw = async options => {
        prompt = options.prompt;
        currentContext.characters.reverse();
        return 'synthetic';
    };
    assert.equal(await lite.generateJealousyMessage('0'), false);
    assert.match(JSON.stringify(prompt), /Alice/i);
    assert.doesNotMatch(JSON.stringify(prompt), /private-other/);
});
