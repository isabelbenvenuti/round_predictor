# Round Predictor

**World Climbing Series: who's through, and who's out?** In a climbing competition,
only the top scorers reach the next round. The live results show scores so far,
but not what they mean. Round Predictor works out which athletes can no longer be
caught, which can no longer catch up, and which are still undecided.

**[Open it](https://round-predictor.isabelbenvenuti.workers.dev)**. It starts on a
replay of a real round, so there is something to see when no competition is on.

![A semi-final replay: four athletes are guaranteed to advance, six are undecided and fourteen can't advance](docs/screenshot.jpg)

## How it decides

Each athlete tries the same few climbs ("boulders"). Finishing one scores 25
points, reaching a marked hold partway scores 10, and each extra try costs 0.1.

For every athlete the app works out a **worst case** (the points they already
have) and a **best case** (finishing every remaining climb on the next try).
Then, if 8 athletes advance:

- **Guaranteed**: fewer than 8 others could still match or pass their worst case.
- **Can't advance**: at least 8 others are certain to finish above their best case.
- **Undecided**: anything else.

It gives three answers rather than a percentage, because it only says what the
scores can prove. When in doubt, it waits: a late answer is a small annoyance, but
a wrong one ends trust in the tool.

- **Ties** at the cutoff stay undecided until the round ends. Officials break them
  by number of tries, which the live data doesn't fully show.
- **Two-group rounds**: big qualifications split athletes into two groups on
  different climbs. Each group is worked out separately, with half the places.
- **Senior bouldering only**: lead and speed rounds are scored differently, and
  youth rounds name minors. Both get a clear message instead of a result.

## Testing against real results

`replay_check.mjs` replays a finished round moment by moment and compares every
call with who actually advanced.

Run on 48 senior rounds from 12 competitions in 2026, it matched the final result
every time, and none of about 174,000 "guaranteed" and "can't advance" calls along
the way was wrong. (Each athlete is counted at each moment.) Testing that widely
also exposed two bugs that a single test round had missed: two-group rounds were
misread, and an outdated tiebreak rule was used.

In two of those rounds, the official list of who advanced had the wrong ID for one
athlete. The semi-final results show that athlete did advance, so the ID was
corrected in the test data.

These checks all use finished rounds. The archive keeps only the last update for
each climb, so a replay is close to a live round but not identical.

```bash
npm test    # logic tests, plus a replay of the sample round
```

To check another finished round, use its number from the results site and how many
athletes advanced:

```bash
curl -H "Referer: https://ifsc.results.info/" \
  https://ifsc.results.info/api/v1/category_rounds/10665/results -o round.json
node replay_check.mjs round.json 8
```

## Run it

You need Python 3. There is nothing to install.

```bash
python3 server.py
```

Open <http://localhost:8823>. To follow another round, open "Follow another
competition" and paste a link from [ifsc.results.info](https://ifsc.results.info),
such as `https://ifsc.results.info/event/1482/cr/10679`. While a round is running,
the page updates every 15 seconds.

## How it's built

Plain JavaScript in the browser, with no framework or build step.

| File | What it does |
| --- | --- |
| `static/app.js` | All the prediction logic |
| `static/index.html` | The page |
| `static/replay.js`, `static/sample-round.json` | The sample replay |
| `worker.js`, `wrangler.toml` | Cloudflare Worker that serves the page and fetches results, because the results site needs a header browsers can't send |
| `server.py` | Does the same job on your own computer |

To publish your own copy, run `npx wrangler login` and then `npx wrangler deploy`.

Results come from the public World Climbing (formerly IFSC) results site. This
project is not affiliated with them.
