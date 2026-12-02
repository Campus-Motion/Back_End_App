"""Shared fixtures: a small synthetic campus graph, so no real data is needed."""

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

CENTER = (46.5191, 6.5668)  # inside EPFL
SIZE = 25  # 25 x 25 nodes
STEP_M = 100.0  # distance between neighbouring nodes
M_PER_DEG_LAT = 110574.0


def _node_id(row, col):
    return row * SIZE + col


def build_graph_data():
    """A square grid of paths. The east half is steeper, row 12 is a busy road."""
    lat0 = CENTER[0] - (SIZE // 2) * STEP_M / M_PER_DEG_LAT
    m_per_deg_lon = 111320.0 * 0.6862  # cos(46.52 degrees)
    lon0 = CENTER[1] - (SIZE // 2) * STEP_M / m_per_deg_lon

    def point(row, col):
        return (lat0 + row * STEP_M / M_PER_DEG_LAT,
                lon0 + col * STEP_M / m_per_deg_lon)

    nodes = [
        {"id": _node_id(r, c), "lat": point(r, c)[0], "lon": point(r, c)[1]}
        for r in range(SIZE) for c in range(SIZE)
    ]

    edges = []

    def add(a, b, steep, busy):
        (ra, ca), (rb, cb) = a, b
        difficulty = 0.35 if steep else 0.03
        gain = STEP_M * difficulty
        for u, v, g_up, g_down in (
            ((ra, ca), (rb, cb), gain, 0.0),
            ((rb, cb), (ra, ca), 0.0, gain),
        ):
            edges.append({
                "from": _node_id(*u),
                "to": _node_id(*v),
                "length_m": STEP_M,
                "gain_m": g_up,
                "loss_m": g_down,
                "grade_pct": difficulty * 100,
                "difficulty": difficulty,
                "highway": ["secondary"] if busy else ["path"],
                "geometry": [list(point(*u)), list(point(*v))],
            })

    for r in range(SIZE):
        for c in range(SIZE):
            steep = c >= SIZE // 2
            if c + 1 < SIZE:
                add((r, c), (r, c + 1), steep, busy=(r == SIZE // 2))
            if r + 1 < SIZE:
                add((r, c), (r + 1, c), steep, busy=False)
    return {"center": list(CENTER), "nodes": nodes, "edges": edges}


@pytest.fixture(scope="session")
def graph_data():
    return build_graph_data()


@pytest.fixture(scope="session")
def graph_file(tmp_path_factory, graph_data):
    path = tmp_path_factory.mktemp("graph") / "graph.json"
    path.write_text(json.dumps(graph_data))
    return str(path)


@pytest.fixture(scope="session")
def route_graph(graph_data):
    from generate_loops import RouteGraph
    return RouteGraph(graph_data)
