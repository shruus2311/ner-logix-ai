package org.nerlogix.algorithms;

import static org.junit.jupiter.api.Assertions.*;
import org.junit.jupiter.api.Test;
import java.util.List;

class RoadGraphTest {
    @Test
    void shortestAndFastestUseDifferentConnectedRoads() {
        var graph = new RoadGraph();
        graph.add(10, 1, 2, 800, 25, true, false);
        graph.add(11, 1, 3, 500, 80, true, true);
        graph.add(12, 3, 2, 500, 80, true, true);

        assertEquals(List.of(10L), ids(graph, 1, 2, RoadGraph.Preference.DISTANCE));
        assertEquals(List.of(11L, 12L), ids(graph, 1, 2, RoadGraph.Preference.TIME));
        assertEquals(List.of(12L, 11L), ids(graph, 2, 1, RoadGraph.Preference.DISTANCE));
        assertTrue(graph.shortestPath(2, 1, RoadGraph.Preference.TIME).orElseThrow().arcs().getFirst().reversed());
        assertTrue(graph.shortestPath(1, 99, RoadGraph.Preference.TIME).isEmpty());
    }

    @Test
    void reverseOnlyAndSameNodeRoutes() {
        var graph = new RoadGraph();
        graph.add(42, 1, 2, 100, 36, false, true);
        assertTrue(graph.shortestPath(1, 2, RoadGraph.Preference.DISTANCE).isEmpty());
        assertEquals(10.0, graph.shortestPath(2, 1, RoadGraph.Preference.TIME).orElseThrow().seconds(), 1e-8);
        assertEquals(0.0, graph.shortestPath(1, 1, RoadGraph.Preference.TIME).orElseThrow().meters());
    }

    private List<Long> ids(RoadGraph graph, long source, long target, RoadGraph.Preference preference) {
        return graph.shortestPath(source, target, preference).orElseThrow()
            .arcs().stream().map(RoadGraph.Arc::segmentId).toList();
    }
}
