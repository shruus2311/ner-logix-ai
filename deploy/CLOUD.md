# Cloud Docker deployment

Run the API and PostGIS on a cloud Docker host. Keep the frontend on Vercel and send its same-origin API requests to the cloud host over HTTPS.

Use a public DNS hostname that points to the cloud server. Allow inbound TCP 80 and 443 for Caddy and preserve the server's existing SSH access. The Compose volume keeps PostGIS data across container replacements. Ports 5432 and 8080 on the database and API containers remain private to Compose.

## Start the stack

From the repository root on the cloud host, set `API_HOSTNAME` and a unique `POSTGRES_PASSWORD` in a private `.env` file. Set these values before creating the database volume. Start with a fresh volume for the first deployment.

```sh
docker compose -f compose.yaml -f compose.cloud.yaml config --quiet
docker compose -f compose.yaml -f compose.cloud.yaml up -d --build
docker compose logs api
```

Wait for Flyway to finish before restoring the data.

## Restore the verified dataset

Transfer the prepared custom-format seed archive to the cloud host over SSH. Verify its checksum against the local export. Restore into the empty app tables after Flyway has created them. The archive contains only public project data and its provenance.

```sh
docker compose exec -T db pg_restore -U nerlogix -d nerlogix \
  --data-only --no-owner --no-privileges --single-transaction --exit-on-error \
  < ner-cloud-seed.dump

docker compose exec -T db psql -U nerlogix -d nerlogix -c \
  'SELECT (SELECT count(*) FROM states) AS states,
          (SELECT count(*) FROM districts) AS districts,
          (SELECT count(*) FROM road_segments) AS road_segments;'
```

For the November 2026 snapshot, expect 8 states, 119 districts, and 601,311 road segments. Treat the seed restore as a one-time operation on an empty database. The source import in the root README can rebuild the same dataset without the seed archive.

## Switch Vercel

Check the cloud HTTPS origin first. Verify `/api/states`, `/api/districts`, `/api/datasets`, a nonempty tile at `/api/roads/12/3091/1739.mvt`, and a Guwahati route using each preference. Replace the existing external Vercel rewrite destination with `https://API_HOSTNAME/api/:path*`, keeping the source `/api/:path*`.

Redeploy to the existing production alias. Repeat the browser and API checks through that alias before stopping the original tunnel.
