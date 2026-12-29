# Movies

A small self-hosted app for a household's movies and shows: a shared **Together** watchlist plus one list per person,
watch dates and per-person ratings, comments, where each title streams, holiday traditions (Christmas and Halloween
lists that track every year's watches), stats per person and side-by-side comparisons, and **Discover**, a picker that
learns your taste to help you fill in every movie and show you've already seen.

Built for a closed network: there are no accounts or passwords. Who's who comes from
[Tailscale](https://tailscale.com/kb/1312/serve) (`tailscale serve` adds the signed-in user's login to each request).
A phone the app hasn't met picks its name (or adds itself) once. Any number of people, managed in Settings.

## What's in it

The top bar has the everyday lists (Movies, Shows, and Christmas or Halloween in season); a sidebar (a drawer on
phones, foldable on wide screens) has everything, including Discover, People and Settings. Pages have addresses
(`#/movies`, `#/discover/shows`, …) so the back button works.

- **Movies**, **Shows**, **Christmas** and **Halloween**: Together and each person's list, "Pick for
  us", "I've seen it too", recommending to someone (they get a notification), show seasons and progress, comments,
  undo for everything, live updates on every open phone.
- **Discover**, for movies and for shows: batches of 20 posters chosen for you. Tap what you've seen (it goes straight
  onto your list as watched; a show as finished, or "up to season N" if you're partway: those seasons go in its log and it shows as watching) and rate it; the rest won't come back. ← Back (and Older/Newer) goes through earlier batches to fix a slip. Press and hold one (or right-click it) to put it on your watchlist or Together's instead. The picks start with well-known movies and mix in more niche ones that fit your taste
  (genres, decades, languages, TMDB recommendations of what you've rated highly). See `src/discover.ts`.
- **People**: each person's profile (ratings, genres, decades, directors, actors, favourites, how they compare with
  TMDB users) and a comparison of any two people, for everything or just movies or just shows (taste match, shared favourites and disagreements, each expandable to every title both have rated, loading as you scroll; who recommends better).
- **Settings**: add someone, rename, recolour, link their phone's Tailscale login, remove (someone with history is
  hidden, not deleted, and can be brought back); your streaming services; this phone's notifications.
- Phone notifications (Web Push) for recommendations, comments and "you both want this". On an iPhone, add the app to
  the Home Screen first.
- Where to stream in the US (JustWatch data via TMDB) filtered to your services, and tapping a service's logo opens
  its app on a Roku TV on the same network (optional, `ROKU_HOST`).

## Running it

Node 24 (TypeScript runs directly), SQLite (`node:sqlite`), one dependency (`web-push`). The page is plain JavaScript
custom elements with no build step.

```bash
npm ci
mkdir -p data cache secrets && echo "$TMDB_KEY" > secrets/tmdb_key   # a TMDB API key or read access token
cp deploy/people.example.json people.json                           # optional: who's who to start with
MOVIES_DATA=./data MOVIES_CACHE=./cache TMDB_KEY_FILE=./secrets/tmdb_key MOVIES_PEOPLE=./people.json \
  node src/main.ts serve --port 8795
tailscale serve --bg --https=1443 http://127.0.0.1:8795
```

Or with Docker: `deploy/docker-compose.yml` and `deploy/Dockerfile` (the build type-checks and runs the tests).
How the author's server deploys it on every push to `main`: `docs/deployment.md`.

`people.json` (`[{ "name": "...", "login": "tailscale-login@example.com", "color": "#38bdf8" }]`) only seeds an empty
database; after that people are managed in Settings. Without it, the first phone to open the app adds itself. Opened
without a Tailscale identity (e.g. on `127.0.0.1`), the app asks "who's this?" once per browser.

## Commands

`node src/main.ts <command>` (in the container: `movies <command>`):

- `serve --port N`
- `backup PATH`: a consistent copy of the database while it runs.
- `people`: who it knows (Settings in the app manages them).
- `refresh-details`: fetch TMDB details again for every title.
- `import-ha FILE`: replace every list with an export of a Home Assistant "watchlist" dashboard (its to-do lists as JSON).
- `import-picker FILE NAME`: bring one person's answers over from the earlier stand-alone picker's SQLite file.

## Data

One SQLite file, normalized; `src/db.ts` has the schema with a comment on every table. Titles (with genres, credits,
streaming providers) are shared; entries put a title on Together or a person's list; watches, ratings (per person),
finished seasons and comments hang off entries; Discover keeps a TMDB candidate cache and each person's batches and
answers, separately for movies and shows. New seasons: each show on a list is looked up about once a week
(`checkSeasons` in `src/tmdb.ts`; only seasons that have started count). A finished show remembers how many it had
(`entry.whole_seasons`), so a new one puts it under "New season out" instead of saying we've seen it. The rules (one entry per person per title, merging into Together, "My list" never taking a title off anyone else's, "just me", holiday lists) live in
`src/ops.ts`, each change one transaction with an undo token.

## Tests

`npm test` (Node's test runner), `npm run typecheck`.

Posters and data come from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or
certified by TMDB. Where-to-watch data is from JustWatch, via TMDB.

MIT licensed.
