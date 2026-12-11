package org.nerlogix;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import java.time.Duration;

@RestController
@RequestMapping("/api")
public class TransportLayers {
    private final JdbcTemplate db;

    public TransportLayers(JdbcTemplate db) {
        this.db = db;
    }

    @GetMapping(value = "/districts", produces = "application/geo+json")
    public String districts() {
        return db.queryForObject("""
            SELECT jsonb_build_object('type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(jsonb_build_object(
                    'type', 'Feature', 'id', d.id,
                    'geometry', ST_AsGeoJSON(ST_ForcePolygonCCW(
                        ST_SimplifyPreserveTopology(d.geom, 0.001)))::jsonb,
                    'properties', jsonb_build_object('name', d.name, 'state', s.name)
                ) ORDER BY s.name, d.name), '[]'::jsonb))::text
            FROM districts d JOIN states s ON d.state_id = s.id
            """, String.class);
    }

    @GetMapping(value = "/roads/{z}/{x}/{y}.mvt", produces = "application/vnd.mapbox-vector-tile")
    public ResponseEntity<byte[]> roads(@PathVariable int z, @PathVariable int x, @PathVariable int y) {
        if (z < 5 || z > 14 || x < 0 || y < 0 || x >= (1 << z) || y >= (1 << z)) {
            return ResponseEntity.badRequest().build();
        }
        byte[] tile = db.queryForObject("""
            WITH tile AS (SELECT ST_TileEnvelope(?, ?, ?) AS bounds),
            features AS (
                SELECT r.id, r.highway, r.osm_way_id, NULLIF(r.name, '') AS name,
                    ST_AsMVTGeom(ST_Transform(r.geom, 3857), tile.bounds, 4096, 64, true) AS geom
                FROM road_segments r CROSS JOIN tile
                WHERE ST_Transform(r.geom, 3857) && ST_Expand(tile.bounds,
                    (ST_XMax(tile.bounds) - ST_XMin(tile.bounds)) / 64)
                  AND (? >= 11 OR r.highway IN ('motorway', 'trunk', 'primary', 'secondary',
                    'motorway_link', 'trunk_link', 'primary_link', 'secondary_link'))
            )
            SELECT COALESCE(ST_AsMVT(features, 'roads', 4096, 'geom', 'id'), ''::bytea)
            FROM features WHERE geom IS NOT NULL
            """, byte[].class, z, x, y, z);
        return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofMinutes(5)))
            .body(tile);
    }
}
