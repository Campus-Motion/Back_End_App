"""Internal HTTP service around the loop generator.

Only the backend (Express/NestJS) calls this, over the private Docker network.
It never logs request bodies, so start locations are not written anywhere.
"""

import json
import os
import threading
from contextlib import asynccontextmanager
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from generate_loops import RouteGraph

GRAPH_PATH = os.environ.get("GRAPH_PATH", "/data/graph.json")
MAX_DISTANCE_KM = float(os.environ.get("MAX_DISTANCE_KM", "12"))
MAX_CONCURRENT = int(os.environ.get("MAX_CONCURRENT", "2"))

_slots = threading.BoundedSemaphore(MAX_CONCURRENT)
_state = {}


@asynccontextmanager
async def lifespan(app):
    with open(GRAPH_PATH) as f:
        _state["graph"] = RouteGraph(json.load(f))
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class Start(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class GenerateRequest(BaseModel):
    distance_km: float = Field(ge=1, le=MAX_DISTANCE_KM)
    difficulty: Literal["easy", "moderate", "hard"]
    start: Optional[Start] = None


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/generate")
def generate(req: GenerateRequest):
    # The search is CPU-bound, so only a few run at once; the rest are told to retry.
    if not _slots.acquire(blocking=False):
        raise HTTPException(status_code=503, detail="busy")
    try:
        start = (req.start.latitude, req.start.longitude) if req.start else None
        routes = _state["graph"].generate(req.distance_km, req.difficulty, start)
    finally:
        _slots.release()
    return {"routes": routes}
