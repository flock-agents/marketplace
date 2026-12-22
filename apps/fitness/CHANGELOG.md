# Changelog

## 1.1.4
- Release of the betas below as a plain version.

## 1.1.4-beta.1

- **Pace check, morning plan and weekly review:** the coach decides whether, what and how to tell the person, from the facts it reads. It is no longer told to send a message each time, and may stay quiet. The day plan and the planned meals are set in the app as before.

## 1.1.3

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

- A meal line written with a long dash still reads as its meal (the dash is matched by code, not written in it).

- The shared workout and meal plans and the Zepp sync alert read without long dashes: "Goblet squat: 3x12", "Besan chilla + curd (330 kcal · …)" and "Zepp sync failed. Sign in to Zepp again, …".

- Not customizable: every copy runs exactly this code, so updates always apply in full. Its title, labels, settings, routines and data stay yours.
- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.
- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.
- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.
- History's nutrients are a list: each nutrient with its daily average at the right, under the same Headline, Macros, Vitamins and Minerals tabs. It was a two-column table.
- Past days stays a read-only table. With Flock's newer component library it is a table on phones too: it scrolls sideways with the day column pinned, instead of turning into cards.
- For a customized copy: in `src/pages/NutrientsBlock.tsx` replace the `Table` with `<RowList rows={rows} title={(r) => r.label} trailing={(r) => <span className="db-per-day">…</span>} />` and add `.db-per-day` to `src/App.css`. Any `phone: "hide"` goes.

## 1.1.2-beta.2

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.
- Tests no longer use the old "blocked" schema state.

## 1.1.2-beta.1

- The Sync button follows a sync as it happens: the app tells the page when a sync starts, as each tracker finishes and when it ends, instead of the page asking every 5 seconds. An hourly sync that starts while the page is open shows nothing on the button; the page just refreshes.
- A sync started from the button keeps running to the end even if Flock would otherwise rest the app.
- Needs Flock 0.32.0-beta.1 or later.

## 1.1.1

- The app's title reads the `title.overview` label, so it follows the app's own name (`titleFromName`) or a renamed title; until the app info loads it is the app's name, as before.
- `catalog.json` is regenerated (it still said 1.0.3), and the app ships `e2e-rows.json`, the rows Flock's end-to-end template flow builds it with.
- The know-how, the Eaten estimate and the pace-check wake call the app with the api tool (method, path `/a/<app id>/api/...`, a JSON body), not curl to `$FLOCK_API_URL` with `$FLOCK_AUTH_TOKEN`, which Flock refuses. ARCHITECTURE.md says agents write with their api tool. Needs Flock 0.24.0.

## 1.1.0

- The app carries its own know-how: `skills/fitness/instructions.md`, published as the `fitness` skill (`publishedSkills`). It holds how to call the app (readings and their labels, meals in one call, workouts, the plan and meal-plan PUTs, water, goals in focus, trackers and the pace check, first-run settings, "log food first"), moved word for word from the Fitness Coach template's SOUL. A Flock that delivers app know-how gives it to whichever agent drives the app.
- The Morning plan and Weekly summary prompts no longer repeat where the app's API is; they point at the know-how for `<app>`.

## 1.0.6

- Needs Flock 0.22.1 (the kit's `useChat`). While the app is idle its chat stays the usual side chat (a sheet on a phone); Tell the coach about you opens it and sends the setup ask, instead of switching to a full-page Chat tab.
- `flock.marketplace.json` carries the app's version again (it had stayed at 1.0.3).

## 1.0.5

- Connect Zepp asks the coach instead of opening Flock's connector page: an account added there was not given to the coach, so the app could not read it. The coach asks the owner in Flock for this person's own account (`connect-tracker` intent), at most once every 3 minutes, and the button says where to approve it.

## 1.0.4

- The History page's event actions use the kit's `Row` instead of an inline style, so the app passes Flock's layout check unchanged and an installed copy is no longer edited (and flagged customized) to fix it.

## 1.0.3

- Does nothing until it knows who it is for (`person` and `timezone`): no tracker sync, no coach wakes, so no model runs. Until then the app shows that it is idle, with a button that opens the coach's chat to tell it who the dashboard is for; the coach saves both.
- The daily plan and weekly summary are now app routines (`daily-plan`, `weekly-review`) that wake the coach only once the app is set up. They replace `morning-plan` and `weekly-summary`, which an update removes; same times and prompts.

## 1.0.1

- With no tracker connected, the Sync button becomes Connect Zepp and opens Flock's Zepp page. A tracker that fails says "Zepp couldn't sync. Check the connection" with a link, instead of the connector's raw error.

## 1.0.0

- First release, generalised from a hand-built coach dashboard. Person, time zone and exercise note are settings, so nothing about one person is in the code.
- Trackers are optional adapters (Zepp first), run by the `tracker-sync` routine and the Sync button; each adapter runs on its own. Goals show only when their metrics have data, so the app also works with no tracker.
- Routines that wake the paired coach: Morning plan (07:00 daily) and Weekly summary (Sunday 19:00). Their times run on the Flock's clock.
- The Morning plan picks exercises for the person and adds new ones to the library with a GIF it finds on the web: `POST /api/exercises {name, notes?, gifUrl?}`. The app downloads the picture (http(s), GIF/WebP/MP4, up to 10 MB) into its data folder. Plan items link to exercises by slug, and the owner can remove an added exercise.
- A fresh install starts empty, with no sample rows.
- Needs Flock 0.22.0 (`connectors.list()`, optional connectors).
