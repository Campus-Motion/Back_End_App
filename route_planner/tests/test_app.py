import logging
import threading

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(graph_file, monkeypatch):
    monkeypatch.setenv("GRAPH_PATH", graph_file)
    import app as planner_app
    monkeypatch.setattr(planner_app, "GRAPH_PATH", graph_file)
    with TestClient(planner_app.app) as c:
        yield c, planner_app


def _body(**overrides):
    body = {"distance_km": 3, "difficulty": "moderate"}
    body.update(overrides)
    return body


def test_health(client):
    c, _ = client
    assert c.get("/health").json() == {"status": "ok"}


def test_generate_returns_routes_without_a_start(client):
    c, _ = client
    r = c.post("/generate", json=_body())
    assert r.status_code == 200
    assert 1 <= len(r.json()["routes"]) <= 3


def test_generate_with_a_start(client):
    c, _ = client
    r = c.post("/generate", json=_body(start={"latitude": 46.5191, "longitude": 6.5668}))
    assert r.status_code == 200
    assert r.json()["routes"]


def test_start_outside_the_graph_gives_an_empty_list(client):
    c, _ = client
    r = c.post("/generate", json=_body(start={"latitude": 47.5, "longitude": 8.0}))
    assert r.status_code == 200
    assert r.json() == {"routes": []}


@pytest.mark.parametrize("override", [
    {"distance_km": 0.5},
    {"distance_km": 12.5},
    {"distance_km": "far"},
    {"difficulty": "extreme"},
    {"start": {"latitude": 91, "longitude": 6.5}},
    {"start": {"latitude": 46.5, "longitude": 181}},
    {"start": {"latitude": 46.5}},
])
def test_invalid_requests_are_rejected(client, override):
    c, _ = client
    assert c.post("/generate", json=_body(**override)).status_code == 422


def test_missing_fields_are_rejected(client):
    c, _ = client
    assert c.post("/generate", json={}).status_code == 422


def test_boundary_distances_are_accepted(client):
    c, _ = client
    assert c.post("/generate", json=_body(distance_km=1)).status_code == 200


def test_busy_when_all_slots_are_taken(client):
    c, planner_app = client
    original = planner_app._slots
    planner_app._slots = threading.BoundedSemaphore(0)
    try:
        r = c.post("/generate", json=_body())
    finally:
        planner_app._slots = original
    assert r.status_code == 503
    assert r.json()["detail"] == "busy"


def test_slot_is_released_after_a_request(client):
    c, planner_app = client
    planner_app._slots = threading.BoundedSemaphore(1)
    assert c.post("/generate", json=_body()).status_code == 200
    assert c.post("/generate", json=_body()).status_code == 200


def test_api_docs_are_not_exposed(client):
    c, _ = client
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert c.get(path).status_code == 404


def test_start_location_is_never_logged(client, caplog):
    c, _ = client
    with caplog.at_level(logging.DEBUG):
        c.post("/generate", json=_body(start={"latitude": 46.51234, "longitude": 6.56789}))
    assert "46.51234" not in caplog.text
    assert "6.56789" not in caplog.text
