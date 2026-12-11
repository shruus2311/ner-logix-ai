package org.nerlogix;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class BoundaryController {
    private final JdbcTemplate db;

    public BoundaryController(JdbcTemplate db) {
        this.db = db;
    }

    @GetMapping(value = "/states", produces = "application/geo+json")
    public String states() {
        return db.queryForObject("""
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(jsonb_build_object(
                    'type', 'Feature',
                    'id', id,
                    'geometry', ST_AsGeoJSON(ST_ForcePolygonCCW(geom), 9)::jsonb,
                    'properties', jsonb_build_object('name', name,
                        'areaKm2', round((ST_Area(geom::geography) / 1000000)::numeric))
                ) ORDER BY name), '[]'::jsonb)
            )::text
            FROM states
            """, String.class);
    }

    @GetMapping(value = "/datasets", produces = "application/json")
    public String datasets() {
        return db.queryForObject("""
            SELECT COALESCE(jsonb_agg(manifest ORDER BY id), '[]'::jsonb)::text
            FROM dataset_metadata
            """, String.class);
    }
}
