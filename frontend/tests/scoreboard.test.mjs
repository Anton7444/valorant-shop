import assert from 'node:assert/strict';
import test from 'node:test';
import { tencentBoard } from '../src/utils/scoreboard.ts';
import { matchAgent } from '../src/utils/matchAssets.ts';

const summary = { rounds_won: 9, rounds_lost: 10, won: false };
const rows = [
  { team: 'Blue', name: 'Test#A', is_me: true, agent: '贤者', kills: 0, deaths: 1, head_hits: 7, body_hits: 19, leg_hits: 0 },
  { team: 'Red', name: '', agent: '猎枭', kills: 2, deaths: 0 },
];

test('Tencent rows populate the international scoreboard without inventing missing stats', () => {
  const result = tencentBoard(summary, rows);
  assert.deepEqual(result.teams, [
    { team_id: 'Blue', won: false, rounds_won: 9 },
    { team_id: 'Red', won: true, rounds_won: 10 },
  ]);
  const [me, hidden] = result.players;
  assert.equal(me.game_name, 'Test');
  assert.equal(me.tag_line, 'A');
  assert.equal(me.kd, 0);
  assert.equal(me.plus_minus, -1);
  assert.equal(me.adr, null);
  assert.equal(hidden.kd, 2);
  assert.equal(hidden.game_name, null);
  assert.equal(result.mine.leg_hits, 0);
  assert.equal(matchAgent('', me.agent_uuid).role, 'Sentinel');
  assert.equal(matchAgent('', hidden.agent_uuid).role, 'Initiator');
});

test('an unknown team or draw never implies a loss', () => {
  const unknown = tencentBoard(summary, rows.map((p) => ({ ...p, is_me: false })));
  assert.ok(unknown.teams.every((t) => t.won === null && t.rounds_won === null));
  const draw = tencentBoard({ ...summary, won: null, rounds_lost: 9 }, rows);
  assert.ok(draw.teams.every((t) => t.won === null && t.rounds_won === 9));
  assert.deepEqual(tencentBoard(summary, []).players, []);
  const ungrouped = tencentBoard(summary, [rows[0], { ...rows[1], team: '' }]);
  assert.equal(ungrouped.teams.length, 0);
  assert.equal(ungrouped.players.length, 2);
});
