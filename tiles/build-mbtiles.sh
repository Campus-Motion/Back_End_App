#!/usr/bin/env bash
set -euo pipefail

# Generate OpenMapTiles vector MBTiles off-server with Planetiler.
# Run this on a developer machine or CI runner (8+ GB RAM recommended for alps),
# NEVER on the Campus Motion staging or production VM.
#
# Why 'alps' merges switzerland + alps:
#   Geofabrik's europe/alps extract follows the high-Alpine polygon and excludes
#   the Swiss Plateau (EPFL/Lausanne, Bern, Zurich, Basel). Merging Geofabrik's
#   switzerland and alps extracts with osmium guarantees full coverage of
#   Switzerland plus neighboring Alpine regions (France, Italy, Austria, Germany).
#
# Usage:
#   ./tiles/build-mbtiles.sh                 # Switzerland + Alps -> tiles/data/alps.mbtiles (~1.9 GB)
#   ./tiles/build-mbtiles.sh alps            # same as above
#   ./tiles/build-mbtiles.sh switzerland     # Switzerland only -> tiles/data/alps.mbtiles (~370 MB)

REGION="${1:-alps}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
SOURCES_DIR="${BUILD_DIR}/sources"
DATA_DIR="${SCRIPT_DIR}/data"
OUTPUT_FILE="${OUTPUT_FILE:-${DATA_DIR}/alps.mbtiles}"
PLANETILER_IMAGE="${PLANETILER_IMAGE:-ghcr.io/onthegomap/planetiler:latest}"
JAVA_HEAP="${JAVA_HEAP:-5g}"

mkdir -p "${SOURCES_DIR}" "${DATA_DIR}"

TMP_OUTPUT="${BUILD_DIR}/${REGION}.tmp.mbtiles"
rm -f "${TMP_OUTPUT}"

case "${REGION}" in
  alps)
    echo "Downloading Geofabrik switzerland-latest.osm.pbf and alps-latest.osm.pbf..."
    curl -fsSL -o "${SOURCES_DIR}/switzerland.osm.pbf" \
      "https://download.geofabrik.de/europe/switzerland-latest.osm.pbf"
    curl -fsSL -o "${SOURCES_DIR}/alps.osm.pbf" \
      "https://download.geofabrik.de/europe/alps-latest.osm.pbf"

    echo "Merging switzerland + alps with osmium-tool (deduplicating versions)..."
    docker run --rm \
      -v "${SOURCES_DIR}:/sources" \
      debian:bookworm-slim \
      sh -eu -c '
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq
        apt-get install -y -qq --no-install-recommends osmium-tool >/dev/null
        osmium merge --with-history /sources/switzerland.osm.pbf /sources/alps.osm.pbf \
          -o /sources/switzerland-alps.osh.pbf --overwrite
        osmium time-filter /sources/switzerland-alps.osh.pbf \
          -o /sources/switzerland-alps.osm.pbf --overwrite
        rm -f /sources/switzerland-alps.osh.pbf
      '

    echo "Building OpenMapTiles MBTiles for Switzerland + Alps using ${PLANETILER_IMAGE}..."
    echo "Output target: ${OUTPUT_FILE}"
    docker run --rm \
      -e "JAVA_TOOL_OPTIONS=-Xmx${JAVA_HEAP}" \
      -v "${BUILD_DIR}:/data" \
      "${PLANETILER_IMAGE}" \
      --download \
      --osm-path="/data/sources/switzerland-alps.osm.pbf" \
      --bounds=4.84,42.69,16.77,48.41 \
      --output="/data/${REGION}.tmp.mbtiles" \
      --force
    ;;
  switzerland)
    echo "Building OpenMapTiles MBTiles for Switzerland using ${PLANETILER_IMAGE}..."
    echo "Output target: ${OUTPUT_FILE}"
    docker run --rm \
      -e "JAVA_TOOL_OPTIONS=-Xmx${JAVA_HEAP}" \
      -v "${BUILD_DIR}:/data" \
      "${PLANETILER_IMAGE}" \
      --download \
      --area="switzerland" \
      --output="/data/${REGION}.tmp.mbtiles" \
      --force
    ;;
  *)
    echo "Unsupported region: ${REGION}. Expected 'alps' or 'switzerland'." >&2
    exit 1
    ;;
esac

mv -f "${TMP_OUTPUT}" "${OUTPUT_FILE}"
echo "Done: ${OUTPUT_FILE} ($(du -h "${OUTPUT_FILE}" | cut -f1))"
