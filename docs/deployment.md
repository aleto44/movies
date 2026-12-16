# Deployment

On the author's server, `main` is what runs: a timer (`deploy/systemd/movies-deploy.timer`) runs
`movies-deploy auto` (`deploy/auto-deploy.sh`) every minute. When `main` has moved it:

1. builds the commit into a new image while the old container keeps serving (`deploy/Dockerfile`: the build
   type-checks and runs the tests, so a broken commit never gets past this step);
2. installs `deploy/docker-compose.yml` and `deploy/snapshot.conf`, swaps containers and waits for the health check;
3. goes back to the previous image if the new one isn't healthy, and records the failure in `state/failed`;
4. installs updated copies of itself, its systemd units and the `movies` / `movies-import-from-ha` helpers.

`movies-deploy now | status | rollback | hold [why] | release`.

Server-specific files live next to the compose file and never in the repo: `people.json` (seeds an empty database
only), `secrets/tmdb_key`,
`config.env` (e.g. `ROKU_HOST=...`), `data/` (the database) and `cache/` (posters).
