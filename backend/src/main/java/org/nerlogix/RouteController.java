package org.nerlogix;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.nerlogix.algorithms.RoadGraph;
import org.nerlogix.algorithms.RoadGraph.Preference;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api")
public class RouteController {
    private static final double MAX_SNAP_METERS = 2500;

    public record Point(double longitude, double latitude) {}
    public record Request(Point origin, Point destination, Preference preference, Point avoid) {}
    public record Snap(long id, double longitude, double latitude, double distanceMeters) {}
    public record Result(JsonNode geometry, double distanceMeters, double durationSeconds,
                         Snap origin, Snap destination, int segments, String algorithm) {}
    private record Snapshot(String version, RoadGraph graph) {}

    private final JdbcTemplate db;
    private final ObjectMapper json;
    private volatile Snapshot cached;

    public RouteController(JdbcTemplate db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    @PostMapping("/routes")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Result route(@RequestBody Request request) throws JsonProcessingException {
        validate(request.origin());
        validate(request.destination());
        if (request.preference() == null) throw error(HttpStatus.BAD_REQUEST, "Select a route preference.");

        List<String> versions = db.queryForList("""
            SELECT manifest->>'processingDate' FROM dataset_metadata WHERE id = 'osm-northeast-roads'
            """, String.class);
        if (versions.isEmpty()) throw error(HttpStatus.SERVICE_UNAVAILABLE, "Import the OpenStreetMap road network first.");

        Snap start = snap(request.origin());
        Snap end = snap(request.destination());
        long excludedSegment = request.avoid() == null ? -1 : nearestSegment(request.avoid());
        var path = graph(versions.getFirst()).shortestPath(start.id(), end.id(), request.preference(), excludedSegment)
            .orElseThrow(() -> error(HttpStatus.UNPROCESSABLE_ENTITY,
                "No driving route connects those points in the imported network."));
        String geometry = path.arcs().isEmpty()
            ? db.queryForObject("SELECT ST_AsGeoJSON(geom) FROM road_nodes WHERE id = ?", String.class, start.id())
            : shape(path);
        return new Result(json.readTree(geometry), path.meters(), path.seconds(), start, end,
            path.arcs().size(), "Dijkstra");
    }

    private long nearestSegment(Point point) {
        validate(point);
        List<Long> ids = db.queryForList("""
            WITH p AS (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(?, ?),4326),3857) AS xy)
            SELECT r.id FROM road_segments r CROSS JOIN p
            WHERE ST_DWithin(ST_Transform(r.geom,3857),p.xy,300)
            ORDER BY ST_Transform(r.geom,3857) <-> p.xy, r.id LIMIT 1
            """, Long.class, point.longitude(), point.latitude());
        if (ids.isEmpty()) throw error(HttpStatus.UNPROCESSABLE_ENTITY, "No road segment within 300 m of the simulated closure.");
        return ids.getFirst();
    }

    private void validate(Point point) {
        if (point == null || !Double.isFinite(point.longitude()) || !Double.isFinite(point.latitude())
            || point.longitude() < 87 || point.longitude() > 98
            || point.latitude() < 21 || point.latitude() > 30.5) {
            throw error(HttpStatus.BAD_REQUEST, "Choose a coordinate inside the Northeast India map extent.");
        }
    }

    private Snap snap(Point point) {
        List<Snap> matches = db.query("""
            WITH p AS (SELECT ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography AS geom)
            SELECT n.id, ST_X(n.geom), ST_Y(n.geom), ST_Distance(n.geom::geography, p.geom)
            FROM road_nodes n CROSS JOIN p
            WHERE ST_DWithin(n.geom::geography, p.geom, ?)
            ORDER BY n.geom::geography <-> p.geom
            LIMIT 1
            """, (row, index) -> new Snap(row.getLong(1), row.getDouble(2), row.getDouble(3),
            row.getDouble(4)), point.longitude(), point.latitude(), MAX_SNAP_METERS);
        if (matches.isEmpty()) throw error(HttpStatus.UNPROCESSABLE_ENTITY,
            "No routable road node within 2.5 km of an endpoint. Click closer to a road.");
        return matches.getFirst();
    }

    private synchronized RoadGraph graph(String version) {
        Snapshot current = cached;
        if (current != null && current.version().equals(version)) return current.graph();
        RoadGraph graph = new RoadGraph();
        db.query(connection -> {
            var statement = connection.prepareStatement("""
                SELECT id, source, target, meters, speed_kph, forward_allowed, reverse_allowed FROM road_segments
                """);
            statement.setFetchSize(8192);
            return statement;
        }, (RowCallbackHandler) row -> graph.add(row.getLong(1), row.getLong(2), row.getLong(3),
            row.getDouble(4), row.getInt(5), row.getBoolean(6), row.getBoolean(7)));
        cached = new Snapshot(version, graph);
        return graph;
    }

    private String shape(RoadGraph.Path path) {
        String ids = path.arcs().stream()
            .map(arc -> Long.toString(arc.reversed() ? -arc.segmentId() : arc.segmentId()))
            .collect(Collectors.joining(","));
        return db.queryForObject("""
            SELECT ST_AsGeoJSON(ST_MakeLine(
                CASE WHEN item.segment < 0 THEN ST_Reverse(r.geom) ELSE r.geom END ORDER BY item.ordinality
            ))
            FROM unnest(string_to_array(?, ',')::bigint[]) WITH ORDINALITY AS item(segment, ordinality)
            JOIN road_segments r ON r.id = abs(item.segment)
            """, String.class, ids);
    }

    private ResponseStatusException error(HttpStatus status, String message) {
        return new ResponseStatusException(status, message);
    }
}
