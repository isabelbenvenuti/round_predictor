// Contention logic for IFSC boulder rounds. Runs in the browser (and in Node
// for tests). Direct port of the original Python implementation.

export const GUARANTEED = 'guaranteed';
export const IN_CONTENTION = 'in_contention';
export const OUT = 'out';

const num = (x, dflt = 0) => {
  const v = parseFloat(x);
  return Number.isFinite(v) ? v : dflt;
};
const round6 = x => Math.round(x * 1e6) / 1e6;

export function scoringFrom(settings) {
  settings = settings || {};
  return {
    top: num(settings.points_per_top, 25),
    zone: num(settings.points_per_zone, 10),
    deduction: num(settings.fall_deduction, 0.1),
  };
}

export function ascentPoints(asc, scoring) {
  if (!asc) return 0;
  if (asc.points != null) return num(asc.points);
  // Fallback if API omits points: derive from top/zone + tries.
  if (asc.top) return scoring.top - scoring.deduction * ((asc.top_tries || 1) - 1);
  if (asc.zone) return scoring.zone - scoring.deduction * ((asc.zone_tries || 1) - 1);
  return 0;
}

export function hasResultData(asc) {
  return Boolean(asc && (asc.top || asc.zone || asc.top_tries || asc.zone_tries
    || num(asc.points) > 0));
}

export function ascentIsFinal(asc) {
  if (!asc) return false;
  if (asc.top) return true;
  // The scoring system pre-creates a row per boulder before the athlete climbs
  // it, sometimes already status 'locked'. A locked row with no top, no zone,
  // and no recorded attempts is such a placeholder, not a real 0-point result
  // (genuine zeros carry their attempt counts).
  return asc.status === 'locked' && hasResultData(asc);
}

export function ascentBestPoints(asc, scoring) {
  if (ascentIsFinal(asc)) return ascentPoints(asc, scoring);
  // Recorded attempts definitely happened, so they bound the best case; but
  // attempts after reaching the zone aren't visible until a top is recorded,
  // so this stays an upper bound — the safe direction for contention math.
  const knownTries = asc ? Math.max(asc.zone_tries || 0, asc.top_tries || 0) : 0;
  return scoring.top - scoring.deduction * knownTries;
}

export function athleteBounds(ascentsByRoute, routeIds, scoring, roundFinished) {
  let current = 0, best = 0, completed = 0;
  for (const rid of routeIds) {
    const asc = ascentsByRoute.get(rid);
    const pts = ascentPoints(asc, scoring);
    current += pts;
    if (roundFinished || ascentIsFinal(asc)) {
      best += pts;
      completed += 1;
    } else {
      best += ascentBestPoints(asc, scoring);
    }
  }
  return [round6(current), round6(best), completed];
}

// A tie is never decided here. Officials break ties by number of tries, which the
// live data doesn't fully show, so tied athletes stay undecided until the round ends.
const couldFinishAhead = (y, x) => y.best >= x.worst;
const surelyFinishesAhead = (y, x) => y.worst > x.best;

export function classify(athletes, cutoff) {
  for (const x of athletes) {
    let possiblyAhead = 0, surelyAhead = 0;
    for (const y of athletes) {
      if (y === x) continue;
      if (couldFinishAhead(y, x)) possiblyAhead += 1;
      if (surelyFinishesAhead(y, x)) surelyAhead += 1;
    }
    if (surelyAhead >= cutoff) x.status = OUT;
    else if (possiblyAhead < cutoff) x.status = GUARANTEED;
    else x.status = IN_CONTENTION;
  }
  return athletes;
}

// The groups athletes compete in, each with its own climbs. Most rounds have one
// group; big qualifications have two, and the top half of the places go to each.
export function groupsOf(roundData) {
  const groups = roundData.starting_groups?.length
    ? roundData.starting_groups
    : [{ name: null, routes: roundData.routes }];
  return groups.map(g => ({ name: g.name, routes: g.routes || [] }));
}

// cutoff is the number of athletes who advance from the whole round.
export function analyzeRound(roundData, cutoff) {
  const scoring = scoringFrom(roundData.points_per_boulder_settings);
  const groups = groupsOf(roundData);
  const placesPerGroup = Math.max(1, Math.floor(cutoff / groups.length));
  const roundFinished = roundData.status === 'finished';

  const startlist = new Map((roundData.startlist || []).map(e => [e.athlete_id, e]));
  const groupOf = entry => {
    if (groups.length === 1) return groups[0];
    const routeId = entry.ascents?.[0]?.route_id
      ?? startlist.get(entry.athlete_id)?.route_start_positions?.[0]?.route_id;
    return groups.find(g => g.name === entry.starting_group)
      ?? groups.find(g => g.routes.some(r => r.id === routeId));
  };

  const describe = (entry, group) => {
    const routeIds = group.routes.map(r => r.id);
    const ascents = new Map((entry.ascents || []).map(a => [a.route_id, a]));
    const [worst, best, completed] = athleteBounds(ascents, routeIds, scoring, roundFinished);
    // Running order: position on the first boulder.
    const positions = (startlist.get(entry.athlete_id)?.route_start_positions || [])
      .map(p => p.position).filter(p => p != null);
    return {
      athlete_id: entry.athlete_id,
      name: entry.name,
      country: entry.country,
      bib: entry.bib,
      group: group.name,
      rank: (groups.length > 1 ? entry.group_rank : entry.rank) ?? null,
      score: entry.score ?? null,
      worst, best, completed,
      total_boulders: routeIds.length,
      active: Boolean(entry.active),
      ascents: routeIds.map(rid => ascents.get(rid) ?? null),
      start_order: entry.start_order ?? (positions.length ? Math.min(...positions) : null),
    };
  };

  // Athletes on the startlist but not in the ranking yet still have every climb
  // ahead of them. Once the round is finished they did not start.
  const entries = [...(roundData.ranking || [])];
  if (!roundFinished) {
    const seen = new Set(entries.map(e => e.athlete_id));
    entries.push(...[...startlist.values()].filter(e => e.athlete_id != null && !seen.has(e.athlete_id)));
  }

  const byGroup = new Map(groups.map(g => [g, []]));
  for (const entry of entries) {
    const group = groupOf(entry);
    if (!group) throw new Error(`The results don't say which group ${entry.name} is in.`);
    byGroup.get(group).push(describe(entry, group));
  }

  // Sort: API rank first (it applies official tiebreaks, e.g. the invisible
  // score); athletes without a rank yet follow in running order.
  const big = 1e9;
  for (const athletes of byGroup.values()) {
    if (roundFinished) {
      // The official ranking has settled every tie.
      for (const a of athletes) a.status = a.rank != null && a.rank <= placesPerGroup ? GUARANTEED : OUT;
    } else {
      classify(athletes, placesPerGroup);
    }
    athletes.sort((a, b) =>
      (a.rank ?? big) - (b.rank ?? big) ||
      b.worst - a.worst ||
      (a.start_order ?? big) - (b.start_order ?? big) ||
      (a.name || '').localeCompare(b.name || ''));
  }
  return [...byGroup.values()].flat();
}

export function defaultCutoff(roundName) {
  const name = (roundName || '').toLowerCase();
  if (name.includes('qual')) return 24;
  if (name.includes('semi')) return 8;
  if (name.includes('final')) return 3; // podium
  return 8;
}

// The scoring rules here only describe bouldering. Lead and speed rounds use the
// same API but would produce confident nonsense, so refuse them.
export function assertSupported(data) {
  if (data.discipline && data.discipline.toLowerCase() !== 'boulder') {
    throw new Error(`This is a ${data.discipline.toLowerCase()} round. Only bouldering rounds are supported.`);
  }
  // Youth rounds name minors, so they are left out. "U19 Men" is the current
  // naming; "Youth A" and "Juniors" are older ones.
  if (/\bU-?\d{2}\b|youth|junior/i.test(`${data.category} ${data.event}`)) {
    throw new Error('This is a youth round. Only senior rounds are supported.');
  }
}

// fetchJson(path) must fetch an IFSC API path like
// "/category_rounds/10679/results" and return parsed JSON.
export async function loadRound(fetchJson, crId, cutoffOverride) {
  const data = await fetchJson(`/category_rounds/${crId}/results`);
  assertSupported(data);
  return describeRound(data, cutoffOverride);
}

// Everything the page needs to draw one round.
export function describeRound(data, cutoffOverride) {
  const roundName = data.round || '';
  const cutoff = cutoffOverride ? Number(cutoffOverride) : defaultCutoff(roundName);
  const groups = groupsOf(data);
  if (!groups.every(g => g.routes.length)) {
    throw new Error('The climbs for this round have not been listed yet.');
  }
  const athletes = analyzeRound(data, cutoff);
  return {
    event: data.event,
    category: data.category,
    round: roundName,
    status: data.status,
    status_as_of: data.status_as_of,
    cutoff,
    places_per_group: Math.max(1, Math.floor(cutoff / groups.length)),
    scoring: scoringFrom(data.points_per_boulder_settings),
    groups: groups.map(g => ({
      name: g.name,
      routes: g.routes.map(r => r.name),
      athletes: athletes.filter(a => a.group === g.name),
    })),
    athletes,
  };
}
