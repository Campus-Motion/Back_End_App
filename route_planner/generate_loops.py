"""Loop generator for the Lausanne running graph (module and command line).

Idea: put a rough circle through the start point, pick waypoints on it, join
the waypoints with weighted shortest paths, and rescale the circle until the
loop has the requested length. Repeat for several directions, score the
results, and keep the best few that are not near-copies of each other.

Usage:
    python generate_loops.py graph.json --distance 5 --difficulty moderate
    python generate_loops.py graph.json --distance 8 --difficulty hard --start 46.52,6.57
"""

import argparse
import json
import math
import time

import networkx as nx
import numpy as np

# slope_weight > 0 makes steep edges expensive, < 0 makes them attractive.
# target is the wanted length-weighted mean difficulty of the finished loop.
PROFILES = {
    "easy": {"slope_weight": 4.0, "target": 0.05},
    "moderate": {"slope_weight": 1.0, "target": 0.15},
    "hard": {"slope_weight": -0.5, "target": 0.30},
}
BUSY_ROADS = {"primary", "secondary", "tertiary", "primary_link", "secondary_link"}
ROAD_FACTOR = 3.0  # cost multiplier for busy roads
REUSE_FACTOR = 5.0  # cost multiplier for paths already used earlier in the loop
WINDING = 1.3  # real paths are about 30% longer than a straight circle
LENGTH_TOLERANCE = 0.05
MAX_LENGTH_ERROR = 0.25  # a loop further than this from the target is dropped
N_DIRECTIONS = 48
MAX_SNAP_M = 300  # a start point farther than this from any path gives no routes
TIME_BUDGET_S = 8.0  # stop trying new directions after this long
GOLDEN = 0.6180339887


class RouteGraph:
    """The graph, loaded once. Call generate() for each request."""

    def __init__(self, data):
        self.center = tuple(data["center"])
        G = nx.DiGraph()
        for e in data["edges"]:
            u, v = e["from"], e["to"]
            if G.has_edge(u, v) and G[u][v]["length_m"] <= e["length_m"]:
                continue
            road = bool(set(e["highway"]) & BUSY_ROADS)
            # One precomputed cost per profile keeps the search fast.
            costs = {
                f"cost_{name}": e["length_m"] * (1 + p["slope_weight"] * e["difficulty"])
                * (ROAD_FACTOR if road else 1.0)
                for name, p in PROFILES.items()
            }
            G.add_edge(u, v, road=road, **costs, **{
                k: e[k] for k in ("length_m", "gain_m", "loss_m", "grade_pct",
                                  "difficulty", "geometry")
            })
        nodes = [n for n in data["nodes"] if n["id"] in G]
        self.G = G
        self.ids = np.array([n["id"] for n in nodes])
        self.lat = np.array([n["lat"] for n in nodes])
        self.lon = np.array([n["lon"] for n in nodes])

    def generate(self, distance_km, difficulty, start=None, n_routes=3,
                 time_budget_s=TIME_BUDGET_S):
        """Up to n_routes loops, or an empty list if the start is outside the graph."""
        profile = PROFILES[difficulty]
        target_m = distance_km * 1000
        lat0, lon0 = start or self.center
        mx, my = 111320 * math.cos(math.radians(lat0)), 110574
        xy = np.column_stack([(self.lon - lon0) * mx, (self.lat - lat0) * my])
        dist = np.hypot(xy[:, 0], xy[:, 1])
        if dist.min() > MAX_SNAP_M:
            return []
        # A loop of length L never goes farther than L / 2 from its start,
        # so every other node can be ignored. This keeps big graphs fast.
        # The margin covers the gap between the requested and the snapped start.
        keep = dist <= target_m / 2 + MAX_SNAP_M
        planner = _Planner(self.G.subgraph(self.ids[keep].tolist()),
                           self.ids[keep], xy[keep], f"cost_{difficulty}")

        deadline = time.monotonic() + time_budget_s
        candidates = []
        for i in range(N_DIRECTIONS):
            if i > 0 and time.monotonic() > deadline:
                break
            theta = 2 * math.pi * ((i * GOLDEN) % 1.0)  # spreads directions evenly
            edges = planner.fit_loop(theta, target_m)
            if edges:
                candidates.append((_describe(self.G, edges, target_m, profile), edges))
        candidates.sort(key=lambda c: c[0]["score"])

        chosen = []
        for info, edges in candidates:
            if all(not _too_similar(edges, other) for _, other in chosen):
                chosen.append((info, edges))
            if len(chosen) == n_routes:
                break
        # score is only used for ranking: keep it out of the response.
        return [{"id": i, **{k: v for k, v in info.items() if k != "score"}}
                for i, (info, _) in enumerate(chosen, 1)]


class _Planner:
    def __init__(self, G, ids, xy, cost_key):
        self.G, self.ids, self.xy, self.cost_key = G, ids, xy, cost_key
        self.start = self.snap((0.0, 0.0))

    def snap(self, point):
        d = ((self.xy - np.array(point)) ** 2).sum(axis=1)
        return int(self.ids[d.argmin()])

    def loop(self, theta, radius):
        """Edges of one loop through the start, on a circle of the given radius."""
        cx, cy = radius * math.cos(theta), radius * math.sin(theta)
        waypoints = [self.start]
        for a in (math.pi / 2, math.pi, 3 * math.pi / 2):
            ang = theta + math.pi + a
            waypoints.append(self.snap((cx + radius * math.cos(ang),
                                        cy + radius * math.sin(ang))))
        waypoints.append(self.start)

        used, edges = set(), []
        key = self.cost_key

        def weight(u, v, d):
            if used and frozenset((u, v)) in used:
                return d[key] * REUSE_FACTOR
            return d[key]

        for a, b in zip(waypoints, waypoints[1:]):
            if a == b:
                continue
            try:
                path = nx.shortest_path(self.G, a, b, weight=weight)
            except nx.NetworkXNoPath:
                return []
            for u, v in zip(path, path[1:]):
                edges.append((u, v))
                used.add(frozenset((u, v)))
        return edges

    def fit_loop(self, theta, target_m):
        """Rescale the circle until the loop is close to the target length."""
        radius = target_m / (2 * math.pi * WINDING)
        best = None
        for _ in range(4):
            edges = self.loop(theta, radius)
            length = sum(self.G[u][v]["length_m"] for u, v in edges)
            if length == 0:
                break
            error = abs(length - target_m) / target_m
            if best is None or error < best[0]:
                best = (error, edges)
            if error <= LENGTH_TOLERANCE:
                break
            radius *= target_m / length
        return best[1] if best and best[0] <= MAX_LENGTH_ERROR else []


def _describe(G, edges, target_m, profile):
    total = sum(G[u][v]["length_m"] for u, v in edges)
    seen, repeated = set(), 0.0
    for u, v in edges:
        key = frozenset((u, v))
        if key in seen:
            repeated += G[u][v]["length_m"]
        seen.add(key)
    mean_diff = sum(G[u][v]["length_m"] * G[u][v]["difficulty"] for u, v in edges) / total
    road = sum(G[u][v]["length_m"] for u, v in edges if G[u][v]["road"]) / total
    overlap = repeated / total
    score = (4 * abs(total - target_m) / target_m + 2 * overlap
             + 3 * abs(mean_diff - profile["target"]) + 1 * road)

    # One compact path; difficulty[i] belongs to the step from path[i] to path[i + 1].
    path, difficulty = [], []
    for u, v in edges:
        geom = [[round(la, 5), round(lo, 5)] for la, lo in G[u][v]["geometry"]]
        path.extend(geom if not path else geom[1:])
        difficulty.extend([G[u][v]["difficulty"]] * (len(geom) - 1))
    return {
        "length_km": round(total / 1000, 2),
        "gain_m": round(sum(G[u][v]["gain_m"] for u, v in edges)),
        "loss_m": round(sum(G[u][v]["loss_m"] for u, v in edges)),
        "mean_difficulty": round(mean_diff, 3),
        "max_grade_pct": round(max(abs(G[u][v]["grade_pct"]) for u, v in edges), 1),
        "overlap_pct": round(overlap * 100),
        "busy_road_pct": round(road * 100),
        "score": round(score, 3),
        "path": path,
        "difficulty": difficulty,
    }


def _too_similar(a, b, limit=0.5):
    ea, eb = {frozenset(e) for e in a}, {frozenset(e) for e in b}
    return len(ea & eb) / len(ea | eb) > limit


def main():
    p = argparse.ArgumentParser()
    p.add_argument("graph")
    p.add_argument("--distance", type=float, required=True, help="kilometres")
    p.add_argument("--difficulty", choices=PROFILES, default="moderate")
    p.add_argument("--start", help="lat,lon (default: inside EPFL)")
    p.add_argument("--routes", type=int, default=3)
    p.add_argument("--out", default="routes.json")
    args = p.parse_args()

    start = tuple(float(x) for x in args.start.split(",")) if args.start else None
    with open(args.graph) as f:
        graph = RouteGraph(json.load(f))
    routes = graph.generate(args.distance, args.difficulty, start, args.routes)
    with open(args.out, "w") as f:
        json.dump({"routes": routes}, f)
    for r in routes:
        print({k: v for k, v in r.items() if k not in ("path", "difficulty")})


if __name__ == "__main__":
    main()
