import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [, , outDirArg, icnsFileArg] = process.argv;

if (!outDirArg || !icnsFileArg) {
  console.error('Usage: node scripts/create-macos-icon.mjs <iconset-dir> <icns-file>');
  process.exit(1);
}

const outDir = path.resolve(outDirArg);
const icnsFile = path.resolve(icnsFileArg);
await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="body" x1="216" y1="120" x2="808" y2="904" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#f7fbff"/>
      <stop offset="0.52" stop-color="#d8e6f2"/>
      <stop offset="1" stop-color="#90a6ba"/>
    </linearGradient>
    <linearGradient id="edge" x1="260" y1="240" x2="764" y2="812" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#6d8296"/>
    </linearGradient>
    <linearGradient id="accent" x1="312" y1="694" x2="712" y2="694" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#14b8a6"/>
      <stop offset="1" stop-color="#2563eb"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%">
      <feDropShadow dx="0" dy="34" stdDeviation="42" flood-color="#172033" flood-opacity="0.28"/>
    </filter>
  </defs>
  <rect width="1024" height="1024" rx="226" fill="#101828"/>
  <rect x="186" y="116" width="652" height="792" rx="122" fill="url(#body)" filter="url(#shadow)"/>
  <rect x="250" y="188" width="524" height="648" rx="78" fill="none" stroke="url(#edge)" stroke-width="24"/>
  <circle cx="512" cy="444" r="146" fill="#eef6ff" stroke="#7b8fa3" stroke-width="28"/>
  <circle cx="512" cy="444" r="48" fill="#62788c"/>
  <rect x="312" y="660" width="400" height="68" rx="34" fill="url(#accent)"/>
  <circle cx="650" cy="694" r="17" fill="#d9fff8"/>
</svg>`;

const sizes = [
  ['icon_16x16.png', 16, 'icp4'],
  ['icon_16x16@2x.png', 32, 'icp5'],
  ['icon_32x32.png', 32, 'icp5'],
  ['icon_32x32@2x.png', 64, 'icp6'],
  ['icon_128x128.png', 128, 'ic07'],
  ['icon_128x128@2x.png', 256, 'ic08'],
  ['icon_256x256.png', 256, 'ic08'],
  ['icon_256x256@2x.png', 512, 'ic09'],
  ['icon_512x512.png', 512, 'ic09'],
  ['icon_512x512@2x.png', 1024, 'ic10'],
];

const rendered = await Promise.all(
  sizes.map(async ([name, size, type]) => {
    const png = await sharp(Buffer.from(svg))
      .resize(size, size)
      .png()
      .toBuffer();

    await fs.writeFile(path.join(outDir, name), png);
    return { type, png };
  }),
);

const chunks = rendered.map(({ type, png }) => {
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, 'ascii');
  header.writeUInt32BE(png.length + 8, 4);
  return Buffer.concat([header, png]);
});

const totalLength = chunks.reduce((length, chunk) => length + chunk.length, 8);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write('icns', 0, 4, 'ascii');
icnsHeader.writeUInt32BE(totalLength, 4);

await fs.mkdir(path.dirname(icnsFile), { recursive: true });
await fs.writeFile(icnsFile, Buffer.concat([icnsHeader, ...chunks], totalLength));
