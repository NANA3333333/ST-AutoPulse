// Run locally with the server stopped. No downloads or package installation.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const source = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(file, 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const originalServer = 'bfac9f01b561f38b84bc2fccc89306cbddaf0ec0badfd11e081b5ce134fb5d9f';

function replace(file, text) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
}

async function install() {
    if (process.argv.length !== 3) throw new Error('请指定 SillyTavern 根目录');
    const root = fs.realpathSync(process.argv[2]);
    function target(...parts) {
        let file = root;
        for (const part of parts) {
            file = path.join(file, part);
            if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
                throw new Error('拒绝写入符号链接 ' + file);
            }
        }
        return file;
    }
    if (JSON.parse(read(target('package.json'))).name !== 'sillytavern'
        || !fs.statSync(target('server.js')).isFile()
        || !fs.statSync(target('src', 'plugin-loader.js')).isFile()
        || JSON.parse(read(target('plugins', 'package.json'))).type !== 'commonjs'
        || !fs.statSync(target('public', 'scripts', 'extensions')).isDirectory()) {
        throw new Error('请选择完整的 SillyTavern 根目录');
    }
    const config = target('config.yaml');
    const yaml = read(config);
    const flag = /^enableServerPlugins:[ \t]*(true|false)[ \t]*(?:#.*)?$/m;
    const match = flag.exec(yaml);
    if (!match || (yaml.match(/^[ \t]*["']?enableServerPlugins["']?[ \t]*:/gm) || []).length !== 1) {
        throw new Error('无法安全修改 config.yaml，请检查 enableServerPlugins');
    }

    const name = 'ST-AutoPulse';
    const shared = ['public', 'scripts', 'extensions', 'third-party', name];
    const accounts = target('data');
    const installed = fs.existsSync(accounts)
        ? fs.readdirSync(accounts, { withFileTypes: true }).filter(d => d.isDirectory())
            .map(d => ['data', d.name, 'extensions', name]).filter(parts => fs.existsSync(target(...parts)))
        : [];
    if (fs.existsSync(target(...shared))) installed.push(shared);
    if (installed.length > 1) throw new Error('存在多个 AutoPulse 前端，请先核对安装目录');
    const front = installed[0] || shared;
    const back = ['plugins', 'autopulse'];
    const state = target(...back, '.autopulse-install.json');
    const prior = fs.existsSync(state) ? JSON.parse(read(state)) : {};
    const hashes = {};
    const changes = [];
    function plan(parts, file, content) {
        const dest = target(...parts, file);
        const id = path.relative(root, dest);
        hashes[id] = digest(content);
        if (fs.existsSync(dest)) {
            const current = read(dest);
            if (current === content) return;
            const original = parts === back && digest(current.replaceAll('\r\n', '\n')) === originalServer;
            if (!original && prior[id] !== digest(current)) throw new Error('保留现有文件，请先核对 ' + id);
        }
        changes.push([dest, content]);
    }
    if (target(...front) !== source) {
        if (installed.length && !Object.keys(prior).length) {
            throw new Error('已存在前端，请从该扩展目录运行同版本安装脚本');
        }
        for (const file of ['index.js', 'poll-worker.js', 'settings.html', 'style.css', 'manifest.json']) {
            let content = read(path.join(source, file));
            // A file-only installation cannot be updated by the Git updater.
            if (file === 'manifest.json') content = JSON.stringify({ ...JSON.parse(content), auto_update: false }, null, 4) + '\n';
            plan(front, file, content);
        }
    }
    if (['package.json', 'index.mjs', 'index.cjs', '.git'].some(file => fs.existsSync(target(...back, file)))) {
        throw new Error('后端目录存在其他入口，请手动核对');
    }
    plan(back, 'index.js', read(path.join(source, 'server-plugin', 'index.js')));
    console.log('前端', target(...front), '\n后端', target(...back));
    if (match[1] === 'false') {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
            const answer = await input.question('启用 Server Plugins 会运行 plugins 下所有插件，仅供可信单用户环境。输入 YES 继续：');
            if (answer.trim() !== 'YES') throw new Error('已取消，未修改文件');
        } finally {
            input.close();
        }
    }
    if (read(config) !== yaml) throw new Error('配置已变化，请重试');
    if (match[1] === 'false') {
        const backup = config + '.autopulse-' + randomUUID() + '.bak';
        fs.writeFileSync(backup, yaml, { flag: 'wx', mode: 0o600 });
        console.log('配置备份', backup);
    }
    fs.mkdirSync(target(...front), { recursive: true });
    fs.mkdirSync(target(...back), { recursive: true });
    for (const [file, content] of changes) replace(file, content);
    replace(state, JSON.stringify(hashes, null, 2));
    if (match[1] === 'false') replace(config, yaml.replace(flag, line => line.replace('false', 'true')));
    console.log('已完成，请重启 SillyTavern 并刷新页面');
}

install().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
