import fs from 'node:fs';
import path from 'node:path';

/**
 * Patches upstream OpenMapTiles style-local.json files so tileserver-gl
 * serves everything offline from the mounted alps.mbtiles and Noto Sans fonts.
 *
 * Usage: node patch-styles.mjs <stylesDir>
 */

const FONT_MAP = new Map([
  ['Metropolis Regular', 'Noto Sans Regular'],
  ['Metropolis Light', 'Noto Sans Regular'],
  ['Metropolis Medium Italic', 'Noto Sans Italic'],
  ['Metropolis Light Italic', 'Noto Sans Italic'],
  ['Metropolis Bold', 'Noto Sans Bold'],
]);

const ALLOWED_FONTS = new Set([
  'Noto Sans Regular',
  'Noto Sans Italic',
  'Noto Sans Bold',
]);

const stylesDir = process.argv[2];
if (!stylesDir) {
  console.error('Usage: node patch-styles.mjs <stylesDir>');
  process.exit(1);
}

for (const styleName of ['dark-matter', 'osm-bright']) {
  const dir = path.join(stylesDir, styleName);
  const inputPath = path.join(dir, 'style-local.json');
  const outputPath = path.join(dir, 'style.json');

  const style = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

  if (!style.sources || !style.sources.openmaptiles) {
    throw new Error(`${inputPath} is missing sources.openmaptiles`);
  }

  style.sources.openmaptiles.url = 'mbtiles://{alps}';
  style.sprite = '{styleJsonFolder}/sprite';
  style.glyphs = '{fontstack}/{range}.pbf';

  for (const layer of style.layers ?? []) {
    const fonts = layer.layout?.['text-font'];
    if (!Array.isArray(fonts)) continue;

    const mapped = [];
    for (const font of fonts) {
      const nextFont = FONT_MAP.get(font) ?? font;
      if (!ALLOWED_FONTS.has(nextFont)) {
        throw new Error(
          `${styleName}: unsupported font "${nextFont}" in layer "${layer.id}"`,
        );
      }
      if (!mapped.includes(nextFont)) {
        mapped.push(nextFont);
      }
    }
    layer.layout['text-font'] = mapped;
  }

  const serialized = `${JSON.stringify(style, null, 2)}\n`;
  if (/https?:\/\//i.test(serialized)) {
    throw new Error(`${styleName}: unexpected external HTTP(S) URL in style.json`);
  }

  fs.writeFileSync(outputPath, serialized, 'utf8');
  console.log(`Patched ${outputPath}`);
}
