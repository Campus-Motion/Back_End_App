# Self-hosted Map Tiles (`tileserver-gl` + `nginx` cache)

Campus Motion self-hosts its **Dark** and **Standard** raster map tiles for the Alps and neighboring regions from OpenStreetMap data, removing client-side MapTiler API keys and third-party tile requests for the default map styles.

- **Dark style:** `/styles/dark/{z}/{x}/{y}.png` (OpenMapTiles Dark Matter v1.9)
- **Standard style:** `/styles/standard/{z}/{x}/{y}.png` (OpenMapTiles OSM Bright v1.11)
- **Health endpoint:** `/health`
- **Satellite imagery:** Not hosted here (Switzerland Satellite is loaded directly from swisstopo WMTS by `mobile-app-flutter`).

## Architecture

```text
Flutter client (mobile / web)
  -> Caddy (TLS termination on VM, /etc/caddy/sites/tiles.caddy)
    -> tiles-cache (nginx:1.27-alpine, 128 MB cap)
         - 1 GB disk HTTP cache (7-day TTL)
         - Cache-Control: public, max-age=604800, stale-while-revalidate=86400
         - Web CORS headers (Access-Control-Allow-Origin: *)
         - Per-IP rate limit (30 req/s, burst 60)
      -> tileserver (maptiler/tileserver-gl:v5.7.0, 1024 MB cap)
           - Baked-in styles, sprites and Noto Sans glyphs under /srv/tileserver
           - Mounted read-only vector data at /data/alps.mbtiles
```

Keeping HTTP caching and rate limiting in `tiles-cache` means the VMs continue using stock Caddy from [Campus-Motion/deploy](https://github.com/Campus-Motion/deploy) with no custom Caddy plugins.

## 1. Generate `alps.mbtiles` off-server (Planetiler)

Never run Planetiler on the staging or production VM (it needs 6-8 GB of RAM during generation). Run it on a developer laptop or CI runner instead:

```bash
# Full Switzerland + Alps extract (merges Geofabrik switzerland + alps, ~1.9 GB output):
./tiles/build-mbtiles.sh alps

# Smaller Switzerland-only extract (~370 MB output, convenient for local dev):
./tiles/build-mbtiles.sh switzerland
```

Why `alps` merges `switzerland-latest.osm.pbf` and `alps-latest.osm.pbf`: Geofabrik's `europe/alps` polygon follows the high-Alpine range and excludes parts of the Swiss Plateau (including EPFL/Lausanne, Bern, Zurich and Basel). Merging both extracts with `osmium merge` guarantees 100% coverage of Switzerland plus neighboring Alpine regions.

Both commands write the resulting archive to `tiles/data/alps.mbtiles`, which is gitignored. Never commit `.mbtiles` or `.osm.pbf` files to Git.

## 2. Run and verify locally

With `tiles/data/alps.mbtiles` present (and a root `.env` file configured for `docker-compose.yml`):

```bash
docker compose --profile tiles up -d --build tiles-cache
```

Verify both styles on an EPFL / Lausanne tile (`z=14, x=8491, y=5794`):

```bash
curl -I http://127.0.0.1:8080/health
curl -I http://127.0.0.1:8080/styles/dark/14/8491/5794.png
curl -I http://127.0.0.1:8080/styles/standard/14/8491/5794.png
```

Expected headers:
- `HTTP/1.1 200 OK`
- `Content-Type: image/png`
- `Cache-Control: public, max-age=604800, stale-while-revalidate=86400`
- `Access-Control-Allow-Origin: *`
- `X-Tile-Cache: MISS` on the first request, `HIT` on the second request.

Stop the local tile stack without touching the API or database:

```bash
docker compose --profile tiles stop tiles-cache tileserver
```

## 3. One-time VM setup (staging and production)

Because `Campus-Motion/deploy`'s shared pipeline publishes one GHCR image per repository (`Back_End_App` already publishes the API image), the tile server runs as its own infrastructure site `/srv/sites/tiles` on each VM, using `add-site.sh` for port allocation and Caddy wiring.

Run the following as `root` on the target VM (staging first to validate `tiles.staging.campusmotion.ch`, then production for `tiles.campusmotion.ch`):

1. Create the site with `Campus-Motion/deploy`:

   ```bash
   ./add-site.sh
   ```

   - **Staging answers:** site `tiles`, repository `Back_End_App`, port `8080`, domain `tiles.staging.campusmotion.ch`, TLS `internal`.
   - **Production answers:** site `tiles`, repository `Back_End_App`, port `8080`, domain `tiles.campusmotion.ch`, TLS `auto` (Let's Encrypt).

2. Copy the tile server compose file and build context, preserving the host port allocated by `add-site.sh`:

   ```bash
   git clone --depth 1 https://github.com/Campus-Motion/Back_End_App.git /tmp/back-end
   cd /srv/sites/tiles
   port=$(grep -oE '127\.0\.0\.1:[0-9]+' docker-compose.yml | cut -d: -f2)
   sed "s/127.0.0.1:8102/127.0.0.1:$port/" /tmp/back-end/deploy/tiles/docker-compose.yml > docker-compose.yml
   rm -rf tiles && cp -r /tmp/back-end/tiles tiles
   mkdir -p data
   chown -R github-deploy:github-deploy docker-compose.yml tiles data
   rm -rf /tmp/back-end
   ```

   Verify `/etc/caddy/sites/tiles.caddy` matches [deploy/tiles/tiles.caddy](../deploy/tiles/tiles.caddy) (with the allocated `$port` and `tls internal` on staging only).

3. Copy the off-server generated `.mbtiles` file from your machine to the VM:

   ```bash
   # On your machine:
   scp tiles/data/alps.mbtiles <user>@<vm-host>:/tmp/alps.mbtiles

   # On the VM, as root:
   mv /tmp/alps.mbtiles /srv/sites/tiles/data/alps.mbtiles
   chown github-deploy:github-deploy /srv/sites/tiles/data/alps.mbtiles
   chmod 644 /srv/sites/tiles/data/alps.mbtiles
   ```

4. Build and start the stack:

   ```bash
   cd /srv/sites/tiles
   sudo -u github-deploy docker compose up -d --build
   ```

5. DNS: at Hostinger, add an `A` record for `tiles.staging` (pointing to the staging VM) and `tiles` (pointing to the production VM `83.228.197.205`).

6. Smoke-test from outside:

   ```bash
   # Staging (from EPFL network, internal CA):
   curl -k -I https://tiles.staging.campusmotion.ch/styles/dark/14/8491/5794.png
   curl -k -I https://tiles.staging.campusmotion.ch/styles/standard/14/8491/5794.png

   # Production:
   curl -I https://tiles.campusmotion.ch/styles/dark/14/8491/5794.png
   curl -I https://tiles.campusmotion.ch/styles/standard/14/8491/5794.png
   ```

## 4. Refreshing map data (every 3-6 months)

Regenerate `alps.mbtiles` off-server with `./tiles/build-mbtiles.sh alps`, then swap the file atomically and purge the nginx disk cache so updated tiles are served immediately:

```bash
# On your machine:
scp tiles/data/alps.mbtiles <user>@<vm-host>:/tmp/alps.mbtiles.new

# On the staging VM (Campus-Motion/deploy + Caddy), as root:
cd /srv/sites/tiles
install -m 644 -o github-deploy -g github-deploy /tmp/alps.mbtiles.new data/alps.mbtiles.new
rm -f /tmp/alps.mbtiles.new
mv -f data/alps.mbtiles.new data/alps.mbtiles
sudo -u github-deploy docker compose restart tileserver
sudo -u github-deploy docker compose exec tiles-cache sh -c 'rm -rf /var/cache/nginx/tiles/*'
sudo -u github-deploy docker compose restart tiles-cache
```

> **Note (current production VM `83.228.197.205`):** Until production is migrated to `Campus-Motion/deploy` and Caddy, Docker runs via Ubuntu Snap (which restricts bind mounts to `/home`), so the stack lives in `/home/ubuntu/tiles` behind host Nginx (`/etc/nginx/sites-available/tiles`) and Certbot. Use `/home/ubuntu/tiles`, `install -m 644 -o ubuntu -g ubuntu ...`, and `sudo docker compose ...` instead of `/srv/sites/tiles` and `sudo -u github-deploy` when refreshing production.

## Attribution

Map data is provided by OpenStreetMap contributors (ODbL) using OpenMapTiles styles (BSD-3-Clause / CC-BY). Clients displaying these tiles must retain the `© OpenStreetMap contributors` attribution.
