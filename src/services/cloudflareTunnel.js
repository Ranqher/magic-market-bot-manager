const fs = require('fs');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const WINDOWS_CLOUDFLARED_PATHS = [
  'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
  'C:\\Program Files\\cloudflared\\cloudflared.exe',
];

function extractQuickTunnelUrl(chunk) {
  if (!chunk) return null;
  const text = String(chunk);
  const matches = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi);
  if (!matches) return null;
  for (const raw of matches) {
    const clean = raw.toLowerCase();
    if (clean !== 'https://api.trycloudflare.com') {
      return raw;
    }
  }
  return null;
}

function resolveCloudflaredBin(customBin) {
  if (customBin) return customBin;
  if (process.env.CLOUDFLARED_BIN) return process.env.CLOUDFLARED_BIN;
  for (const candidate of WINDOWS_CLOUDFLARED_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'cloudflared';
}

class CloudflareTunnelService extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.customBin = opts.binary || null;
    this.proc = null;
    this.running = false;
    this.localPort = null;
    this.restartTimer = null;
    this.status = {
      enabled: false,
      running: false,
      url: null,
      binary: null,
      lastError: null,
      startedAt: null,
    };
  }

  start(localPort) {
    if (!localPort) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.localPort = localPort;
    this.running = true;
    this.status.enabled = true;
    this.status.lastError = null;
    if (!this.proc) {
      this._spawn();
    }
  }

  _spawn() {
    if (!this.running || !this.localPort) return;
    const bin = resolveCloudflaredBin(this.customBin);
    this.status.binary = bin;

    const args = [
      'tunnel',
      '--no-autoupdate',
      '--metrics',
      'localhost:0',
      '--url',
      `http://127.0.0.1:${this.localPort}`,
    ];

    let proc;
    try {
      proc = spawn(bin, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.status.running = false;
      this.status.lastError = err.message;
      this.emit('status', { ...this.status });
      return;
    }

    this.proc = proc;
    this.status.running = true;
    this.emit('status', { ...this.status });

    const onOutput = (buf) => {
      const url = extractQuickTunnelUrl(buf);
      if (url && url !== this.status.url) {
        this.status.url = url;
        this.status.running = true;
        this.status.lastError = null;
        this.status.startedAt = new Date().toISOString();
        this.emit('url', url);
        this.emit('status', { ...this.status });
      }
    };

    if (proc.stdout) proc.stdout.on('data', onOutput);
    if (proc.stderr) proc.stderr.on('data', onOutput);

    proc.on('error', (err) => {
      this.status.running = false;
      this.status.lastError = err.message;
      this.emit('status', { ...this.status });
    });

    proc.on('close', (code) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      this.status.running = false;
      this.status.url = null;
      if (this.running) {
        if (code !== 0) {
          this.status.lastError = `cloudflared salió con código ${code}`;
        }
        this.emit('status', { ...this.status });
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this._spawn();
        }, 5000);
      } else {
        this.emit('status', { ...this.status });
      }
    });
  }

  stop() {
    this.running = false;
    this.status.enabled = false;
    this.status.running = false;
    this.status.url = null;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const proc = this.proc;
    this.proc = null;
    if (!proc) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(done, 1500);
      proc.once('close', () => {
        clearTimeout(timer);
        done();
      });
      try {
        proc.kill();
      } catch {
        clearTimeout(timer);
        done();
      }
    });
  }
}

module.exports = { CloudflareTunnelService, extractQuickTunnelUrl, resolveCloudflaredBin };
