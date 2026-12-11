"""Import geoBoundaries ADM2 and a directed OSM driving graph into PostGIS."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from math import asin, cos, radians, sin, sqrt
from pathlib import Path
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import osmium
import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
DISTRICT_URL = (
    "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/v6.0.0/"
    "releaseData/gbOpen/IND/ADM2/geoBoundaries-IND-ADM2_simplified.geojson"
)
DISTRICT_HASH = "11da420eb8ce161fe4abd8c4aaa47651179e1782da0595257e9120bf13f1bb46"
ROAD_URL = (
    "https://download.geofabrik.de/asia/india/north-eastern-zone/"
    "north-eastern-zone-261101.osm.pbf"
)
ROAD_MD5 = "354a6200b644faee2ffc4c2cd39252de"
SPEEDS = {
    "motorway": 80, "trunk": 65, "primary": 55, "secondary": 45,
    "tertiary": 35, "unclassified": 25, "residential": 25, "living_street": 10,
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(path, url, limit, expected_size=None):
    if path.is_file():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".part")
    offset = temporary.stat().st_size if temporary.exists() and expected_size else 0
    if expected_size and offset == expected_size:
        temporary.replace(path)
        return path
    if expected_size and offset > expected_size:
        raise ValueError(f"Unexpected file size for {temporary.name}")
    request = Request(url, headers={"Range": f"bytes={offset}-"} if offset else {})
    print(f"Downloading {path.name}" + (f" from byte {offset}" if offset else ""), flush=True)
    try:
        response = urlopen(request, timeout=90)
    except HTTPError as exc:
        raise RuntimeError(f"Could not download {path.name}: HTTP {exc.code}") from exc
    with response as source:
        if source.status == 206:
            content_range = source.headers.get("Content-Range", "")
            if not content_range.startswith(f"bytes {offset}-"):
                raise ValueError(f"Unexpected Content-Range: {content_range}")
        else:
            offset = 0
        with temporary.open("ab" if offset else "wb") as output:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                if output.tell() + len(block) > limit:
                    raise ValueError(f"Download exceeds configured size limit: {url}")
                output.write(block)
    if expected_size and temporary.stat().st_size != expected_size:
        raise ValueError(f"Incomplete {path.name}. Run the import again to resume the download.")
    temporary.replace(path)
    return path


def manifest(path, **fields):
    return {
        **fields,
        "sha256": sha256(path),
        "downloadDate": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
        "processingDate": datetime.now(timezone.utc).isoformat(),
    }


def save_manifest(cur, dataset):
    cur.execute("""
        INSERT INTO dataset_metadata (id, manifest) VALUES (%s, %s)
        ON CONFLICT (id) DO UPDATE SET manifest = EXCLUDED.manifest
        """, (dataset["datasetId"], Jsonb(dataset)))


def import_districts(cur, path):
    if sha256(path) != DISTRICT_HASH:
        raise ValueError("District extract does not match the published checksum")
    collection = json.loads(path.read_bytes())
    if collection.get("type") != "FeatureCollection" or "crs" in collection:
        raise ValueError("Expected a district GeoJSON FeatureCollection in WGS84")
    cur.execute("CREATE TEMP TABLE raw_districts (id text PRIMARY KEY, name text, geom text) ON COMMIT DROP")
    with cur.copy("COPY raw_districts FROM STDIN") as copy:
        for feature in collection["features"]:
            props = feature["properties"]
            copy.write_row((props["shapeID"], props["shapeName"], json.dumps(feature["geometry"])))
    cur.execute("DELETE FROM districts")
    cur.execute("""
        WITH cleaned AS MATERIALIZED (
            SELECT id, name, ST_Multi(ST_CollectionExtract(
                ST_MakeValid(ST_Force2D(ST_GeomFromGeoJSON(geom))), 3)) AS geom
            FROM raw_districts
        )
        INSERT INTO districts (id, name, state_id, geom)
        SELECT d.id, d.name, parent.id, d.geom
        FROM cleaned d
        CROSS JOIN LATERAL (
            SELECT s.id FROM states s
            WHERE ST_Intersects(s.geom, d.geom)
              AND ST_Area(ST_Intersection(s.geom, d.geom)::geography)
                  > ST_Area(d.geom::geography) * 0.5
            ORDER BY ST_Area(ST_Intersection(s.geom, d.geom)::geography) DESC, s.id
            LIMIT 1
        ) parent
        WHERE NOT ST_IsEmpty(d.geom)
        """)
    count = cur.rowcount
    cur.execute("SELECT count(DISTINCT state_id) FROM districts")
    if cur.fetchone()[0] != 8:
        raise ValueError("District assignment did not cover all eight states. Import ADM1 first.")
    save_manifest(cur, manifest(path, datasetId="IND-ADM2-76128533",
        datasetName="Northeast India district boundaries",
        provider="geoBoundaries / Pathways Data Pvt. Ltd. / Local Government Directory",
        sourceUrl=DISTRICT_URL, license="ODbL 1.0",
        licenseUrl="https://opendatacommons.org/licenses/odbl/1-0/",
        referenceYear=2021, recordCount=count, version="v6.0.0",
        validationStatus="Spatially assigned and validated in PostGIS",
        limitations="Historical 2021 boundaries. Districts were assigned where over half the polygon overlaps a regional state."))
    print(f"Prepared {count} district boundaries.")


def driving_policy(tags):
    highway = tags.get("highway", "")
    base = highway.removesuffix("_link")
    if base not in SPEEDS:
        return None
    access = tags.get("motorcar") or tags.get("motor_vehicle") or tags.get("vehicle") or tags.get("access")
    if access and access not in {"yes", "permissive", "designated", "official"}:
        return None
    if tags.get("area") == "yes":
        return None
    oneway = tags.get("oneway:motorcar") or tags.get("oneway:motor_vehicle") or tags.get("oneway")
    if oneway is None and (tags.get("junction") in {"roundabout", "circular"} or highway == "motorway"):
        oneway = "yes"
    if oneway in {"reversible", "alternating"}:
        return None
    default = SPEEDS[base]
    tagged_speed = re.fullmatch(r"(\d{1,3})(?:\s*(km/h|mph))?", tags.get("maxspeed", "").strip())
    if tagged_speed:
        multiplier = 1.609344 if tagged_speed[2] == "mph" else 1
        default = min(default, round(int(tagged_speed[1]) * multiplier))
    if default <= 0:
        return None
    return highway, default, oneway != "-1", oneway not in {"yes", "1", "true"}


def meters(a, b):
    lon1, lat1, lon2, lat2 = map(radians, (*a, *b))
    distance = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 12_742_000 * asin(min(1, sqrt(distance)))


class Junctions(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.uses = Counter()
        self.barriers = set()

    def node(self, node):
        if node.tags.get("barrier") in {"bollard", "block", "jersey_barrier", "gate", "lift_gate", "chain"}:
            access = node.tags.get("motorcar") or node.tags.get("motor_vehicle") or node.tags.get("access")
            if access not in {"yes", "permissive", "designated", "official"}:
                self.barriers.add(node.id)

    def way(self, way):
        if driving_policy(way.tags):
            self.uses.update(node.ref for node in way.nodes)


class Segments(osmium.SimpleHandler):
    def __init__(self, junctions, emit):
        super().__init__()
        self.junctions = junctions
        self.emit = emit
        self.ways = 0
        self.count = 0
        self.missing = 0

    def way(self, way):
        policy = driving_policy(way.tags)
        if policy is None:
            return
        self.ways += 1
        points = []
        length = 0.0
        for index, node in enumerate(way.nodes):
            if not node.location.valid():
                self.missing += 1
                points = []
                length = 0.0
                continue
            coordinate = (node.lon, node.lat)
            if points:
                length += meters(points[-1][1], coordinate)
            points.append((node.ref, coordinate))
            end = (index == len(way.nodes) - 1 or self.junctions.uses[node.ref] > 1
                   or node.ref in self.junctions.barriers or length >= 650)
            if end:
                if len(points) > 1 and length > 0:
                    first, last = points[0][0], points[-1][0]
                    # Give each incident segment its own endpoint at blocked barriers.
                    first = None if first in self.junctions.barriers else first
                    last = None if last in self.junctions.barriers else last
                    coordinates = [point for _, point in points]
                    self.count += 1
                    self.emit(way.id, first, last, *policy, way.tags.get("name", ""),
                              length, coordinates, self.count)
                points = points[-1:]
                length = 0.0


def scan_roads(path, emit):
    junctions = Junctions()
    junctions.apply_file(str(path))
    segments = Segments(junctions, emit)
    segments.apply_file(str(path), locations=True, idx="flex_mem")
    if segments.count == 0:
        raise ValueError("No usable OSM road segments found")
    return segments


def import_roads(cur, path):
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, lambda: hashlib.md5(usedforsecurity=False)).hexdigest()
    if digest != ROAD_MD5:
        raise ValueError("Road extract does not match the published Geofabrik checksum")
    cur.execute("""
        CREATE TEMP TABLE raw_roads (way bigint, source bigint, target bigint, highway text,
            name text, speed smallint, fw boolean, bw boolean, meters real, wkt text)
        ON COMMIT DROP
        """)
    with cur.copy("COPY raw_roads FROM STDIN") as copy:
        def emit(way, source, target, highway, speed, fw, bw, name, length, coordinates, seq):
            wkt = "LINESTRING(" + ",".join(f"{x} {y}" for x, y in coordinates) + ")"
            copy.write_row((way, source or -2 * seq, target or -2 * seq - 1,
                            highway, name, speed, fw, bw, length, wkt))
        summary = scan_roads(path, emit)
    cur.execute("DELETE FROM road_segments")
    cur.execute("DELETE FROM road_nodes")
    cur.execute("""
        CREATE TEMP TABLE new_roads ON COMMIT DROP AS
        SELECT way, source, target, highway, name, speed, fw, bw, meters,
            ST_GeomFromText(wkt, 4326) AS geom FROM raw_roads
        """)
    cur.execute("""
        INSERT INTO road_nodes (id, geom)
        SELECT DISTINCT ON (id) id, geom FROM (
            SELECT source AS id, ST_StartPoint(geom) AS geom FROM new_roads
            UNION ALL SELECT target, ST_EndPoint(geom) FROM new_roads
        ) endpoints ORDER BY id
        """)
    cur.execute("""
        INSERT INTO road_segments (osm_way_id, source, target, highway, name, speed_kph,
            forward_allowed, reverse_allowed, meters, geom)
        SELECT way, source, target, highway, name, speed, fw, bw, meters, geom FROM new_roads
        """)
    save_manifest(cur, manifest(path, datasetId="osm-northeast-roads",
        datasetName="OpenStreetMap driving network", provider="OpenStreetMap contributors / Geofabrik",
        sourceUrl=ROAD_URL, license="ODbL 1.0",
        licenseUrl="https://www.openstreetmap.org/copyright",
        referenceYear=2026, recordCount=summary.count, version="2026-11-01",
        validationStatus=f"{summary.ways} accepted ways, {summary.missing} missing node positions",
        limitations="Geofabrik North-Eastern Zone extract. Modeled speeds. No turn relations, live conditions or conditional restrictions."))
    print(f"Prepared {summary.count} directed-network road segments.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", choices=["districts", "roads", "all"])
    args = parser.parse_args()
    raw = ROOT / "data" / "raw"
    jobs = []
    if args.dataset in {"districts", "all"}:
        jobs.append((import_districts, fetch(raw / "india-adm2.geojson", DISTRICT_URL, 16 * 1024**2)))
    if args.dataset in {"roads", "all"}:
        jobs.append((import_roads, fetch(raw / "northeast-261101.osm.pbf", ROAD_URL,
                                        109_879_639, expected_size=109_879_639)))
    with psycopg.connect() as connection, connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(9240121)")
        for job, path in jobs:
            job(cursor, path)


if __name__ == "__main__":
    main()
