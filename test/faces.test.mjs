import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDict } from '../scripts/lib/events.mjs';
import { matchFaces, faceFile, SOURCES } from '../scripts/lib/faces.mjs';

test('얼굴 아이콘: 사전 키와 출처 이름 맞추기', () => {
  const dict = buildDict([], { starrail: { characters: { '은랑 LV.999': ['은랑'], '단항·음월': [], '에이언즈★아하': ['아하'] } }, bluearchive: { characters: { '이치카(수영복)': [] } } });
  const sr = [
    { id: '1006', name: '은랑', url: 'https://x/1006.png' },
    { id: '1506', name: '은랑 LV.999', url: 'https://x/1506.png' },
    { id: '1213', name: '단항•음월', url: 'https://x/1213.png' },
    { id: '1511', name: '에이언즈★아하', url: 'https://x/1511.png' },
    { id: '8001', name: '{NICKNAME}', url: 'https://x/8001.png' },
  ];
  const keys = ['은랑lv999', '단항음월', '에이언즈아하'];
  const m = matchFaces(keys, sr, dict.starrail);
  assert.equal(m['은랑lv999'].id, '1506'); // 비슷한 이름 '은랑'과 섞이지 않음
  assert.equal(m['단항음월'].id, '1213');
  assert.equal(m['에이언즈아하'].id, '1511');
  // 의상 아이콘이 없으면 기본 캐릭터 아이콘
  const ba = matchFaces(['이치카:수영복'], [{ id: '10077', name: '이치카', url: 'https://x/10077.webp' }], dict.bluearchive);
  assert.equal(ba['이치카:수영복'].id, '10077');
  assert.equal(faceFile('bluearchive', ba['이치카:수영복']), 'bluearchive/10077.webp');
});

test('얼굴 아이콘 출처 변환', () => {
  const gi = SOURCES.genshin.parse([{ '10000089-1': { NameTextMapHash: 1, SideIconName: '/ui/UI_AvatarIcon_Side_Furina.png' } }, { ko: { 1: '푸리나' } }]);
  assert.deepEqual(gi[0], { id: '10000089', name: '푸리나', url: 'https://enka.network/ui/UI_AvatarIcon_Furina.png' });
  const ak = SOURCES.arknights.parse([{ char_002_amiya: { name: '아미야', profession: 'CASTER' }, token_1: { name: 'x', profession: 'TOKEN' } }]);
  assert.equal(ak.length, 1);
});
