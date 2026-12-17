#!/usr/bin/env node
// One-click launcher: starts the game server and a Cloudflare quick tunnel,
// then shows the links, copies the online link and opens it in the browser.
// Run it with "Start Undercover.bat" (Windows) or "npm run online".
// Add --local to skip the tunnel and play on this computer / Wi-Fi only,
// and --no-browser to not open the browser.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const readline = require('readline');
const dns = require('dns');
const https = require('https');

const ROOT = __dirname;
const isWin = process.platform === 'win32';
const LOCAL_ONLY = process.argv.includes('--local');
const NO_BROWSER = process.argv.includes('--no-browser');
const TUNNEL_RETRIES = 3;

const paint = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`;
const bold = paint(1), dim = paint(2), gold = paint(33), green = paint(32), red = paint(31), cyan = paint(36);
const say = (s = '') => console.log(s);
const children = new Set();
let shuttingDown = false;

// ---------- helpers ----------
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port);
  });
}

async function pickPort() {
  const start = parseInt(process.env.PORT, 10) || 3000;
  for (let p = start; p < start + 20; p++) if (await portFree(p)) return p;
  throw new Error(`No free port between ${start} and ${start + 19}.`);
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

function ask(question) {
  if (!process.stdin.isTTY) return Promise.resolve('');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim().toLowerCase()); }));
}

function copyToClipboard(text) {
  const cmd = isWin ? ['clip', []] : process.platform === 'darwin' ? ['pbcopy', []] : ['xclip', ['-selection', 'clipboard']];
  try { return spawnSync(cmd[0], cmd[1], { input: text }).status === 0; } catch (_) { return false; }
}

function openBrowser(url) {
  if (NO_BROWSER) return;
  try {
    if (isWin) spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (_) { /* no browser: the link is printed anyway */ }
}

const PID_FILE = path.join(ROOT, '.launcher.pids');
function savePids() {
  try { fs.writeFileSync(PID_FILE, [...children].map((c) => c.pid).join('\n')); } catch (_) { /* read-only folder */ }
}
function track(child) {
  children.add(child);
  savePids();
  child.on('exit', () => { children.delete(child); savePids(); });
  return child;
}
// Stops a tunnel a previous launcher left running after it was force-closed.
// Only cloudflared is stopped (checked by name), never other programs.
function cleanLeftovers() {
  let pids = [];
  try { pids = fs.readFileSync(PID_FILE, 'utf8').split(/\s+/).map(Number).filter(Boolean); } catch (_) { return; }
  for (const pid of pids) {
    const name = isWin
      ? (spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).stdout || '')
      : (spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).stdout || '');
    if (/cloudflared/i.test(name)) { try { process.kill(pid); } catch (_) { /* already gone */ } }
  }
  try { fs.unlinkSync(PID_FILE); } catch (_) { /* fine */ }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  say();
  say(dim('Stopping the game...'));
  for (const c of children) { try { c.kill(); } catch (_) { /* already gone */ } }
  try { fs.unlinkSync(PID_FILE); } catch (_) { /* fine */ }
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0)); // the console window was closed

// ---------- game server ----------
function startServer(port) {
  return new Promise((resolve, reject) => {
    const srv = track(spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
    }));
    let ready = false;
    srv.stdout.on('data', (d) => {
      if (!ready && /running on/i.test(String(d))) { ready = true; resolve(srv); }
    });
    srv.on('exit', (code) => {
      if (!ready) return reject(new Error(`The game server stopped while starting (code ${code}).`));
      if (!shuttingDown) { say(red('\nThe game server stopped unexpectedly.')); shutdown(1); }
    });
  });
}

// ---------- cloudflared ----------
function findCloudflared() {
  const which = spawnSync(isWin ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.split(/\r?\n/)[0].trim();
  const candidates = isWin
    ? ['C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe',
       path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'), path.join(ROOT, 'cloudflared.exe')]
    : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared', path.join(ROOT, 'cloudflared')];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

async function ensureCloudflared() {
  let bin = findCloudflared();
  if (bin) return bin;
  say(gold('cloudflared is not installed. It makes the online link for your friends.'));
  if (!isWin) {
    say(`Install it (macOS: ${bold('brew install cloudflared')}), then start the launcher again.`);
    return null;
  }
  const a = await ask('Install it now with winget? [Y/n] ');
  if (a && a !== 'y' && a !== 'yes') return null;
  say(dim('Installing cloudflared... (winget may ask you to confirm)'));
  const r = spawnSync('winget', ['install', '--id', 'Cloudflare.cloudflared', '-e'], { stdio: 'inherit' });
  if (r.error || r.status !== 0) { say(red('The install did not finish.')); return null; }
  bin = findCloudflared();
  if (!bin) say(red('cloudflared was installed but not found yet. Close this window and start the launcher again.'));
  return bin;
}

// Starts a quick tunnel and resolves with its https://….trycloudflare.com link (or null).
function startTunnel(bin, port) {
  return new Promise((resolve) => {
    const tun = track(spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] }));
    const lines = [];
    let settled = false, link = null, registered = false;
    const finish = (url) => { if (!settled) { settled = true; resolve({ tun, url, lines }); } };
    const onData = (d) => {
      const text = String(d);
      lines.push(...text.split(/\r?\n/).filter(Boolean));
      if (lines.length > 30) lines.splice(0, lines.length - 30);
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !/api\.trycloudflare\.com/.test(m[0])) link = m[0];
      if (/Registered tunnel connection/i.test(text)) registered = true;
      if (link && registered) finish(link);
    };
    // older cloudflared versions may word the connection line differently
    setTimeout(() => link && finish(link), 20000);
    tun.stdout.on('data', onData);
    tun.stderr.on('data', onData);
    tun.on('exit', () => finish(null));
    setTimeout(() => finish(null), 45000);
  });
}

// A new quick-tunnel link takes a few seconds to appear in DNS. Any DNS server
// asked too early (your router, 1.1.1.1, 8.8.8.8...) remembers "no such site" for
// minutes, which breaks the link for you AND for friends using the same DNS.
// So we only ask Cloudflare's own name servers, which never cache, and hand the
// link out once it really serves the game.
async function cloudflareNameServers() {
  const names = await dns.promises.resolveNs('trycloudflare.com').catch(() => ['kevin.ns.cloudflare.com', 'marjory.ns.cloudflare.com']);
  const ips = [];
  for (const n of names) {
    const found = await dns.promises.lookup(n, { all: true, family: 4 }).catch(() => []);
    ips.push(...found.map((f) => f.address));
  }
  return ips;
}

function getVia(ip, host) {
  return new Promise((resolve) => {
    const req = https.get({ host: ip, servername: host, headers: { host }, path: '/', timeout: 6000 }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
  });
}

async function waitUntilReachable(url, seconds = 240) {
  const host = new URL(url).hostname;
  const nsIps = await cloudflareNameServers();
  if (!nsIps.length) { await new Promise((r) => setTimeout(r, 15000)); return false; }
  const resolver = new dns.promises.Resolver({ timeout: 4000, tries: 1 });
  resolver.setServers(nsIps);
  const start = Date.now(), until = start + seconds * 1000;
  let shown = 0;
  while (Date.now() < until && !shuttingDown) {
    const waited = Math.round((Date.now() - start) / 1000);
    if (waited - shown >= 15) { shown = waited; say(dim(`  still waiting (${waited}s)...`)); }
    try {
      const [ip] = await resolver.resolve4(host);
      if (ip && (await getVia(ip, host)) === 200) return true;
    } catch (_) { /* not published yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

// Forget any "no such site" answer this computer may have cached.
function flushDns() {
  if (isWin) spawnSync('ipconfig', ['/flushdns'], { stdio: 'ignore' });
}

// ---------- screen ----------
function banner({ port, url, copied }) {
  const line = '='.repeat(56);
  say();
  say(gold(line));
  say(bold(gold('  UNDERCOVER IS RUNNING')));
  say(gold(line));
  if (url) {
    say(`  ${bold('Share this link with your friends:')}`);
    say(`    ${cyan(bold(url))}${copied ? green('  (copied)') : ''}`);
    say();
  }
  say(`  ${url ? 'On this computer:' : bold('On this computer:')}  http://localhost:${port}`);
  for (const ip of lanAddresses()) say(`  Same Wi-Fi:         http://${ip}:${port}`);
  say(gold('-'.repeat(56)));
  say('  Keep this window open while you play.');
  say(`  Close it or press ${bold('Ctrl+C')} to stop the game.`);
  say(gold(line));
  say();
}

// ---------- main ----------
(async () => {
  if (!fs.existsSync(path.join(ROOT, 'node_modules', 'socket.io'))) {
    say(dim('Installing game files (first run only)...'));
    const r = spawnSync(isWin ? 'npm.cmd' : 'npm', ['install', '--omit=dev'], { cwd: ROOT, stdio: 'inherit', shell: isWin });
    if (r.status !== 0) throw new Error('npm install failed.');
  }

  cleanLeftovers();
  const port = await pickPort();
  say(dim(`Starting the game on port ${port}...`));
  await startServer(port);

  const bin = LOCAL_ONLY ? null : await ensureCloudflared();
  if (!bin) {
    if (!LOCAL_ONLY) say(gold('Playing without an online link: only this computer and the same Wi-Fi can join.'));
    banner({ port });
    openBrowser(`http://localhost:${port}`);
    return;
  }

  let opened = false;
  for (let attempt = 1; attempt <= TUNNEL_RETRIES && !shuttingDown; attempt++) {
    say(dim(attempt === 1 ? 'Opening the online link...' : `Trying again (${attempt} of ${TUNNEL_RETRIES})...`));
    const { tun, url, lines } = await startTunnel(bin, port);
    if (!url) {
      try { tun.kill(); } catch (_) { /* gone */ }
      const limited = lines.some((l) => /429|rate.?limit|too many/i.test(l));
      say(red(limited
        ? 'Cloudflare is not giving out new links right now (too many in a short time).'
        : 'Could not get an online link from Cloudflare.'));
      if (!limited) say(dim(lines.filter((l) => !/Thank you for trying/.test(l)).slice(-4).join('\n')));
      if (attempt < TUNNEL_RETRIES) {
        const wait = limited ? 60 * attempt : 10;
        say(dim(`Trying again in ${wait} seconds. The game already works on this computer and the same Wi-Fi.`));
        await new Promise((r) => setTimeout(r, wait * 1000));
      }
      continue;
    }
    if (attempt === 1 && !opened) {
      say(`  Already playable here:  http://localhost:${port}`);
      for (const ip of lanAddresses()) say(`  Same Wi-Fi:             http://${ip}:${port}`);
    }
    say(dim('Waiting for Cloudflare to switch the online link on (usually under 3 minutes)...'));
    const ok = await waitUntilReachable(url);
    if (shuttingDown) return;
    flushDns();
    if (!ok) say(gold('Cloudflare has not switched the link on yet. Try it in a minute; if it still fails, restart the launcher.'));
    const copied = copyToClipboard(url);
    banner({ port, url, copied });
    if (!opened) { opened = true; openBrowser(ok ? url : `http://localhost:${port}`); }

    // wait here until the tunnel drops; then try again with a new link
    await new Promise((resolve) => tun.on('exit', resolve));
    if (shuttingDown) return;
    say(red('\nThe online link stopped working. The old link will no longer open.'));
    attempt = 0; // reset: keep trying as long as the game runs
    await new Promise((r) => setTimeout(r, 2000));
  }

  if (!shuttingDown) {
    say(gold('No online link right now. The game still works on this computer and the same Wi-Fi.'));
    banner({ port });
  }
})().catch((e) => {
  say(red(`\n${e.message}`));
  shutdown(1);
});
