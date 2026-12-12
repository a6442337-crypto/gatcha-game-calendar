import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, normalize, mergeEvents, isOfficial, applyOverrides, prune } from '../scripts/lib/events.mjs';
import { buildIcs } from '../scripts/lib/ics.mjs';

const game = { id: 'genshin', officialDomains: ['hoyolab.com', 'x.com/GenshinImpact'] };
const server = { id: 'asia', utcOffset: '+08:00' };
const now = new Date('2026-11-01T00:00:00Z');

test('parseDate: 오프셋 없으면 서버 기본 오프셋', () => {
  assert.equal(parseDate('2026-11-12T11:00', '+08:00').date.toISOString(), '2026-11-12T03:00:00.000Z');
  assert.equal(parseDate('2026-11-12T11:00:00+0900', '+08:00').date.toISOString(), '2026-11-12T02:00:00.000Z');
  assert.equal(parseDate('2026-11-12', '+09:00').allDay, true);
  assert.equal(parseDate('11월 12일', '+09:00'), null);
});

test('isOfficial: 도메인/경로 일치', () => {
  assert.ok(isOfficial('https://www.hoyolab.com/article/1', game.officialDomains));
  assert.ok(isOfficial('https://act.hoyolab.com/x', game.officialDomains));
  assert.ok(isOfficial('https://x.com/GenshinImpact/status/1', game.officialDomains));
  assert.ok(!isOfficial('https://x.com/fanaccount/status/1', game.officialDomains));
  assert.ok(!isOfficial('https://nothoyolab.com/', game.officialDomains));
});

test('normalize: 검증 규칙', () => {
  const ok = normalize({ title: 'A', type: 'banner', start: '2026-11-12T11:00:00+08:00', end: '2026-12-02T14:59:00+08:00', confidence: 0.5, sources: [{ url: 'https://hoyolab.com/a' }] }, game, server, now);
  assert.equal(ok.event.status, 'confirmed'); // 공식 출처
  assert.equal(normalize({ title: 'B', type: 'x', start: '2025-01-01', confidence: 1, sources: [] }, game, server, now).error, '이미 지난 일정');
  assert.equal(normalize({ title: 'C', type: 'event', start: '2028-01-01', confidence: 1, sources: [] }, game, server, now).error, '1년 이후 일정(신뢰 불가)');
  assert.equal(normalize({ title: 'D', type: 'banner', start: '2026-12-01', confidence: 0.9, isRumor: true, sources: [] }, game, server, now).error, '유출·찌라시 제외');
  assert.equal(normalize({ title: 'D', type: 'banner', start: '2026-12-01', confidence: 0.9, basis: 'datamine', sources: [] }, game, server, now).error, '유출·찌라시 제외');
  assert.equal(normalize({ title: 'D', type: 'banner', start: '2026-12-01', confidence: 0.9, basis: 'futuresight', sources: [] }, game, server, now).error, '미래시 대상 게임 아님');
  const fs = normalize({ title: 'D2', type: 'banner', start: '2026-12-01', confidence: 0.4, basis: 'futuresight', sources: [{ url: 'https://hoyolab.com/a' }] }, { ...game, futuresight: '일본 서버' }, server, now);
  assert.equal(fs.event.status, 'predicted'); // 미래시는 공식 도메인이 섞여도 예상
  assert.equal(fs.event.basis, 'futuresight');
  assert.equal(normalize({ title: '6주년 기념 이벤트', type: 'event', start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, true);
  assert.equal(normalize({ title: '블루아카 페스 이벤트', type: 'event', start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, true);
  assert.equal(normalize({ title: '일반 이벤트', type: 'event', start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, false);
  const allDay = normalize({ title: 'E', type: 'event', start: '2026-11-01', end: '2026-11-05', confidence: 0.5, sources: [] }, game, server, now);
  assert.equal(allDay.event.allDay, true);
  assert.equal(allDay.event.end, '2026-11-05T16:00:00.000Z'); // 11/6 00:00 +08:00 (배타적 종료)
  assert.equal(allDay.event.status, 'unverified');
  const oneSite = normalize({ title: 'F', type: 'event', start: '2026-11-03', confidence: 0.95, sources: [{ url: 'https://a.com/1' }] }, game, server, now);
  assert.equal(oneSite.event.status, 'unverified'); // 비공식 출처 1곳뿐이면 신뢰도가 높아도 미확인
  const twoSites = normalize({ title: 'G', type: 'event', start: '2026-11-03', confidence: 0.95, sources: [{ url: 'https://a.com/1' }, { url: 'https://b.com/2' }] }, game, server, now);
  assert.equal(twoSites.event.status, 'confirmed');
});

test('mergeEvents: 표현이 다른 같은 일정은 하나로 병합하고 출처를 합침', () => {
  const a = normalize({ title: '푸리나·나히다 기원', type: 'banner', start: '2026-11-12T11:00:00+08:00', confidence: 0.6, sources: [{ url: 'https://a.com/1' }] }, game, server, now).event;
  const b = normalize({ title: '푸리나, 나히다 기원 (1차)', type: 'banner', start: '2026-11-12T11:00:00+08:00', end: '2026-12-02T14:59:00+08:00', confidence: 0.9, sources: [{ url: 'https://hoyolab.com/x' }] }, game, server, now).event;
  const c = normalize({ title: '6.2 업데이트', type: 'update', start: '2026-11-12T06:00:00+08:00', confidence: 0.9, sources: [] }, game, server, now).event;
  const first = mergeEvents([], [a], '2026-11-01T00:00:00Z');
  assert.equal(first.stats.added, 1);
  const second = mergeEvents(first.events, [b, c], '2026-11-01T12:00:00Z');
  assert.equal(second.events.length, 2);
  const merged = second.events.find((e) => e.type === 'banner');
  assert.equal(merged.sources.length, 2);
  assert.equal(merged.status, 'confirmed');
  assert.equal(merged.end, '2026-12-02T06:59:00.000Z');
  assert.equal(merged.id, first.events[0].id); // id 유지
  assert.equal(merged.seenCount, 2);
});

test('mergeEvents: 일정 변경 시 이력 기록', () => {
  const a = normalize({ title: '정기 점검', type: 'maintenance', start: '2026-11-04T10:00:00+09:00', confidence: 0.9, sources: [] }, game, server, now).event;
  const b = { ...a, start: '2026-11-04T11:00:00.000Z', confidence: 0.95 };
  const r = mergeEvents(mergeEvents([], [a]).events, [b]);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].history.length, 1);
});

test('applyOverrides / prune', () => {
  const ev = [{ id: 'x', start: '2026-11-01T00:00:00Z', end: null, title: 'old' }, { id: 'y', start: '2026-11-01T00:00:00Z', end: null, title: 'y' }];
  const out = applyOverrides(ev, { hide: ['y'], patch: { x: { title: 'new' } }, add: [{ game: 'g', server: 's', type: 'event', title: 'M', start: '2026-11-02T00:00:00Z' }] });
  assert.deepEqual(out.map((e) => e.title), ['new', 'M']);
  assert.equal(prune([{ start: '2025-01-01T00:00:00Z', end: null }], now).length, 0);
});

test('buildIcs: 유효한 형식과 줄 접기', () => {
  const ics = buildIcs(
    [{ id: 'abc', game: 'genshin', server: 'asia', type: 'banner', title: '아주 긴 제목'.repeat(10), start: '2026-11-12T03:00:00.000Z', end: '2026-12-02T06:59:00.000Z', allDay: false, status: 'confirmed', sources: [{ url: 'https://a.com' }], description: '쉼표, 세미콜론;' }],
    { name: '테스트', games: { genshin: { name: '원신' } }, servers: { 'genshin:asia': '아시아' } }
  );
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261112T030000Z/);
  assert.match(ics, /쉼표\\, 세미콜론\\;/);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
});

test('mergeEvents: 미래시 예상 픽업이 공식 발표로 확정되면 하나로 합쳐짐', () => {
  const pred = normalize({ title: '호시노(수영복) 픽업 모집', type: 'banner', start: '2026-11-20', confidence: 0.4, basis: 'futuresight', sources: [{ url: 'https://a.com/1' }] }, { ...game, futuresight: '일본 서버' }, server, now).event;
  const off = normalize({ title: '호시노(수영복) 픽업 모집 안내', type: 'banner', start: '2026-11-26T11:00:00+09:00', end: '2026-12-10T10:59:00+09:00', confidence: 0.95, basis: 'official', sources: [{ url: 'https://hoyolab.com/x' }] }, game, server, now).event;
  const r = mergeEvents(mergeEvents([], [pred]).events, [off]);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].status, 'confirmed');
  assert.equal(r.events[0].basis, 'official');
  assert.equal(r.events[0].start, '2026-11-26T02:00:00.000Z');
});

test('isSame: 표기가 다른 같은 픽업(캐릭터 이름 2개 이상 일치) 병합', async () => {
  const { isSame, nameTokens } = await import('../scripts/lib/events.mjs');
  const base = { game: 'nikke', server: 'kr', type: 'banner' };
  assert.ok(isSame({ ...base, title: '마리안 : 퀸, 라푼젤 : 생츄어리, 홍련 : 신살 픽업', start: '2026-10-14T15:00:00Z' }, { ...base, title: '마리안·홍련·라푼젤 픽업 모집', start: '2026-10-23T02:00:00Z' }));
  assert.ok(!isSame({ ...base, title: '피닉스·벨리나 독점 채널', start: '2026-10-20T00:00:00Z' }, { ...base, title: '피닉스·세베리안 독점 채널', start: '2026-10-20T00:00:00Z' }));
  assert.deepEqual([...nameTokens('7.2 버전 제1기 이벤트 기원 (미탸·푸리나)')], ['미탸', '푸리나']);
});

test('major: 픽업·방송은 큰 이벤트로 분류하지 않음', () => {
  assert.equal(normalize({ title: '4주년 기념 픽업', type: 'banner', isMajor: true, start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, false);
  assert.equal(normalize({ title: '4주년 업데이트', type: 'update', isMajor: true, start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, true);
  assert.equal(normalize({ title: '7.2 메인 이벤트', type: 'event', isMajor: true, start: '2026-11-03', confidence: 0.5, sources: [] }, game, server, now).event.major, false);
});

test('prune: 재확인되지 않는 미확인 일정은 정리, 확정은 유지', () => {
  const base = { game: 'g', server: 's', start: '2026-11-20T00:00:00Z', end: null };
  const evs = [
    { ...base, id: 'a', status: 'unverified', lastSeen: '2026-10-25T00:00:00Z' },
    { ...base, id: 'b', status: 'confirmed', lastSeen: '2026-10-25T00:00:00Z' },
    { ...base, id: 'c', status: 'unverified', lastSeen: '2026-10-31T00:00:00Z' },
  ];
  const out = prune(evs, now, { 'g:s': '2026-11-01T00:00:00Z' });
  assert.deepEqual(out.map((e) => e.id), ['b', 'c']);
});

test('certainty: 근거별 가중치와 등급', async () => {
  const { certainty } = await import('../scripts/lib/events.mjs');
  const off = { officialDomains: ['hoyolab.com'], trustedDomains: ['mollulog.net'] };
  assert.equal(certainty({ basis: 'community', confidence: 0.6, sources: [{ url: 'https://hoyolab.com/a' }] }, off).tier, 'confirmed');
  assert.equal(certainty({ basis: 'futuresight', confidence: 0.6, sources: [{ url: 'https://mollulog.net/futures' }] }, off).tier, 'likely');
  assert.equal(certainty({ basis: 'futuresight', confidence: 1, sources: [{ url: 'https://hoyolab.com/a' }, { url: 'https://b.com' }, { url: 'https://c.com' }] }, off).score, 79); // 미래시는 확정 불가
  // 커뮤니티에서 많이 거론되는 미래시는 점수가 오름
  const base = { basis: 'futuresight', confidence: 0.4, sources: [{ url: 'https://a.com' }] };
  assert.ok(certainty({ ...base, community: { authors: 14, sites: ['dcinside'] } }, off).score > certainty(base, off).score);
});

test('normalize: 복각 판별', () => {
  assert.equal(normalize({ title: '[복각] 푸리나 기원', type: 'banner', start: '2026-11-04', confidence: 0.9, sources: [] }, game, server, now).event.rerun, true);
  assert.equal(normalize({ title: '미탸 기원', type: 'banner', isRerun: false, start: '2026-11-04', confidence: 0.9, sources: [] }, game, server, now).event.rerun, false);
});

test('major: 주년 하위 이벤트(교환 코드·무료 지급)는 제외 / 같은 캐릭터 픽업 표기 차이 병합', async () => {
  const { isSame } = await import('../scripts/lib/events.mjs');
  assert.equal(normalize({ title: '4주년 기념 교환 코드 사용 가능 기간', type: 'event', isMajor: true, start: '2026-11-03', confidence: 0.9, sources: [] }, game, server, now).event.major, false);
  assert.equal(normalize({ title: '5주년 페스티벌', type: 'event', isMajor: true, start: '2026-11-03', confidence: 0.9, sources: [] }, game, server, now).event.major, true);
  const b = { game: 'nikke', server: 'kr', type: 'banner', start: '2026-10-28T02:00:00Z' };
  assert.ok(isSame({ ...b, title: '마리안 : 퀸 특수 모집' }, { ...b, title: '마리안 : 퀸 픽업' }));
});

test('중복 픽업: 표기 차이·부분 집합·배너 별칭을 하나로 합침', async () => {
  const { consolidate, sameName } = await import('../scripts/lib/events.mjs');
  const b = { game: 'genshin', server: 'kr', type: 'banner', sources: [] };
  const evs = [
    { ...b, id: '1', status: 'unverified', confidence: 0.7, title: '미탸 기원', start: '2026-11-03T16:00:00Z', end: '2026-11-24T16:00:00Z' },
    { ...b, id: '2', status: 'confirmed', confidence: 0.9, title: '미탸·푸리나 기원 (7.2 제1기)', start: '2026-11-04T03:00:00Z', end: '2026-11-24T10:00:00Z' },
    { ...b, id: '3', status: 'confirmed', confidence: 0.95, title: '[픽업] 원신 - 「규칙 파괴자」 미타(번개)', start: '2026-11-04T03:00:00Z', end: '2026-11-24T10:00:00Z' },
    { ...b, id: '4', status: 'confirmed', confidence: 0.9, title: '자백·린네아 기원', start: '2026-11-24T10:00:00Z', end: '2026-12-15T07:00:00Z' },
  ];
  const out = consolidate(evs);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, '미탸·푸리나 기원 (7.2 제1기)'); // 이름이 많은 제목 유지
  assert.equal(out[0].status, 'confirmed');
  assert.ok(sameName('미탸', '미티아'));
  assert.ok(!sameName('히나', '하나'));
});

test('캐릭터 사전: 영어·별칭·애칭·배너 이름이 다른 같은 픽업을 하나로', async () => {
  const { consolidate, buildDict, charKey, namesIn } = await import('../scripts/lib/events.mjs');
  const aliases = {
    genshin: { characters: { 푸리나: ['Furina'], 바레사: [], 차스카: [], 키니치: [], 자백: [], 린네아: [] }, banners: { '불타는 영광': ['Names Forged Beneath Blazing Skies'] } },
    starrail: { characters: { 아하: ['에이언즈★아하', 'Aha'], 경원: [], 아케론: [], 스파키: [], 효광: [], 블레이드: [] } },
    nikke: { characters: { '디젤 : 윈터 스위츠': [], '브리드 : 사일런트 트랙': [] } },
    bluearchive: { characters: { '이부키(수영복)': ['수영복 이부키'], 이부키: [] } },
  };
  const s = (o) => ({ server: 'kr', type: 'banner', sources: [], confidence: 0.9, status: 'confirmed', ...o });
  const g = (o) => s({ game: 'genshin', start: '2026-11-24T02:00:00Z', end: '2026-12-14T23:00:00Z', ...o });
  const evs = [
    g({ id: 'a', title: '바레사·차스카·키니치 묶음 기원' }),
    g({ id: 'b', title: '7.2 버전 묶음 기원 (불타는 영광)', description: '바레사, 차스카, 키니치가 등장하는 묶음 기원입니다.' }),
    g({ id: 'c', title: '묶음기원 · Names Forged Beneath Blazing Skies' }),
    g({ id: 'd', title: '자백·린네아 기원' }),
    g({ id: 'e', title: 'Furina banner', characters: ['푸리나'] }),
    g({ id: 'f', title: '푸리나 기원 (고요히 샘솟는 빛)' }),
    g({ id: 'w', title: '자백 전용 무기 기원', description: '자백의 전용 무기' }), // 무기 배너는 별개
    s({ game: 'starrail', id: 'h', title: '에이언즈★아하 캐릭터 워프 「뭇별을 향한 희롱」', start: '2026-11-11T03:00:00Z', end: '2026-12-02T07:00:00Z' }),
    s({ game: 'starrail', id: 'i', title: '뭇별을 향한 희롱 아하 픽업', start: '2026-11-11T03:00:00Z', end: '2026-12-02T07:00:00Z' }),
    s({ game: 'starrail', id: 'j', title: 'Aha (4.7)', status: 'unverified', start: '2026-11-10T16:00:00Z', end: null }),
    // 버전 요약(7명)은 캐릭터별 픽업을 흡수하지 않음
    s({ game: 'starrail', id: 'k', title: '4.7 버전 아하·스파키·효광·아케론·경원 픽업', start: '2026-11-11T03:00:00Z', end: '2026-12-22T07:00:00Z' }),
    s({ game: 'nikke', id: 'l', title: '픽업 모집 (재합류) - 디젤 : 윈터 스위츠', start: '2026-12-03T00:00:00Z', end: '2026-12-23T10:59:00Z' }),
    s({ game: 'nikke', id: 'm', title: '니케 크리스마스 픽업 클디젤', status: 'unverified', start: '2026-12-01T15:00:00Z', end: null }),
    s({ game: 'nikke', id: 'n', title: '브리드 : 사일런트 트랙 픽업 복각', start: '2026-12-03T00:00:00Z', end: '2026-12-23T10:59:00Z' }),
  ];
  const dict = buildDict(evs, aliases);
  const out = consolidate(evs, dict);
  const ids = (game) => out.filter((e) => e.game === game).map((e) => e.id).sort();
  assert.deepEqual(ids('genshin').length, 4); // 묶음 1 + 자백·린네아 1 + 푸리나 1 + 무기 1
  assert.ok(out.some((e) => e.id === 'w'));
  assert.equal(out.filter((e) => e.game === 'genshin' && /묶음/.test(e.title)).length, 1);
  assert.ok(!out.some((e) => /Names Forged/.test(e.title))); // 한국어 제목 유지
  assert.equal(out.filter((e) => e.game === 'starrail').length, 2); // 아하 1 + 버전 요약 1 (요약은 사이트에서 숨김)
  assert.equal(out.filter((e) => e.game === 'nikke').length, 2); // 클디젤 → 디젤 : 윈터 스위츠
  assert.equal(charKey('이부키 (수영복)'), '이부키:수영복');
  assert.deepEqual(namesIn('수영복 이부키 픽업 모집', dict.bluearchive), [charKey('이부키(수영복)')]);
  assert.deepEqual(namesIn('이부키(수영복) 픽업', dict.bluearchive), [charKey('이부키(수영복)')]);
});

test('캐릭터 사전: 미확인 픽업의 날짜 오류와 같은 캐릭터의 다른 시기 픽업', async () => {
  const { isSame, buildDict } = await import('../scripts/lib/events.mjs');
  const dict = buildDict([], { zzz: { characters: { 카프카: [] } }, wuwa: { characters: { 카멜리아: [], 로코코: [], 양양: [], 현령: [] } } });
  const z = { game: 'zzz', server: 'kr', type: 'banner', sources: [] };
  const conf = { ...z, status: 'confirmed', title: '종막을 향한 야상곡 - 카프카', start: '2027-01-01T04:00:00Z', end: '2027-01-21T06:59:00Z' };
  // 업데이트 날짜를 픽업 시작으로 잡은 미확인 픽업(종료일 없음) → 같은 픽업
  assert.ok(isSame({ ...z, status: 'unverified', title: '독점 채널 - 카프카', start: '2026-12-01T16:00:00Z', end: null }, conf, dict));
  // 기간이 겹치지 않는 확정 픽업끼리는 같은 캐릭터라도 별개 (복각)
  assert.ok(!isSame({ ...z, status: 'confirmed', title: '카프카 복각 기원', start: '2027-03-01T04:00:00Z', end: '2027-03-21T06:59:00Z' }, conf, dict));
  const w = { game: 'wuwa', server: 'kr', type: 'banner', sources: [] };
  const tuning = { ...w, status: 'confirmed', title: '3.8 버전 캐릭터 튜닝 - 카멜리아, 로코코', start: '2026-11-12T02:00:00Z', end: '2026-12-21T03:59:00Z' };
  assert.ok(isSame({ ...w, status: 'unverified', title: '명조 카멜리아 픽업', start: '2026-12-06T16:00:00Z', end: '2027-01-18T16:00:00Z' }, tuning, dict));
  assert.ok(!isSame({ ...w, status: 'unverified', title: '명조 양양 픽업', start: '2026-12-06T16:00:00Z', end: '2027-01-18T16:00:00Z' }, tuning, dict));
});

test('normalize: 픽업의 캐릭터 이름(characters) 보존', () => {
  const r = normalize({ title: '푸리나 기원', type: 'banner', start: '2026-11-04', characters: ['푸리나', ' 푸리나 ', ''], confidence: 0.9, sources: [] }, game, server, now);
  assert.deepEqual(r.event.characters, ['푸리나']);
  assert.equal(normalize({ title: '7.2 업데이트', type: 'update', start: '2026-11-04', characters: ['푸리나'], confidence: 0.9, sources: [] }, game, server, now).event.characters, undefined);
});

test('캐릭터 사전: 한 칸에 여럿 적힌 이름과 AI가 일부만 적은 이름', async () => {
  const { consolidate, buildDict } = await import('../scripts/lib/events.mjs');
  const aliases = { starrail: { characters: { 아케론: [], '단항·음월': ['단항 음월'], 경원: [] } }, wuwa: { characters: { 양양: [], 현령: [] } } };
  const base = { type: 'banner', status: 'confirmed', start: '2026-12-02T12:00:00+09:00', end: '2026-12-22T14:59:00+09:00' };
  const evs = [
    { ...base, id: 'a', game: 'starrail', title: '아케론, 단항·음월, 경원 복각 픽업 (결집된 명심)', characters: ['아케론'] },
    { ...base, id: 'b', game: 'starrail', title: '단항•음월 복각 픽업 워프 (결집된 명심)', characters: ['단항•음월'] },
    { ...base, id: 'c', game: 'starrail', title: '경원 복각 픽업 워프 (결집된 명심)', characters: ['경원'] },
    { ...base, id: 'd', game: 'wuwa', title: '양양·현령 복각 기원 (깃털에 실은 만물의 소리)', characters: ['양양·현령'] },
    { ...base, id: 'e', game: 'wuwa', status: 'unverified', start: '2026-11-06T00:00:00+09:00', title: '명조 3.8 버전 양양 픽업' },
  ];
  const out = consolidate(evs, buildDict(evs, aliases));
  assert.equal(out.filter((e) => e.game === 'starrail').length, 1);
  assert.equal(out.filter((e) => e.game === 'wuwa').length, 1);
});

test('이벤트 중복: 게임 이름·표기만 다른 같은 이벤트는 하나로, 다른 이벤트는 그대로', async () => {
  const { consolidate } = await import('../scripts/lib/events.mjs');
  const ev = (id, game, type, title, start, end) => ({ id, game, server: 'kr', type, status: 'confirmed', title, start, end });
  const out = consolidate([
    ev('a', 'bluearchive', 'event', '메이플스토리 x 블루 아카이브 컬래버 이벤트', '2026-11-18T11:00:00+09:00', '2026-12-16T10:59:00+09:00'),
    ev('b', 'bluearchive', 'event', '메이플스토리 콜라보 이벤트', '2026-11-19', '2026-12-16'),
    ev('c', 'bluearchive', 'other', '메이플스토리 x 블루 아카이브 컬래버 아이템 판매', '2026-11-18T11:00:00+09:00', '2027-01-20T10:59:00+09:00'),
    ev('d', 'arknights', 'other', '명일방주 x AGF 2026 참가', '2026-12-03', '2026-12-06'),
    ev('e', 'arknights', 'event', '명일방주 × AGF 2026 부스 이벤트', '2026-12-03', '2026-12-06'),
    ev('f', 'arknights', 'event', 'AGF 2026 로도스 아일랜드 특별 임무', '2026-12-03', '2026-12-06'),
    ev('g', 'arknights', 'event', 'AGF 2026 아미야 인형탈 공유 이벤트', '2026-12-03', '2026-12-06'),
    ev('h', 'nikke', 'event', '크라운 - 네이키드 킹 코스튬 복각', '2026-11-18', '2026-12-03'),
    ev('i', 'nikke', 'other', "크라운 한정 코스튬 '네이키드 킹' 재판매", '2026-11-18', '2026-12-02'),
    ev('j', 'nikke', 'other', "모더니아 한정 코스튬 '세컨드 어펙션' 재판매", '2026-11-18', '2026-12-02'),
    ev('k', 'genshin', 'update', "원신 7.3 버전 '그녀가 사랑한 세상' 업데이트", '2026-12-15', '2027-01-27'),
    ev('l', 'genshin', 'update', '7.3 버전 업데이트: 티바트vs파네스', '2026-12-15', '2027-01-26'),
  ]);
  const count = (g) => out.filter((e) => e.game === g).length;
  assert.equal(count('bluearchive'), 2); // 콜라보 이벤트 하나 + 아이템 판매(기간이 다름)
  assert.equal(count('arknights'), 3); // 'AGF 참가'만 부스 이벤트에 합쳐짐
  assert.equal(count('nikke'), 2);
  assert.equal(count('genshin'), 1);
});

test('이벤트 낱말: 조사를 떼고 비교 (콜라보 이벤트 두 표기)', async () => {
  const { eventTokens } = await import('../scripts/lib/events.mjs');
  assert.deepEqual([...eventTokens('마법과 우정 콜라보레이션 이벤트')], ['마법', '우정', '콜라보']);
  assert.ok(eventTokens('명일방주 X 마이 리틀 포니 콜라보 이벤트 우정은 마법').has('우정'));
  assert.ok(eventTokens('아이 캐릭터').has('아이')); // 두 글자 낱말은 그대로
});
