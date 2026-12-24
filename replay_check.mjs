// Replay a finished round as if live and verify contention predictions were
// never contradicted by the actual outcome.
// Usage: node replay_check.mjs static/sample-round.json 8
import { readFileSync } from 'node:fs';
import { analyzeRound, GUARANTEED, OUT } from './static/app.js';
import { replayTimes, snapshotAt as replayAt } from './static/replay.js';

const path = process.argv[2];
const cutoff = Number(process.argv[3] || 24);
const data = JSON.parse(readFileSync(path, 'utf8'));
const advanced = new Set(data.next_round_startlist);

// Round state as it looked at time t: drop ascents recorded after t and
// unlock everything (live rounds don't show locks until results confirm).
function snapshotAt(t) {
  const snap = JSON.parse(JSON.stringify(data));
  snap.status = 'active';
  for (const a of snap.ranking) {
    a.ascents = a.ascents.filter(asc => asc.modified <= t);
    for (const asc of a.ascents) asc.status = 'confirmed';
  }
  return snap;
}

const times = [...new Set(data.ranking.flatMap(a => a.ascents.map(asc => asc.modified)))].sort();
const step = Math.max(1, Math.floor(times.length / 40));
const checkpoints = times.filter((_, i) => i % step === 0).concat(times[times.length - 1]);

let violations = 0;
for (const t of checkpoints) {
  const athletes = analyzeRound(snapshotAt(t), cutoff);
  const g = new Set(athletes.filter(a => a.status === GUARANTEED).map(a => a.athlete_id));
  const o = new Set(athletes.filter(a => a.status === OUT).map(a => a.athlete_id));
  const badG = [...g].filter(id => !advanced.has(id));
  const badO = [...o].filter(id => advanced.has(id));
  if (badG.length || badO.length) {
    violations++;
    console.log(`VIOLATION at ${t}: guaranteed-but-missed=${badG} out-but-advanced=${badO}`);
  } else {
    console.log(`${t}  guaranteed=${g.size}  in_contention=${athletes.length - g.size - o.size}  out=${o.size}  ok`);
  }
}

if (violations) {
  console.log(`\n${violations} checkpoint(s) FAILED`);
  process.exit(1);
}

// The finished round must match the official list exactly.
const finalWrong = analyzeRound(data, cutoff)
  .filter(a => (a.status === GUARANTEED) !== advanced.has(a.athlete_id));
if (finalWrong.length) {
  console.log(`FINAL RESULT WRONG: ${finalWrong.map(a => `${a.name} ${a.status}`).join(', ')}`);
  process.exit(1);
}

// Second pass: the replay shown in the app, where a recorded result is final.
// Here athletes really do get ruled out mid-round, so both kinds of call are tested.
const midRound = { guaranteed: 0, out: 0 };
const moments = replayTimes(data);
moments.forEach((t, i) => {
  for (const a of analyzeRound(replayAt(data, t), cutoff)) {
    const wrong = (a.status === GUARANTEED && !advanced.has(a.athlete_id))
      || (a.status === OUT && advanced.has(a.athlete_id));
    if (wrong) { console.log(`VIOLATION at ${t}: ${a.name} ${a.status}`); process.exit(1); }
    if (i < moments.length - 1 && a.status in midRound) midRound[a.status]++;
  }
});
if (!midRound.guaranteed || !midRound.out) {
  console.log('Replay never made a mid-round call, so it proves nothing');
  process.exit(1);
}
console.log(`Replay: ${moments.length} moments, ${midRound.guaranteed} "guaranteed" and ${midRound.out} "out" calls before the end, none wrong.`);
console.log('\nAll checkpoints consistent with the actual outcome.');
