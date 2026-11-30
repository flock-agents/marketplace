# Search eval

Ten trip briefs (`briefs/`), a recorded candidate set per brief (`candidates/`), and the owner's picks (`labels.json`).
The eval runs the app's own filters, finalist selection and ranking over the recorded candidates and asks one question:
would a stay the owner would book be in the top five shown?

Only stays are scored. The four Indian trips from Bengaluru (Goa, Jaipur, Delhi, Udaipur) also carry flight fields,
but the eval does not rank or score travel.

## Where things stand

- Only `munnar-family-4` has candidates: a real Parallel hotels answer recorded through Flock on 2026-11-24 (40 stays,
  tiers, seller offers and listing photos, no numbers), mapped through the adapter. That search was for 12 -> 14 Dec with
  one child, not the brief's dates and family; the file's `notes` say how that skews the prices. Its label is `builder`
  (three names picked from the recorded set), for the smoke run only; the owner relabels it.
- The other nine briefs have no candidates and no labels. The run lists them as `no candidates recorded; awaiting owner labels`
  and skips them. They do not count toward the total.

## Run it

    cd apps/trip-planner
    bun evals/run.ts                  # every brief, offline
    bun evals/run.ts munnar-family-4  # one brief

Offline makes no API calls and no agent look at seller pages: filters, then the top 15 finalists (rating or tier,
then cheapest), then the ranking with the code fallback (no model). Output, one line per brief, then the total:

    munnar-family-4  hit  2/3 in top 5
    hits 1/1 labelled

## Record a brief (needs a live search)

With an installed trip app on a Flock that has search:

    export FLOCK_API_URL=...   # the Flock server, e.g. http://localhost:35626
    export FLOCK_APP_TOKEN=... # the installed trip app's token (never commit or print it)
    export FLOCK_APP_ID=...    # the installed app's id
    bun evals/run.ts --record goa-couple-peak

This calls platform search hotels for the brief, maps the answer through `server/search/sdk-adapter.ts`, and writes
`candidates/<brief>.json`. Search gives tiers and seller offers, not numbers; add the numeric ratings, reviews and
photos the site jobs found from that run's `candidates` table into the same file's `items` if you want the eval to see them.
Without the three variables the command stops with a message and changes nothing.

## Label a brief (the owner)

1. Open `candidates/<brief>.json` and read the stays.
2. Copy the names you would actually book (about three) into `would_book` for that brief in `labels.json`.
3. Set `labelled_by` to `"owner"` and `at` to the date (`YYYY-MM-DD`).

Names match loosely ("The Tea Valley Resort" is "Tea Valley"). Nobody but the owner fills `owner` labels.

## Run live

    bun evals/run.ts --live [brief...]

The same run, but the ranking asks the model (`platform.model.json` through `FLOCK_API_URL` with `FLOCK_APP_TOKEN`
and `FLOCK_APP_ID`) to judge the photos (Parallel's and any the site jobs found) and recent reviews. Needs the three variables above; without them it stops with a message.
Note the live run sends no look-closer results either: it only has what the candidates file holds.
