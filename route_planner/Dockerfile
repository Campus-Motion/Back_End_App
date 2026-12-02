FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY generate_loops.py app.py ./
RUN useradd --system --no-create-home planner
USER planner

EXPOSE 8000
# One worker: the graph is held in memory once.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
