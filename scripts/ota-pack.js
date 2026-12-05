/* Empaqueta public/ en un zip para OTA, calcula el sha256 y actualiza
 * docs/latest.json. El zip se sube como asset de un release de GitHub.
 *
 * Uso: node scripts/ota-pack.js 1.0.1
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ZipArchive } = require('archiver');

const version = process.argv[2];
if (!version) {
  console.error('Falta la versión. Ej: node scripts/ota-pack.js 1.0.1');
  process.exit(1);
}

const root = path.join(__dirname, '..');
const publicDir = path.join(root, 'public');
const outDir = path.join(root, 'ota');
const zipPath = path.join(outDir, 'bundle.zip');

fs.mkdirSync(outDir, { recursive: true });
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

const output = fs.createWriteStream(zipPath);
const archive = new ZipArchive({ zlib: { level: 9 } });

output.on('close', () => {
  const buf = fs.readFileSync(zipPath);
  const checksum = crypto.createHash('sha256').update(buf).digest('hex');
  const url = 'https://github.com/dxdydc/personal-app/releases/download/ota-v' + version + '/bundle.zip';

  fs.writeFileSync(
    path.join(root, 'docs', 'latest.json'),
    JSON.stringify({ version, url, checksum }, null, 1) + '\n'
  );

  console.log('Zip: ' + zipPath + ' (' + buf.length + ' bytes)');
  console.log('Checksum: ' + checksum);
  console.log('Sube el zip con:');
  console.log('  gh release create ota-v' + version + ' ota/bundle.zip --title "OTA ' + version + '"');
  console.log('Luego: git add docs/latest.json && git commit -m "OTA ' + version + '" && git push');
});

archive.on('error', (err) => { throw err; });
archive.pipe(output);
archive.glob('**/*', { cwd: publicDir, ignore: ['agenda-seed.json', 'agenda.enc.json'] });
archive.finalize();
