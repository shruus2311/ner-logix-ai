package org.nerlogix;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.time.Duration;
import java.util.List;

@RestController
@RequestMapping("/api")
public class TransportLayers {
    private final JdbcTemplate db;

    public TransportLayers(JdbcTemplate db) {
        this.db = db;
    }

    public record RoadClass(String name, long segments, double kilometers) {}
    public record DistrictRoadProfile(double areaSquareKilometers, double kilometers,
                                      double kilometersPer100SquareKilometers, List<RoadClass> roadClasses) {}

    @GetMapping("/districts/{id}/road-profile")
    public ResponseEntity<DistrictRoadProfile> districtRoadProfile(@PathVariable String id) {
        if (id.length() > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid district ID.");
        List<Double> areas = db.queryForList("""
            SELECT ST_Area(geom::geography) / 1000000 FROM districts WHERE id = ?
            """, Double.class, id);
        if (areas.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "District not found.");
        if (!Boolean.TRUE.equals(db.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM dataset_metadata WHERE id = 'osm-northeast-roads')
            """, Boolean.class))) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "The road network is not ready.");
        }
        List<RoadClass> classes = db.query("""
            WITH clipped AS MATERIALIZED (
                SELECT r.highway, CASE WHEN ST_Covers(d.geom, r.geom) THEN r.geom
                    ELSE ST_CollectionExtract(ST_Intersection(d.geom, r.geom), 2) END AS geom
                FROM districts d
                JOIN road_segments r ON ST_Transform(r.geom, 3857) && ST_Transform(d.geom, 3857)
                    AND ST_Intersects(d.geom, r.geom)
                WHERE d.id = ?
            )
            SELECT highway, COUNT(*), SUM(ST_Length(geom::geography)) / 1000 AS kilometers
            FROM clipped WHERE NOT ST_IsEmpty(geom)
            GROUP BY highway ORDER BY kilometers DESC, highway
            """, (row, index) -> new RoadClass(row.getString(1), row.getLong(2), row.getDouble(3)), id);
        double area = areas.getFirst();
        double kilometers = classes.stream().mapToDouble(RoadClass::kilometers).sum();
        return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofMinutes(15)).cachePublic())
            .body(new DistrictRoadProfile(area, kilometers, area > 0 ? kilometers * 100 / area : 0, classes));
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
