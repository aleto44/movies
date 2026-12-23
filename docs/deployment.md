# Deployment

On the author's server, `main` is what runs. A deploy script shared by all their apps (it lives on the server, not here)
checks GitHub every minute. When `main` has moved, it:

1. builds the commit into a new image while the old container keeps serving (`deploy/Dockerfile`: the build type-checks
   and runs the tests, so a broken commit never gets past this step);
2. copies the database;
3. installs `deploy/docker-compose.yml` and switches containers;
4. checks that the new version is healthy and that no data went missing. If not, the old version comes back by itself.

To run it on your own: `docker build -f deploy/Dockerfile -t movies:local .`, then `deploy/docker-compose.yml`.
`docker exec movies movies backup PATH` writes a consistent copy of the database.

Server-specific files live next to the compose file and never in the repo: `people.json` (seeds an empty database
only), `secrets/tmdb_key`,
`config.env` (e.g. `ROKU_HOST=...`), `data/` (the database) and `cache/` (posters).
