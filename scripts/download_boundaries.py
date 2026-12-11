"""Fetch and validate the eight-state geometry snapshot, then emit a PostGIS import."""
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = "v6.0.0"
URL = (f"https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/{SNAPSHOT}"
       "/releaseData/gbOpen/IND/ADM1/geoBoundaries-IND-ADM1_simplified.geojson")
SHA256 = "c92924b9818cbd8bb65f2951e00ea40e4bb01a41feaefb2fa3f6af06a7d3294e"
NAMES = {
    "IN-AR": "Arunachal Pradesh",
    "IN-AS": "Assam",
    "IN-MN": "Manipur",
    "IN-ML": "Meghalaya",
    "IN-MZ": "Mizoram",
    "IN-NL": "Nagaland",
    "IN-SK": "Sikkim",
    "IN-TR": "Tripura",
}
MAX_BYTES = 64 * 1024 * 1024


def read_snapshot(path):
    if path.is_file():
        with path.open("rb") as cached:
            payload = cached.read(MAX_BYTES + 1)
    else:
        with urlopen(URL, timeout=60) as response:
            payload = response.read(MAX_BYTES + 1)
    if len(payload) > MAX_BYTES:
        raise ValueError("Snapshot exceeds the import size limit")
    if hashlib.sha256(payload).hexdigest() != SHA256:
        raise ValueError("Snapshot does not match the published checksum")
    return payload


def select_states(collection):
    if collection["type"] != "FeatureCollection" or "crs" in collection:
        raise ValueError("Expected GeoJSON FeatureCollection in RFC 7946 coordinates")
    rows = {}
    for feature in collection["features"]:
        name = NAMES.get(feature["properties"].get("shapeISO"))
        if name is None:
            continue
        geometry = feature["geometry"]
        if name in rows or geometry["type"] not in {"Polygon", "MultiPolygon"}:
            raise ValueError(f"Duplicate state or unexpected geometry for {name}")
        rows[name] = geometry
    if rows.keys() != set(NAMES.values()):
        raise ValueError(f"Missing states: {set(NAMES.values()) - rows.keys()}")
    return rows


def sql_text(value):
    return "'" + value.replace("'", "''") + "'"


def sql_json(value):
    return sql_text(json.dumps(value, separators=(",", ":"), allow_nan=False))


def import_sql(rows, manifest):
    statements = ["BEGIN;", "SET LOCAL standard_conforming_strings = on;"]
    for name, geometry in sorted(rows.items()):
        key = re.sub(r"[^a-z]+", "-", name.lower())
        statements.append(f"""
INSERT INTO states (id, name, geom) VALUES (
    {sql_text(key)}, {sql_text(name)},
    ST_Multi(ST_CollectionExtract(
        ST_MakeValid(ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON({sql_json(geometry)}), 4326))), 3))
)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, geom = EXCLUDED.geom;""")
    statements.append(f"""
INSERT INTO dataset_metadata (id, manifest) VALUES
    ({sql_text(manifest["datasetId"])}, {sql_json(manifest)}::jsonb)
ON CONFLICT (id) DO UPDATE SET manifest = EXCLUDED.manifest;
COMMIT;""")
    return "\n".join(statements)


def main():
    raw = ROOT / "data" / "raw"
    cache = raw / "india-adm1.geojson"
    downloaded = not cache.is_file()
    payload = read_snapshot(cache)
    rows = select_states(json.loads(payload))
    timestamp = datetime.now(timezone.utc).isoformat()
    manifest = {
        "datasetId": "IND-ADM1-1811400",
        "datasetName": "Northeast India state boundaries",
        "provider": "geoBoundaries / DataMeet India community / Election Commission of India",
        "sourceUrl": URL,
        "license": "CC BY 2.5 India",
        "licenseUrl": "https://creativecommons.org/licenses/by/2.5/in/",
        "version": SNAPSHOT,
        "referenceYear": 2011,
        "downloadDate": (timestamp if downloaded else
                         datetime.fromtimestamp(cache.stat().st_mtime, timezone.utc).isoformat()),
        "processingDate": timestamp,
        "geographicCoverage": sorted(rows),
        "fileFormat": "GeoJSON",
        "coordinateReferenceSystem": "EPSG:4326",
        "recordCount": len(rows),
        "sha256": hashlib.sha256(payload).hexdigest(),
        "validationStatus": "Imported with PostGIS geometry validity checks",
        "limitations": "Simplified historical boundaries for planning and visualization. Areas are calculated from the source geometry.",
    }
    processed = ROOT / "data" / "processed"
    raw.mkdir(parents=True, exist_ok=True)
    processed.mkdir(parents=True, exist_ok=True)
    if downloaded:
        cache.write_bytes(payload)
    (processed / "IND-ADM1-1811400.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    temporary = processed / "states.sql.tmp"
    temporary.write_text(import_sql(rows, manifest), encoding="utf-8")
    temporary.replace(processed / "states.sql")
    print(f"Prepared {len(rows)} boundaries for import.")


if __name__ == "__main__":
    main()
