// Replays a finished round as if it were happening live.

const hasTopOrZone = asc => asc.top || asc.zone;

// Every moment at which a result was recorded, oldest first.
export function replayTimes(data) {
  return [...new Set(data.ranking.flatMap(a => a.ascents.map(asc => asc.modified)))].sort();
}

// The round as it stood at time t. The archive keeps only each boulder's last
// update, so a recorded result is treated as that athlete's final result there.
export function snapshotAt(data, t) {
  const points = asc => Number(asc.points) || 0;
  const ranking = data.ranking.map(a => ({
    ...a,
    rank: null,
    group_rank: null,
    ascents: a.ascents
      .filter(asc => asc.modified <= t)
      // A failed boulder must carry an attempt, or it looks like an empty placeholder.
      .map(asc => ({ ...asc, status: 'locked',
        top_tries: asc.top_tries || (hasTopOrZone(asc) ? asc.top_tries : 1) })),
  }));

  // The archive's ranks are the final ones; rank by the score at this moment.
  const total = a => Math.round(a.ascents.reduce((sum, asc) => sum + points(asc), 0) * 10) / 10;
  const started = ranking.filter(a => a.ascents.length);
  for (const a of started) {
    const ahead = started.filter(b => total(b) > total(a));
    a.rank = 1 + ahead.length;
    a.group_rank = 1 + ahead.filter(b => b.starting_group === a.starting_group).length;
  }

  return { ...data, status: 'active', ranking };
}
