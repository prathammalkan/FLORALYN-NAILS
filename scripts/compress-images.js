// scripts/compress-images.js
// Run once: node scripts/compress-images.js
// Compresses active studio & gallery images to web-optimized WebP versions.

const sharp  = require('sharp');
const path   = require('path');
const fs     = require('fs');

const IMAGES_DIR = path.join(__dirname, '..', 'images');

const tasks = [
  { src: 'logo.png',               dest: 'logo.webp',               width: 112,  height: 112,  quality: 82 },
  { src: 'studio-3d-props.jpg',    dest: 'studio-3d-props.webp',    width: 240,  height: 240,  quality: 80 },
  { src: 'hero-atelier.jpg',       dest: 'hero-atelier.webp',       width: 806,  height: 1080, quality: 80 },
  { src: 'art-lavender-velvet.jpg',dest: 'art-lavender-velvet.webp',width: 960,  height: 960,  quality: 80 },
  { src: 'art-bridal-pearl.jpg',   dest: 'art-bridal-pearl.webp',   width: 717,  height: 960,  quality: 80 },
  { src: 'art-french-rose.jpg',    dest: 'art-french-rose.webp',    width: 900,  height: 900,  quality: 80 },
  { src: 'studio-sanctuary.jpg',   dest: 'studio-sanctuary.webp',   width: 1100, height: 821,  quality: 80 },
  { src: 'sample1.jpg',            dest: 'sample1.webp',            width: 720,  height: 720,  quality: 78 },
  { src: 'sample5.jpg',            dest: 'sample5.webp',            width: 720,  height: 663,  quality: 78 },
];

async function main() {
  console.log('🌸 Floralyn — Image Compression\n');

  for (const task of tasks) {
    const srcPath  = path.join(IMAGES_DIR, task.src);
    const destPath = path.join(IMAGES_DIR, task.dest);

    if (!fs.existsSync(srcPath)) {
      console.warn(`  ⚠️  Skipping (not found): ${task.src}`);
      continue;
    }

    const srcStat   = fs.statSync(srcPath);
    const srcSizeKB = (srcStat.size / 1024).toFixed(0);

    try {
      await sharp(srcPath)
        .resize(task.width, task.height, { fit: 'cover', position: 'center' })
        .webp({ quality: task.quality, effort: 6 })
        .toFile(destPath);

      const destStat   = fs.statSync(destPath);
      const destSizeKB = (destStat.size / 1024).toFixed(0);
      const savedPct   = (100 - (destStat.size / srcStat.size) * 100).toFixed(0);

      console.log(`  ✅ ${task.src} (${srcSizeKB}KB) → ${task.dest} (${destSizeKB}KB) — ${savedPct}% smaller`);
    } catch (err) {
      console.error(`  ❌ Error compressing ${task.src}:`, err.message);
    }
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
