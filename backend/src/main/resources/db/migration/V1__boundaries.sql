CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE dataset_metadata (
    id text PRIMARY KEY,
    manifest jsonb NOT NULL
);

CREATE TABLE states (
    id text PRIMARY KEY,
    name text UNIQUE NOT NULL,
    geom geometry(MultiPolygon, 4326) NOT NULL,
    CHECK (NOT ST_IsEmpty(geom) AND ST_IsValid(geom))
);

CREATE INDEX states_geom_gist ON states USING gist (geom);
