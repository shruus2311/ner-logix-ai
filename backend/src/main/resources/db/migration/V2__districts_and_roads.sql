CREATE TABLE districts (
    id text PRIMARY KEY,
    name text NOT NULL,
    state_id text NOT NULL REFERENCES states (id),
    geom geometry(MultiPolygon, 4326) NOT NULL,
    CHECK (NOT ST_IsEmpty(geom) AND ST_IsValid(geom))
);
CREATE INDEX district_geom_gist ON districts USING gist (geom);
CREATE INDEX district_state_idx ON districts (state_id);

CREATE TABLE road_nodes (
    id bigint PRIMARY KEY,
    geom geometry(Point, 4326) NOT NULL
);
CREATE INDEX road_nodes_geography_idx ON road_nodes USING gist ((geom::geography));

CREATE TABLE road_segments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    osm_way_id bigint NOT NULL,
    source bigint NOT NULL REFERENCES road_nodes (id),
    target bigint NOT NULL REFERENCES road_nodes (id),
    highway text NOT NULL,
    name text NOT NULL,
    meters real NOT NULL CHECK (meters > 0),
    speed_kph smallint NOT NULL CHECK (speed_kph > 0),
    forward_allowed boolean NOT NULL,
    reverse_allowed boolean NOT NULL,
    geom geometry(LineString, 4326) NOT NULL,
    CHECK (forward_allowed OR reverse_allowed)
);
CREATE INDEX road_segments_webmercator_idx ON road_segments USING gist (ST_Transform(geom, 3857));
