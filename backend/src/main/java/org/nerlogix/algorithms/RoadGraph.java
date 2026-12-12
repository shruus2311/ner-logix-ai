package org.nerlogix.algorithms;

import java.util.*;

public final class RoadGraph {
    public enum Preference { DISTANCE, TIME }

    public record Arc(long segmentId, long destination, double meters, double seconds, boolean reversed) {}
    public record Path(List<Arc> arcs, double meters, double seconds) {}
    private record Visit(long node, double cost) {}
    private record Step(long previous, Arc arc) {}

    private final Map<Long, List<Arc>> adjacency = new HashMap<>();

    public void add(long id, long source, long target, double meters, int speed,
                    boolean forward, boolean reverse) {
        double seconds = meters * 3.6 / speed;
        if (forward) addArc(source, new Arc(id, target, meters, seconds, false));
        if (reverse) addArc(target, new Arc(id, source, meters, seconds, true));
    }

    private void addArc(long source, Arc arc) {
        adjacency.computeIfAbsent(source, ignored -> new ArrayList<>()).add(arc);
    }

    public Optional<Path> shortestPath(long start, long end, Preference preference) {
        return shortestPath(start, end, preference, -1);
    }

    public Optional<Path> shortestPath(long start, long end, Preference preference, long excludedSegment) {
        Map<Long, Double> best = new HashMap<>();
        Map<Long, Step> steps = new HashMap<>();
        PriorityQueue<Visit> pending = new PriorityQueue<>(Comparator.comparingDouble(Visit::cost));
        best.put(start, 0.0);
        pending.add(new Visit(start, 0.0));

        while (!pending.isEmpty()) {
            Visit now = pending.remove();
            if (now.cost() > best.get(now.node())) continue;
            if (now.node() == end) return Optional.of(reconstruct(start, end, steps));
            for (Arc arc : adjacency.getOrDefault(now.node(), List.of())) {
                if (arc.segmentId() == excludedSegment) continue;
                double weight = preference == Preference.TIME ? arc.seconds() : arc.meters();
                double cost = now.cost() + weight;
                if (cost < best.getOrDefault(arc.destination(), Double.POSITIVE_INFINITY)) {
                    best.put(arc.destination(), cost);
                    steps.put(arc.destination(), new Step(now.node(), arc));
                    pending.add(new Visit(arc.destination(), cost));
                }
            }
        }
        return Optional.empty();
    }

    private Path reconstruct(long start, long end, Map<Long, Step> steps) {
        List<Arc> arcs = new ArrayList<>();
        double meters = 0;
        double seconds = 0;
        for (long node = end; node != start; ) {
            Step step = steps.get(node);
            arcs.add(step.arc());
            meters += step.arc().meters();
            seconds += step.arc().seconds();
            node = step.previous();
        }
        Collections.reverse(arcs);
        return new Path(List.copyOf(arcs), meters, seconds);
    }
}
