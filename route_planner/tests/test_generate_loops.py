import math

from conftest import CENTER, STEP_M
import generate_loops
from generate_loops import MAX_SNAP_M, PROFILES, RouteGraph, _too_similar

TARGET_KM = 3.0


def test_returns_up_to_three_numbered_routes(route_graph):
    routes = route_graph.generate(TARGET_KM, "moderate")
    assert 1 <= len(routes) <= 3
    assert [r["id"] for r in routes] == list(range(1, len(routes) + 1))


def test_route_length_is_close_to_the_target(route_graph):
    for route in route_graph.generate(TARGET_KM, "moderate"):
        assert abs(route["length_km"] - TARGET_KM) / TARGET_KM < 0.25


def test_route_is_a_closed_loop_with_one_difficulty_per_step(route_graph):
    for route in route_graph.generate(TARGET_KM, "moderate"):
        path = route["path"]
        assert path[0] == path[-1]
        assert len(route["difficulty"]) == len(path) - 1
        assert all(0 <= d <= 1 for d in route["difficulty"])


def test_route_starts_near_the_requested_start(route_graph):
    start = (CENTER[0] + 0.003, CENTER[1] - 0.004)
    for route in route_graph.generate(TARGET_KM, "moderate", start):
        lat, lon = route["path"][0]
        metres = math.hypot((lat - start[0]) * 110574,
                            (lon - start[1]) * 111320 * 0.6862)
        assert metres <= STEP_M


def test_default_start_is_the_graph_center(route_graph):
    default = route_graph.generate(TARGET_KM, "moderate")
    explicit = route_graph.generate(TARGET_KM, "moderate", CENTER)
    assert [r["path"] for r in default] == [r["path"] for r in explicit]


def test_start_far_from_any_path_gives_no_routes(route_graph):
    far = (CENTER[0] + 0.05, CENTER[1])  # about 5.5 km north of the grid
    assert route_graph.generate(TARGET_KM, "moderate", far) == []
    assert MAX_SNAP_M == 300


def test_hard_routes_are_steeper_than_easy_ones(route_graph):
    easy = route_graph.generate(TARGET_KM, "easy")
    hard = route_graph.generate(TARGET_KM, "hard")
    mean = lambda routes: sum(r["mean_difficulty"] for r in routes) / len(routes)
    assert mean(easy) < mean(hard)


def test_all_difficulty_profiles_are_accepted(route_graph):
    for name in PROFILES:
        assert route_graph.generate(2.0, name)


def test_routes_are_not_near_copies_of_each_other(route_graph):
    routes = route_graph.generate(TARGET_KM, "moderate")
    paths = [{tuple(p) for p in r["path"]} for r in routes]
    for i, a in enumerate(paths):
        for b in paths[i + 1:]:
            assert len(a & b) / len(a | b) <= 0.9


def test_zero_time_budget_still_returns_a_route(route_graph):
    routes = route_graph.generate(TARGET_KM, "moderate", time_budget_s=0)
    assert len(routes) >= 1


def test_n_routes_limits_the_result(route_graph):
    assert len(route_graph.generate(TARGET_KM, "moderate", n_routes=1)) == 1


def test_reports_the_route_figures(route_graph):
    route = route_graph.generate(TARGET_KM, "moderate")[0]
    for key in ("length_km", "gain_m", "loss_m", "mean_difficulty",
                "max_grade_pct", "overlap_pct", "busy_road_pct"):
        assert key in route
    assert "score" not in route  # internal ranking value only
    assert 0 <= route["overlap_pct"] <= 100
    assert 0 <= route["busy_road_pct"] <= 100


def test_too_similar_compares_shared_edges():
    a = [(1, 2), (2, 3), (3, 4), (4, 1)]
    assert _too_similar(a, a)
    assert _too_similar(a, [(2, 1), (3, 2), (3, 4), (5, 6)])  # direction ignored
    assert not _too_similar(a, [(10, 11), (11, 12), (12, 13), (13, 10)])


def _tiny_graph(graph_data):
    """Only the 2 x 2 corner of the grid: the longest loop is 400 m."""
    keep = {0, 1, 25, 26}
    nodes = [n for n in graph_data["nodes"] if n["id"] in keep]
    edges = [e for e in graph_data["edges"] if e["from"] in keep and e["to"] in keep]
    return RouteGraph({"center": [nodes[0]["lat"], nodes[0]["lon"]],
                       "nodes": nodes, "edges": edges})


def test_loops_far_from_the_target_length_are_dropped(graph_data):
    assert _tiny_graph(graph_data).generate(5, "moderate") == []


def test_time_budget_holds_when_no_loop_is_found(graph_data, monkeypatch):
    calls = []
    real = generate_loops._Planner.fit_loop

    def counting(self, *args):
        calls.append(1)
        return real(self, *args)

    monkeypatch.setattr(generate_loops._Planner, "fit_loop", counting)
    assert _tiny_graph(graph_data).generate(5, "moderate", time_budget_s=0) == []
    assert len(calls) == 1
