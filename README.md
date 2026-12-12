# NER Logix AI

AI-Based Smart Logistics and Accessibility Intelligence Platform for North Eastern Region of India.

The explorer reads state and district boundaries, OpenStreetMap road tiles and driving routes from the Spring Boot API. The API uses PostGIS as its source of truth. The map includes feature selection, state search, zoom, fullscreen, a scale bar, coordinates, layer controls and a feature inspector.

## Run locally

Install Docker with Compose and start its engine. From this directory, run:

```powershell
docker compose up --build -d
docker compose logs api
docker compose run --rm ingest
Get-Content -Raw data/processed/states.sql | docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U nerlogix -d nerlogix
docker compose run --rm --build network all
```

Wait for the API startup message in the logs before importing. For Bash, replace `Get-Content -Raw` with `cat`. The network job downloads roughly 111 MiB of source data on the first run. It reuses verified files in `data/raw` and resumes an interrupted road download when the server accepts byte ranges. Pass `districts` or `roads` in place of `all` to import them independently.

Open http://localhost:8080. Toggle boundaries and roads under **Map layers**. Search by state or district, or click a district to inspect it. Zoom to level 11 to show local streets. In **Route planner**, try the Guwahati route, pick two points on the map, or enter coordinates. Compare, reverse, share, or export a route as GeoJSON. Results show modeled travel time, distance and snap offsets. [Data provenance and licenses](DATA_SOURCES.md)

Select a district to open **Access**. PostGIS measures the mapped driving network inside the district boundary and shows road length per 100 km² plus a breakdown by road class. Pin a district as a reference, then select another to compare their road densities. This is a measure of mapped road supply. Travel time to facilities and population access require additional data.

## Operations workspace

The workspace links to Overview, Smart routes, Dispatch, Orders, Accessibility, Fleet & warehouses, Analytics, Administration, and Sign in. General map and routing tools can be used without an account. Self-registration creates a Citizen account. Higher roles can only be granted by an administrator. An operator with trusted database access must confirm the account owner and grant the first administrator role through the database. No default administrator credentials are included.

Dispatch records support severity ordering, acknowledgement, a named assignment, and resolution. Orders and assets have role-scoped records and activity timelines. Road reports are entered by staff. Route simulation excludes the nearest mapped road segment for one calculation without publishing a road closure. Analytics uses recorded activity and exports CSV. The accessibility screen measures mapped road supply and compares districts.

## Public preview

For an HTTPS backend that stays online independently of your PC, use the [cloud Docker deployment](deploy/CLOUD.md).
For a free service with idle sleep, see the [Render and Neon setup](deploy/FREE.md).

To share the local app over HTTPS, run a Cloudflare Quick Tunnel on the Compose network:

```shell
docker run -d --name ner-logix-ai-public --network ner-logix-ai_default cloudflare/cloudflared:latest tunnel --no-autoupdate --protocol http2 --url http://web:80
docker logs ner-logix-ai-public
```

The URL is temporary and serves the web container. Keep Docker Desktop and the tunnel running while sharing it. To deploy the frontend on Vercel, use the `frontend` directory as the project root, choose Vite, build with `npm run build`, and serve `dist`. Configure an [external rewrite](https://vercel.com/docs/routing/rewrites) from `/api/:path*` to `https://YOUR-API-HOST/api/:path*` so routing and map layers reach the same backend. Use a stable HTTPS API hostname for a permanent deployment.

## Verify

```powershell
docker compose config --quiet
(Invoke-RestMethod http://localhost:8080/api/states).features.Count
(Invoke-RestMethod http://localhost:8080/api/districts).features.Count
Invoke-RestMethod http://localhost:8080/api/datasets
$request = @{
    origin = @{longitude = 91.745; latitude = 26.168}
    destination = @{longitude = 91.758; latitude = 26.180}
    preference = 'DISTANCE'
} | ConvertTo-Json
Invoke-RestMethod http://localhost:8080/api/routes -Method Post -ContentType application/json -Body $request
```

Expect eight state features, 119 district features across all eight states, and catalog entries for states, districts and roads. The network job replaces the selected datasets and their catalog entries in one transaction. Use the exact source and attribution in [DATA_SOURCES.md](DATA_SOURCES.md).

## Routing method

The importer joins eligible OSM ways at shared node IDs, preserving grade separation where OSM uses separate nodes. It breaks segments at junctions and along long ways, respects tagged one-way direction and excludes known restricted ways and blocked barriers. Roads are served as vector tiles from a spatial index.

The API snaps endpoints to the nearest graph nodes within 2.5 km, runs Java Dijkstra using distance or modeled segment time, and assembles coordinates in travel order. The shortest-path search uses a binary priority queue, with worst-case time `O((V + E) log E)` and additional space `O(V + E)`. Travel estimates use conservative class speeds and lower numeric OSM speed limits where available.

Coverage follows the regional extract and selected driving classes. The model covers passenger-car planning and omits turn-restriction relations, conditional rules, ferries, and live traffic or closures. Snap offsets are reported separately from the driving distance.

