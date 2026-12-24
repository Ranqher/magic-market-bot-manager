const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'extracted');
const SKIP = ['EBWebView', 'extracted', 'node_modules'];

function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, files);
    else if (e.name.toLowerCase().endsWith('.gz')) files.push(p);
  }
  return files;
}

function detect(buf) {
  const s = buf.slice(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (s.startsWith('<')) return '.xml';
  if (s.startsWith('{') || s.startsWith('[')) return '.json';
  return '.txt';
}

let ok = 0, fail = 0;
for (const f of walk(ROOT)) {
  const rel = path.relative(ROOT, f);
  const base = rel.replace(/\.gz$/i, '');
  try {
    const data = zlib.gunzipSync(fs.readFileSync(f));
    const target = path.join(OUT, base + detect(data));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    ok++;
    console.log(`OK   ${rel} -> ${path.relative(ROOT, target)} (${data.length} bytes)`);
  } catch (err) {
    fail++;
    console.log(`FAIL ${rel}: ${err.message}`);
  }
}
console.log(`Done. ok=${ok} fail=${fail}`);
