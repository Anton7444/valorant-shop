import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreboard } from '../src/utils/scoreboard.ts';
import { matchAgent } from '../src/utils/matchAssets.ts';

const summary = { teams: [], players: [], rounds_won: 9, rounds_lost: 10, won: false };
const teams = [
  { team_id: 'Red', won: true, rounds_won: 10 },
  { team_id: 'Blue', won: false, rounds_won: 9 },
];

test('both providers produce the same team order, result and player identity', () => {
  const riot = scoreboard({
    ...summary, teams, head_hits: 7, body_hits: 19, leg_hits: 0,
    players: [
      { team_id: 'Blue', game_name: 'Test', tag_line: 'A', is_me: true, agent_name: 'Sage', kills: 0 },
      { team_id: 'Red', agent_name: 'Sova', kills: 2 },
    ],
  }, null);
  const tencent = scoreboard(summary, [
    { team: 'Blue', name: 'Test#A', is_me: true, agent: '贤者', kills: 0, head_hits: 7, body_hits: 19, leg_hits: 0 },
    { team: 'Red', agent: '猎枭', kills: 2 },
  ]);
  for (const result of [riot, tencent]) {
    assert.deepEqual(result.groups.map(({ team }) => team), teams);
    assert.equal(result.me.name, 'Test#A');
    assert.equal(result.me.leg_hits, 0);
    assert.equal(result.me.kills, 0);
    assert.equal(matchAgent(result.me.agent).role, 'Sentinel');
    assert.equal(matchAgent(result.groups[0].players[0].agent).role, 'Initiator');
  }
});

test('an unknown team or draw never implies a loss', () => {
  const rows = [{ team: 'Blue' }, { team: 'Red' }];
  const noPlayer = scoreboard(summary, rows);
  assert.ok(noPlayer.groups.every(({ team }) => team.won === null && team.rounds_won === null));
  const draw = scoreboard({ ...summary, won: null, rounds_lost: 9 }, [{ ...rows[0], is_me: true }, rows[1]]);
  assert.ok(draw.groups.every(({ team }) => team.won === null && team.rounds_won === 9));
});

test('solo placements sort by score, and an empty response has no fabricated rows', () => {
  const solo = scoreboard(summary, [1, 3, 2].map((score) => ({ team: String(score), score })));
  assert.ok(solo.solo);
  assert.deepEqual(solo.groups.map((group) => group.total), [3, 2, 1]);
  assert.deepEqual(scoreboard(summary, []).groups, []);
});
