// 정적 사이트 빌드: site/ + 데이터(수동 수정 반영) + .ics 피드 → _site/
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { applyOverrides, certainty, consolidate, sameName, buildDict, bannerProfile, eventTokens } from './lib/events.mjs';
import { buildIcs } from './lib/ics.mjs';
import { applyRewards, cycleEvents, monthlyTotals } from './lib/rewards.mjs';

const root = new URL('..', import.meta.url);
const path = (p) => new URL(p, root);
const readJson = async (p, fb) => { try { return JSON.parse(await readFile(path(p), 'utf8')); } catch { return fb; } };

const { games } = await readJson('config/games.json', { games: [] });
const data = await readJson('data/events.json', { events: [] });
const overrides = await readJson('data/overrides.json', {});
const aliases = await readJson('config/aliases.json', {});
const lastRun = await readJson('data/logs/last-run.json', null);
const faceIndex = await readJson('data/faces/index.json', {}); // 캐릭터 얼굴 아이콘 (scripts/faces.mjs)
const rewardConf = await readJson('config/rewards.json', {}); // 뽑기 재화 주는 일정 규칙표
const { trustedDomains = [] } = await readJson('config/games.json', {});
const withOverrides = applyOverrides(data.events || [], overrides);
const dict = buildDict(withOverrides, aliases); // 캐릭터 사전 (별칭 + AI가 뽑은 캐릭터 이름)
const scored = consolidate(withOverrides, dict).map((e) => {
  const g = games.find((x) => x.id === e.game) || {};
  return { ...e, ...certainty(e, { officialDomains: g.officialDomains, trustedDomains }) };
});
// 여러 캐릭터를 묶은 픽업(버전 요약 등)이 캐릭터별 픽업으로도 수집돼 있으면 묶음 쪽은 숨김
//  - 2명 묶음: 두 이름 모두 다른 픽업에 있을 때 / 3명 이상: 절반 넘게 다른 픽업에 있을 때
const DAY = 86400000;
const span = (e) => [new Date(e.start).getTime(), e.end ? new Date(e.end).getTime() : new Date(e.start).getTime() + 21 * DAY];
let events = scored.filter((e) => !['datamine', 'rumor'].includes(e.basis) && e.tier !== 'rumor').filter((b) => { // 유출·찌라시·낮은 확실성 정보는 공개하지 않음
  if (b.type !== 'banner' || b.manual) return true;
  const names = [...bannerProfile(b, dict).chars];
  if (names.length < 2) return true;
  const [bs, be] = span(b);
  const peers = scored.filter((x) => {
    if (x === b || x.type !== 'banner' || x.game !== b.game) return false;
    const n = bannerProfile(x, dict).chars.size;
    if (!n || n >= names.length) return false;
    const [xs, xe] = span(x);
    return xs < be && xe > bs && xs >= bs - 1.5 * DAY; // 묶음 기간 안에서 열리는 픽업
  });
  const covered = names.filter((n) => peers.some((x) => [...bannerProfile(x, dict).chars].some((m) => sameName(m, n)))).length;
  return names.length === 2 ? covered < 2 : covered / names.length <= 0.5;
});

// 같은 기간 픽업과 겹치는 막연한 일정 숨기기
//  - 캐릭터 이름 없는 픽업(예: '커널 헤드헌팅')이 이름 있는 같은 기간 픽업 제목에 다 들어 있거나,
//    이름 없이 '구원 캐릭터 이벤트 튜닝'처럼 묶어 부른 것이면 숨김
//  - 픽업이 아닌 일정 제목이 같은 기간 픽업 제목에 다 들어 있으면(예: 로빈 무료 배포) 픽업 쪽만 남김
{
  const near = (a, b) => Math.abs(new Date(a.start) - new Date(b.start)) <= 1.5 * DAY && (!a.end || !b.end || Math.abs(new Date(a.end) - new Date(b.end)) <= 1.5 * DAY);
  const tok = new Map(events.map((e) => [e, eventTokens(e.title)]));
  const covers = (x, y) => tok.get(x).size >= 2 && [...tok.get(x)].every((t) => tok.get(y).has(t));
  const drop = new Set();
  for (const e of events) {
    if (e.manual) continue;
    const peers = events.filter((b) => b !== e && b.type === 'banner' && b.game === e.game && near(e, b));
    if (e.type !== 'banner') { if (!e.major && peers.some((b) => covers(e, b))) drop.add(e); continue; } // 큰 이벤트는 그대로
    const p = bannerProfile(e, dict);
    // 사전에 없어도 얼굴 아이콘 목록에 같은 이름이 있으면 실제 캐릭터 (예: 명조 '구원')
    const real = (x, q) => q.known || [...q.chars].some((k) => faceIndex[x.game]?.[k] || faceIndex[x.game]?.[k.split(':')[0]]);
    if (real(e, p)) continue;
    const known = peers.filter((b) => real(b, bannerProfile(b, dict)));
    const vague = p.chars.size === 0 || (p.chars.size <= 1 && /캐릭터/.test(e.title));
    if (known.some((b) => covers(e, b)) || (vague && known.length)) drop.add(e);
  }
  for (const e of drop) events.splice(events.indexOf(e), 1);
}

// 픽업에 캐릭터 얼굴 아이콘 붙이기 (캐릭터 사전 키로 찾고, 의상 키는 기본 이름 아이콘으로 대신)
for (const e of events) {
  if (e.type !== 'banner') continue;
  const idx = faceIndex[e.game];
  const p = bannerProfile(e, dict);
  if (!idx) continue; // 사전에 없는 이름도 아이콘 목록에 정확히 같은 이름이 있으면 붙임
  const faces = [];
  for (const k of p.chars) {
    const f = idx[k] || idx[k.split(':')[0]];
    if (f && !faces.some((x) => x.src === `faces/${f.file}`)) faces.push({ src: `faces/${f.file}`, name: f.name });
  }
  if (faces.length) e.faces = faces.slice(0, 4);
}

// 재화 주는 일정: 매월 초기화되는 정기 콘텐츠는 수집이 놓쳐도 넣고, 정기·한정 이벤트에 재화 정보 붙이기
const hidden = new Set(overrides.hide || []); // 규칙표로 만든 일정도 data/overrides.json의 hide로 숨길 수 있음
events.push(...cycleEvents(rewardConf, games, events).filter((e) => !hidden.has(e.id)).map((e) => ({ ...e, score: 85, tier: 'confirmed' })));
events.sort((a, b) => a.start.localeCompare(b.start));
applyRewards(events, rewardConf);
const rewardTotals = monthlyTotals(events, rewardConf);

const gameMap = Object.fromEntries(games.map((g) => [g.id, g]));
const serverMap = {};
for (const g of games) for (const s of g.servers) serverMap[`${g.id}:${s.id}`] = s.name;

await rm(path('_site/'), { recursive: true, force: true });
await cp(path('site/'), path('_site/'), { recursive: true });
await mkdir(path('_site/ics/'), { recursive: true });
await cp(path('data/faces/'), path('_site/faces/'), { recursive: true, filter: (src) => !src.endsWith('index.json') }).catch(() => {});

const publicGames = games.filter((g) => g.enabled !== false).map(({ id, name, color, servers }) => ({ id, name, color, servers: servers.map(({ id, name }) => ({ id, name })) }));
await writeFile(
  path('_site/data.json'),
  JSON.stringify({
    updatedAt: data.updatedAt || null,
    lastRun: lastRun && { finishedAt: lastRun.finishedAt, model: lastRun.model, errors: lastRun.runs.filter((r) => r.error).map((r) => `${r.game}/${r.server}`) },
    games: publicGames,
    rewardTotals,
    events,
  })
);

// 구독 피드: 픽업 + 큰 이벤트 (예상 일정 포함, 제목에 표시)
const icsEvents = events.filter((e) => e.type === 'banner' || e.major);
await writeFile(path('_site/ics/all.ics'), buildIcs(icsEvents, { name: '서브컬처 게임 일정', games: gameMap, servers: serverMap }));
for (const g of games) {
  const list = icsEvents.filter((e) => e.game === g.id);
  await writeFile(path(`_site/ics/${g.id}.ics`), buildIcs(list, { name: `${g.name} 일정`, games: gameMap, servers: serverMap }));
}
console.log(`빌드 완료: 일정 ${events.length}건(재화 ${events.filter((e) => e.reward).length}건), 피드 ${games.length + 1}개`);
