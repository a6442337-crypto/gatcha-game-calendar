// 캐릭터 얼굴 아이콘 받기: 픽업에 나온 캐릭터 중 아직 아이콘이 없는 캐릭터만 받아 data/faces/ 에 저장
//  - 출처: scripts/lib/faces.mjs 의 게임별 데이터 위키, config/faces.json 의 직접 지정 주소
//  - 실패해도 수집·배포는 계속됨 (아이콘 없이 글자만 표시)
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { buildDict, bannerProfile, charKey } from './lib/events.mjs';
import { SOURCES, matchFaces, faceFile } from './lib/faces.mjs';

const root = new URL('..', import.meta.url);
const path = (p) => new URL(p, root);
const readJson = async (p, fb) => { try { return JSON.parse(await readFile(path(p), 'utf8')); } catch { return fb; } };
const exists = (p) => access(path(p)).then(() => true, () => false);
const UA = { 'user-agent': 'gatcha-game-calendar (+https://github.com/a6442337-crypto/gatcha-game-calendar)' };
const MAX_BYTES = 400 * 1024;
const MAX_DOWNLOADS = Number(process.env.FACES_MAX || 150);

async function get(url, as = 'json') {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (as === 'json') return res.json();
  const type = res.headers.get('content-type') || '';
  if (!/^image\//.test(type)) throw new Error(`이미지가 아님 (${type})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error(`너무 큼 (${buf.length}B)`);
  return buf;
}

const { events = [] } = await readJson('data/events.json', {});
const aliases = await readJson('config/aliases.json', {});
const manual = await readJson('config/faces.json', {});
const index = await readJson('data/faces/index.json', {});
const dict = buildDict(events, aliases);

// 게임별로 아이콘이 필요한 캐릭터 키
const need = {};
for (const e of events) {
  if (e.type !== 'banner') continue;
  const p = bannerProfile(e, dict);
  if (!p.known) continue;
  for (const k of p.chars) if (!index[e.game]?.[k]) (need[e.game] ||= new Set()).add(k);
}

const log = { saved: 0, missing: {}, errors: [] };
let budget = MAX_DOWNLOADS;
for (const [game, keys] of Object.entries(need)) {
  const d = dict[game];
  const catalog = [];
  // 직접 지정한 주소가 먼저
  for (const [name, url] of Object.entries(manual[game] || {})) {
    if (typeof url === 'string' && /^https:\/\//.test(url)) catalog.push({ id: `m_${Buffer.from(charKey(name)).toString('hex').slice(0, 24)}`, name, url });
  }
  const src = SOURCES[game];
  if (src) {
    try {
      catalog.push(...src.parse(await Promise.all(src.files.map((f) => get(f)))));
    } catch (err) {
      log.errors.push(`${game} 목록: ${err.message}`);
    }
  }
  const found = matchFaces([...keys], catalog, d);
  for (const key of keys) {
    const hit = found[key];
    if (!hit) { (log.missing[game] ||= []).push(key); continue; }
    if (budget <= 0) break;
    const file = faceFile(game, hit);
    try {
      if (!(await exists(`data/faces/${file}`))) {
        budget--;
        const buf = await get(hit.url, 'image');
        await mkdir(path(`data/faces/${game}/`), { recursive: true });
        await writeFile(path(`data/faces/${file}`), buf);
        log.saved++;
      }
      (index[game] ||= {})[key] = { file, name: hit.name, source: src && !hit.id.startsWith('m_') ? src.label : '직접 지정' };
    } catch (err) {
      log.errors.push(`${game}/${hit.name}: ${err.message}`);
    }
  }
}

const sorted = Object.fromEntries(Object.keys(index).sort().map((g) => [g, Object.fromEntries(Object.keys(index[g]).sort().map((k) => [k, index[g][k]]))]));
await mkdir(path('data/faces/'), { recursive: true });
await writeFile(path('data/faces/index.json'), JSON.stringify(sorted, null, 1) + '\n');
console.log(`얼굴 아이콘: 새로 받음 ${log.saved}개, 오류 ${log.errors.length}건`);
for (const [g, ks] of Object.entries(log.missing)) console.log(`  아이콘 못 찾음 [${g}] ${ks.join(', ')}`);
for (const e of log.errors.slice(0, 20)) console.log(`  오류: ${e}`);
