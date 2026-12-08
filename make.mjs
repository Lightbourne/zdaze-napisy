// NAPISY: Polish captions for the news videos in Zdążę! / Moje Miasto.
// Runs every hour in GitHub Actions (this repo is public, so phones can read the files without a password).
// For each new video in the feeds: download -> ffmpeg (audio only, small mp3) -> OpenAI whisper-1 -> v/<hash>.json
// index.json maps the video URL's hash to its file. The app computes the same hash (FNV-1a, see hash()).
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error('OPENAI_API_KEY is missing (repo Settings > Secrets and variables > Actions)');
const FEEDS = JSON.parse(readFileSync('feeds.json', 'utf8'));
const MAX_PER_RUN = 6; // cost guard
const MAX_AGE_DAYS = 10; // only fresh posts
const MAX_MIN = 30; // skip very long videos

export const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

// fixes for words whisper gets wrong (poprawki.txt "wrong => right"), applied to old files too
const FIXES = (existsSync('poprawki.txt') ? readFileSync('poprawki.txt', 'utf8') : '')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#') && l.includes('=>'))
  .map((l) => l.split('=>').map((x) => x.trim()))
  .filter(([a, b]) => a && b && a !== b)
  .map(([a, b]) => [new RegExp(`(?<![\\p{L}\\p{N}])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), b]);
const keepCase = (found, right) => (found === found.toUpperCase() && found.length > 1 ? right.toUpperCase() : found[0] === found[0].toUpperCase() ? right[0].toUpperCase() + right.slice(1) : right);
export const fix = (t) => FIXES.reduce((s, [re, right]) => s.replace(re, (f) => keepCase(f, right)), t);
const PROMPT =
  'Wiadomości lokalne z Żar i okolic: Żary, Żagań, Lubsko, Jasień, Łęknica, Trzebiel, Lipinki Łużyckie, Przewóz, Tuplice, Brody. ' +
  'Ulice: Okrzei, Lotników, Zielonogórska, Ułańska, Długosza, Kościuszki, Moniuszki, Wrocławska, Podchorążych, Szymanowskiego, Rynek. ' +
  'Pałac Promnitzów, Baszta Głodowa, Feniks, Spomasz, Telewizja Żary, starosta, burmistrz, Rada Miejska.';

const unesc = (s) => s.replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/&quot;/g, '"').replace(/&#8211;/g, '-');
const index = existsSync('index.json') ? JSON.parse(readFileSync('index.json', 'utf8')) : {};
mkdirSync('v', { recursive: true });
let done = 0;

for (const feed of FEEDS) {
  let xml;
  try {
    xml = await (await fetch(feed.rss, { headers: { 'User-Agent': 'Mozilla/5.0 (napisy)' } })).text();
  } catch (e) {
    console.log('feed failed', feed.rss, e.message);
    continue;
  }
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    if (done >= MAX_PER_RUN) break;
    const enc = m[1].match(/<enclosure\b[^>]*>/)?.[0] ?? '';
    const url = enc.match(/url="([^"]+)"/)?.[1];
    if (!url || !(/type="video\//.test(enc) || /\.(mp4|mov|webm|m4v)$/i.test(url))) continue;
    const src = unesc(url);
    const id = hash(src);
    if (index[id]) continue;
    const title = unesc(m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '').trim() ?? '');
    const date = Date.parse(m[1].match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '');
    if (date && Date.now() - date > MAX_AGE_DAYS * 86400000) continue;
    console.log('->', title, src);
    try {
      const res = await fetch(src, { headers: { 'User-Agent': 'Mozilla/5.0 (napisy)' } });
      if (!res.ok) throw new Error('download ' + res.status);
      await pipeline(Readable.fromWeb(res.body), createWriteStream('in.mp4'));
      const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', 'in.mp4']).toString().trim());
      if (secs > MAX_MIN * 60) {
        index[id] = { src, title, skipped: 'too long' };
        continue;
      }
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', 'in.mp4', '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', 'a.mp3']);
      const form = new FormData();
      form.append('file', new Blob([readFileSync('a.mp3')], { type: 'audio/mpeg' }), 'a.mp3');
      form.append('model', 'whisper-1');
      form.append('language', 'pl');
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
      form.append('prompt', feed.prompt ?? PROMPT);
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: form });
      if (!r.ok) throw new Error('openai ' + r.status + ' ' + (await r.text()).slice(0, 300));
      const j = await r.json();
      const seg = (j.segments ?? []).map((s) => ({ s: Math.round(s.start * 10) / 10, e: Math.round(s.end * 10) / 10, t: fix(s.text.trim()) })).filter((s) => s.t);
      writeFileSync(`v/${id}.json`, JSON.stringify({ src, title, secs: Math.round(secs), text: fix((j.text ?? '').trim()), seg }));
      index[id] = { src, title, at: new Date().toISOString(), secs: Math.round(secs), kb: Math.round(statSync('a.mp3').size / 1024) };
      done++;
    } catch (e) {
      console.log('failed', e.message);
    } finally {
      for (const f of ['in.mp4', 'a.mp3']) rmSync(f, { force: true });
    }
  }
}
// re-apply the fixes to every file (cheap, no OpenAI): new lines in poprawki.txt fix old captions too
for (const [id, e] of Object.entries(index)) {
  const f = `v/${id}.json`;
  if (!e.at || !existsSync(f)) continue;
  const before = readFileSync(f, 'utf8');
  const v = JSON.parse(before);
  v.text = fix(v.text);
  for (const s of v.seg) s.t = fix(s.t);
  const after = JSON.stringify(v);
  if (after !== before) writeFileSync(f, after);
}
writeFileSync('index.json', JSON.stringify(index, null, 1));
console.log(`done: ${done} new`);
