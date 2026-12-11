import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyRewards, cycleEvents, matchRule, rewardValue, monthlyTotals } from '../scripts/lib/rewards.mjs';
import { normalize, cleanRewards } from '../scripts/lib/events.mjs';

const conf = JSON.parse(await readFile(new URL('../config/rewards.json', import.meta.url), 'utf8'));
const games = [{ id: 'genshin', servers: [{ id: 'kr', utcOffset: '+08:00' }] }, { id: 'bluearchive', servers: [{ id: 'kr', utcOffset: '+09:00' }] }];

test('정기 콘텐츠는 제목으로 알아보고 확인된 재화량을 붙임', () => {
  const ev = [
    { game: 'bluearchive', type: 'event', title: '페로로지라 총력전', start: '2026-12-14T00:00:00Z' },
    { game: 'genshin', type: 'event', title: '나선 비경 리셋', start: '2026-12-15T20:00:00Z' },
    { game: 'genshin', type: 'banner', title: '나선 비경 기념 픽업', start: '2026-12-15T20:00:00Z' },
    { game: 'genshin', type: 'event', title: '눈싸움 이벤트', start: '2026-12-15T20:00:00Z' },
  ];
  applyRewards(ev, conf);
  assert.equal(ev[0].reward.name, '총력전');
  assert.equal(ev[0].reward.amount, null);
  assert.deepEqual([ev[1].reward.amount, ev[1].reward.pulls, ev[1].reward.max], [800, 5, true]);
  assert.equal(ev[2].reward, undefined); // 픽업에는 붙이지 않음
  assert.equal(ev[3].reward, undefined); // 재화 정보 없는 이벤트
});

test('한정 이벤트는 AI가 읽은 재화를 뽑기 수로 바꿔 기준 이상만', () => {
  const g = conf.games.genshin;
  assert.equal(rewardValue([{ currency: '원석', amount: 420 }, { currency: '뒤얽힌 인연', amount: 2 }, { currency: '모라', amount: 99999 }], g).base, 740);
  const ev = [
    { game: 'genshin', type: 'event', title: '유유자적 눈싸움', start: '2026-12-15T00:00:00Z', rewards: [{ currency: '원석', amount: 420 }] },
    { game: 'genshin', type: 'event', title: '작은 이벤트', start: '2026-12-15T00:00:00Z', rewards: [{ currency: '원석', amount: 60 }] },
  ];
  applyRewards(ev, conf);
  assert.deepEqual([ev[0].reward.kind, ev[0].reward.amount, ev[0].reward.pulls], ['limited', 420, 2.6]);
  assert.equal(ev[1].reward, undefined);
});

test('매월 초기화 콘텐츠 일정 만들기: 서버 시간 기준, 수집된 회차와 겹치면 건너뜀', () => {
  const now = new Date('2026-12-11T01:00:00Z');
  const made = cycleEvents(conf, games, [], now);
  const abyss = made.find((e) => e.id === 'rule-genshin-abyss-2026-12');
  assert.equal(abyss.start, '2026-12-15T20:00:00.000Z'); // 12/16 04:00 (UTC+8)
  assert.equal(abyss.end, '2027-01-15T20:00:00.000Z');
  assert.equal(abyss.title, '나선 비경 (12월)');
  const collected = [{ game: 'genshin', type: 'event', title: '나선 비경', start: '2026-12-16T05:00:00+09:00' }];
  assert.ok(!cycleEvents(conf, games, collected, now).some((e) => e.id === 'rule-genshin-abyss-2026-12'));
  const ev = [...made];
  applyRewards(ev, conf);
  assert.equal(monthlyTotals(ev, conf, now).genshin.amount, 1600); // 12월: 환상극 + 나선 비경
});

test('matchRule은 띄어쓰기를 무시함', () => {
  assert.equal(matchRule({ title: "위기 협약 시즌 #5 '적묵 작전'" }, conf.games.arknights).name, '위기협약');
});

test('수집 단계: rewards는 숫자 있는 것만, 픽업에는 붙이지 않음', () => {
  assert.deepEqual(cleanRewards([{ currency: '원석', amount: '1,600' }, { currency: '', amount: 3 }, { currency: '성옥', amount: 'x' }]), [{ currency: '원석', amount: 1600 }]);
  const game = { id: 'genshin', officialDomains: [] }, server = { id: 'kr', utcOffset: '+08:00' };
  const now = new Date('2026-12-11T00:00:00Z');
  const base = { start: '2026-12-15', confidence: 0.9, isRumor: false, basis: 'official', sources: [], rewards: [{ currency: '원석', amount: 420 }] };
  assert.deepEqual(normalize({ ...base, title: '눈싸움', type: 'event' }, game, server, now).event.rewards, [{ currency: '원석', amount: 420 }]);
  assert.equal(normalize({ ...base, title: '푸리나 기원', type: 'banner' }, game, server, now).event.rewards, undefined);
});
