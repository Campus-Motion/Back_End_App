#!/usr/bin/env bash
set -euo pipefail

# Generate OpenMapTiles vector MBTiles off-server with Planetiler.
# Run this on a developer machine or CI runner (8+ GB RAM recommended for alps),
# NEVER on the Campus Motion staging or production VM.
#
# Usage:
#   ./tiles/build-mbtiles.sh                 # builds Alps extract -> tiles/data/alps.mbtiles
#   ./tiles/build-mbtiles.sh alps            # same as above (~4-8 GB output)
#   ./tiles/build-mbtiles.sh switzerland     # smaller extract for local dev or staging (~1 GB)

REGION="${1:-alps}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
DATA_DIR="${SCRIPT_DIR}/data"
OUTPUT_FILE="${OUTPUT_FILE:-${DATA_DIR}/alps.mbtiles}"
PLANETILER_IMAGE="${PLANETILER_IMAGE:-ghcr.io/onthegomap/planetiler:latest}"
JAVA_HEAP="${JAVA_HEAP:-6g}"

case "${REGION}" in
  alps)
    OSM_AREA="alps"
    ;;
  switzerland)
    OSM_AREA="switzerland"
    ;;
  *)
    echo "Unsupported region: ${REGION}. Expected 'alps' or 'switzerland'." >&2
    exit 1
    ;;
esac

mkdir -p "${BUILD_DIR}" "${DATA_DIR}"

TMP_OUTPUT="${BUILD_DIR}/${REGION}.tmp.mbtiles"
rm -f "${TMP_OUTPUT}"

echo "Building OpenMapTiles MBTiles for region '${OSM_AREA}' using ${PLANETILER_IMAGE}..."
echo "Output target: ${OUTPUT_FILE}"

docker run --rm \
  -e "JAVA_TOOL_OPTIONS=-Xmx${JAVA_HEAP}" \
  -v "${BUILD_DIR}:/data" \
  "${PLANETILER_IMAGE}" \
  --download \
  --area="${OSM_AREA}" \
  --output="/data/${REGION}.tmp.mbtiles" \
  --force

mv -f "${TMP_OUTPUT}" "${OUTPUT_FILE}"
echo "Done: ${OUTPUT_FILE} ($(du -h "${OUTPUT_FILE}" | cut -f1))"
