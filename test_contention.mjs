// Tests for contention logic. Run: node test_contention.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { classify, analyzeRound, assertSupported, describeRound, GUARANTEED, IN_CONTENTION, OUT } from './static/app.js';

const make = (aid, worst, best) => ({ athlete_id: aid, worst, best });

const tests = {
  all_in_contention_at_start() {
    const athletes = Array.from({ length: 30 }, (_, i) => make(i, 0, 125));
    classify(athletes, 24);
    assert.ok(athletes.every(a => a.status === IN_CONTENTION));
  },

  finished_round_split() {
    const athletes = Array.from({ length: 30 }, (_, i) => make(i, 100 - i, 100 - i));
    classify(athletes, 24);
    athletes.forEach((a, i) =>
      assert.equal(a.status, i < 24 ? GUARANTEED : OUT, `athlete ${i}`));
  },

  tie_at_cutoff_stays_undecided_until_the_result_is_official() {
    const athletes = [90, 80, 70, 70, 50].map((s, i) => make(i, s, s));
    classify(athletes, 3);
    assert.deepEqual(athletes.map(a => a.status),
      [GUARANTEED, GUARANTEED, IN_CONTENTION, IN_CONTENTION, OUT]);
  },

  finished_round_uses_the_official_tiebreak() {
    // Same score, separated by the officials: only rank 1 advances.
    const routes = [{ id: 1, name: '1' }];
    const entry = (id, rank) => ({ athlete_id: id, name: `A${id}`, rank,
      ascents: [{ route_id: 1, top: true, top_tries: 1, points: 25, status: 'locked' }] });
    const round = ranks => analyzeRound({ status: 'finished', routes,
      ranking: ranks.map((r, i) => entry(i, r)) }, 1).map(a => a.status);
    assert.deepEqual(round([1, 2]), [GUARANTEED, OUT]);
    assert.deepEqual(round([1, 1]), [GUARANTEED, GUARANTEED]); // officially tied: both advance
  },

  groups_are_judged_separately() {
    // Two groups on different climbs, one place each. B's best score is below
    // A's second, but it is still first in its own group.
    const entry = (id, group, points) => ({ athlete_id: id, name: `A${id}`, starting_group: group,
      ascents: [{ route_id: group === 'Group A' ? 1 : 2, top: true, top_tries: 1, points, status: 'locked' }] });
    const data = {
      status: 'active',
      starting_groups: [{ name: 'Group A', routes: [{ id: 1, name: '1' }] },
        { name: 'Group B', routes: [{ id: 2, name: '1' }] }],
      ranking: [entry(1, 'Group A', 25), entry(2, 'Group A', 24), entry(3, 'Group B', 10)],
      // Not climbed yet, and known to be in group B only from the climbs assigned.
      startlist: [{ athlete_id: 4, name: 'A4', route_start_positions: [{ route_id: 2, position: 2 }] }],
    };
    const status = () => Object.fromEntries(analyzeRound(data, 2).map(a => [a.athlete_id, a.status]));
    assert.deepEqual(status(), { 1: GUARANTEED, 2: OUT, 3: IN_CONTENTION, 4: IN_CONTENTION });
    data.startlist = [];
    assert.equal(status()[3], GUARANTEED);
  },

  round_without_climbs_is_refused() {
    assert.throws(() => describeRound({ round: 'Qualification', status: 'pending', ranking: [] }), /not been listed/);
  },

  guaranteed_mid_round() {
    const athletes = [make(0, 99, 125),
      ...Array.from({ length: 25 }, (_, i) => make(i + 1, 99 - i, 99 - i))];
    classify(athletes, 24);
    assert.equal(athletes[0].status, GUARANTEED);
  },

  out_mid_round() {
    const athletes = [make(0, 10, 10),
      ...Array.from({ length: 24 }, (_, i) => make(i + 1, 51 + i, 51 + i))];
    classify(athletes, 24);
    assert.equal(athletes[0].status, OUT);
  },

  not_out_if_could_catch_up() {
    const athletes = [make(0, 0, 100),
      ...Array.from({ length: 25 }, (_, i) => make(i + 1, 60, 100))];
    classify(athletes, 24);
    assert.equal(athletes[0].status, IN_CONTENTION);
  },

  locked_placeholder_ascents_are_not_final() {
    // Regression: at round start the scoring system pre-creates ascent rows
    // (0 points, no tries) that can carry status 'locked'. The first climber
    // must not be marked out.
    const routes = [1, 2, 3, 4].map(i => ({ id: i, name: String(i) }));
    const placeholder = rid => ({
      route_id: rid, top: false, top_tries: null, zone: false,
      zone_tries: null, points: 0.0, status: 'locked',
    });
    const data = {
      status: 'active',
      points_per_boulder_settings: { points_per_top: 25, points_per_zone: 10, fall_deduction: 0.1 },
      routes,
      ranking: [{ athlete_id: 8, name: 'FIRST Climber', rank: 1, score: '0',
        ascents: routes.map(r => placeholder(r.id)) }],
      startlist: Array.from({ length: 8 }, (_, i) =>
        ({ athlete_id: i + 1, name: `A${i + 1}`,
           route_start_positions: [{ route_id: 1, position: 8 - i }] })),
    };
    const athletes = analyzeRound(data, 3);
    for (const a of athletes) assert.equal(a.status, IN_CONTENTION, a.name);
  },

  genuine_zero_ascent_is_final_when_locked() {
    // A real 0-point result records the attempt counts and must count as final.
    const routes = [{ id: 1, name: '1' }];
    const data = {
      status: 'active',
      points_per_boulder_settings: { points_per_top: 25, points_per_zone: 10, fall_deduction: 0.1 },
      routes,
      ranking: [{ athlete_id: 1, name: 'X', rank: 1, score: '0',
        ascents: [{ route_id: 1, top: false, top_tries: 12, zone: false,
                    zone_tries: 12, points: 0.0, status: 'locked' }] }],
      startlist: [],
    };
    const [a] = analyzeRound(data, 1);
    assert.equal(a.best, 0);
    assert.equal(a.completed, 1);
  },

  only_boulder_rounds_are_accepted() {
    assert.throws(() => assertSupported({ discipline: 'Lead' }), /lead round/);
    assert.throws(() => assertSupported({ discipline: 'Speed' }), /speed round/);
    assertSupported({ discipline: 'Boulder' });
  },

  only_senior_rounds_are_accepted() {
    for (const category of ['U19 Men', 'U17 Women', 'U21 Men', 'Male Youth A', 'Female Juniors']) {
      assert.throws(() => assertSupported({ discipline: 'Boulder', category }), /youth round/, category);
    }
    assert.throws(() => assertSupported({ category: 'Men', event: 'Asia Youth Championship' }), /youth round/);
    for (const category of ['Men', 'Women']) {
      assertSupported({ discipline: 'Boulder', category, event: 'World Climbing Series Bern 2026' });
    }
  },

  sample_semi_final_matches_official_finalists() {
    const data = JSON.parse(readFileSync('static/sample-round.json', 'utf8'));
    const athletes = analyzeRound(data, 8);
    const guaranteed = athletes.filter(a => a.status === GUARANTEED).map(a => a.athlete_id);
    assert.deepEqual(guaranteed.sort(), [...data.next_round_startlist].sort());
    assert.equal(athletes.filter(a => a.status === OUT).length, 16);
  },
};

for (const [name, fn] of Object.entries(tests)) {
  fn();
  console.log(`  ${name} ok`);
}
console.log('all tests passed');
