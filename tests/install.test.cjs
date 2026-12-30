const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autopulse test '));
    t.after(() => fs.rmSync(root, { force: true, recursive: true }));
    const file = name => path.join(root, name);
    const write = (name, data) => {
        fs.mkdirSync(path.dirname(file(name)), { recursive: true });
        fs.writeFileSync(file(name), data);
    };
    write('package.json', '{"name":"sillytavern"}');
    write('server.js', '');
    write('src/plugin-loader.js', '');
    write('plugins/package.json', '{"type":"commonjs"}');
    write('public/scripts/extensions/other/index.js', 'other');
    const yaml = 'enableServerPlugins: false # flag\r\nallowKeysExposure: false\r\n';
    write('config.yaml', yaml);
    const run = (input = 'YES\n') => {
        const windows = process.platform === 'win32';
        return spawnSync(windows ? process.execPath : 'sh',
            [path.join(__dirname, '..', windows ? 'scripts/install.cjs' : 'install.sh'), root], { input, encoding: 'utf8' });
    };
    return { root, file, write, run, yaml, read: name => fs.readFileSync(file(name), 'utf8') };
}

test('install requires confirmation, backs up once, and preserves data and local changes', t => {
    const { root, file, write, read, run, yaml } = fixture(t);
    const front = 'public/scripts/extensions/third-party/ST-AutoPulse/';
    assert.notEqual(run('no\n').status, 0);
    assert.equal(read('config.yaml'), yaml);
    assert.equal(fs.existsSync(file(front)), false);
    for (const name of ['data.json', 'queue.json', 'jealousy-configs/0.json']) write('plugins/autopulse/' + name, 'preserve');
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(run('').status, 0);
    assert.equal(read('config.yaml'), yaml.replace('false', 'true'));
    const backups = fs.readdirSync(root).filter(n => n.endsWith('.bak'));
    assert.equal(backups.length, 1);
    assert.equal(read(backups[0]), yaml);
    assert.equal(read(front + 'index.js'), fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8'));
    assert.equal(read('plugins/autopulse/index.js'), fs.readFileSync(path.join(__dirname, '../server-plugin/index.js'), 'utf8'));
    for (const name of ['data.json', 'queue.json', 'jealousy-configs/0.json']) assert.equal(read('plugins/autopulse/' + name), 'preserve');
    assert.equal(read('public/scripts/extensions/other/index.js'), 'other');
    write('plugins/autopulse/index.js', 'local edits');
    assert.notEqual(run().status, 0);
    assert.equal(read('plugins/autopulse/index.js'), 'local edits');
});

test('installer rejects unknown roots, ambiguous settings, duplicate installations and links', t => {
    const { file, write, read, run, yaml } = fixture(t);
    write('package.json', '{}');
    assert.notEqual(run().status, 0);
    write('package.json', '{"name":"sillytavern"}');
    write('config.yaml', yaml + yaml);
    assert.notEqual(run().status, 0);
    write('config.yaml', yaml);
    if (process.platform !== 'win32') {
        fs.symlinkSync(file('src'), file('plugins/autopulse'));
        assert.notEqual(run().status, 0);
        assert.equal(fs.existsSync(file('src/index.js')), false);
        fs.unlinkSync(file('plugins/autopulse'));
    }
    write('data/a/extensions/ST-AutoPulse/manifest.json', '{}');
    write('data/b/extensions/ST-AutoPulse/manifest.json', '{}');
    assert.notEqual(run().status, 0);
    assert.equal(read('config.yaml'), yaml);
});
