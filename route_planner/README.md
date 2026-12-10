# Route planner

Internal service behind `POST /routes/generate`. It builds running loops from a
graph of the Lausanne paths. The API server reaches it at `ROUTE_PLANNER_URL`
(default `http://route-planner:8000`); it has no published port.

## The graph file

The service loads `route_planner/data/graph.json` at startup (mounted read-only
as `/data/graph.json`). The file is about 31 MB and is not committed
(`.gitignore`). Without it the container exits at startup.

To build it, run `build_campus_graph.py` from the team's `route-builder`
folder. It downloads the OpenStreetMap paths with osmnx, adds swisstopo
elevation, and writes `output/graph.json`:

```bash
pip install osmnx pyproj requests
python build_campus_graph.py                         # Overpass download
python build_campus_graph.py --osm-file lausanne.osm  # or a local extract
cp output/graph.json <Back_End_App>/route_planner/data/graph.json
```

The first run makes one elevation request per node and can take a while; the
results are cached in `output/elevation_cache.json`.

### Format

```json
{
  "center": [46.5191, 6.5668],
  "nodes": [{ "id": 1, "lat": 46.52, "lon": 6.57 }],
  "edges": [
    {
      "from": 1,
      "to": 2,
      "length_m": 84.2,
      "gain_m": 3.1,
      "loss_m": 0.0,
      "grade_pct": 3.7,
      "difficulty": 0.31,
      "highway": ["footway"],
      "geometry": [[46.52, 6.57], [46.5207, 6.5701]]
    }
  ]
}
```

- `center`: default start point (`[lat, lon]`), inside EPFL.
- `edges` are directed; each path appears once per direction. `difficulty` is
  0 to 1, `geometry` is a list of `[lat, lon]` from `from` to `to`.
- The builder also writes `bbox` and a per-node `elevation`; the planner
  ignores them.

## Running

The service is in the `routes` Compose profile, so a plain `docker compose up`
does not start it:

```bash
docker compose --profile routes up -d --build
# or name it explicitly:
docker compose up --build postgres api-server route-planner
```

With the real graph, startup takes about 2 s and peaks at about 350 MB of memory
(limit 768 MB).

## Tests

```bash
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest
```

The tests use a synthetic grid and need no graph file.
