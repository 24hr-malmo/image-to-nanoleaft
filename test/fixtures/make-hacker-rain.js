// Generates a 10x10 "hacker rain" animated GIF: black background with
// small 1x1 green squares (drops) falling at different speeds per column,
// with a short fading trail behind each drop.
//
// Output: test/fixtures/hacker-rain.gif

const fs = require('fs');
const path = require('path');
const GIFEncoder = require('gifencoder');
const { createCanvas } = require('canvas');

const W = 10;
const H = 10;
const FRAMES = 60;
const FRAME_DELAY_MS = 120; // per-frame delay
const TRAIL = 3;            // number of fading trail pixels behind each drop
const SEED = 1337;

// Deterministic PRNG so regenerating the fixture gives identical bytes.
const mulberry32 = (a) => () => {
    let t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rand = mulberry32(SEED);

// One drop per column. Each column picks its own speed (cells per frame)
// and a random initial y so they don't all start aligned. Some columns
// start already on-screen so frame 0 is visually interesting.
const columns = [];
for (let x = 0; x < W; x++) {
    columns.push({
        x,
        // Speed in cells-per-frame. Mix of slow and fast.
        // Fractional speeds give the "different speeds" feel.
        speed: 0.25 + rand() * 0.9,   // ~0.25 .. 1.15 cells/frame
        // Spread starting y across the full vertical range so the first
        // frame already has activity throughout the column.
        y: -2 + rand() * (H + 2),
        // Small chance to respawn faster/slower after leaving the bottom
        respawnAbove: 3 + rand() * 6,
    });
}

const encoder = new GIFEncoder(W, H);
const outPath = path.join(__dirname, 'hacker-rain.gif');
encoder.createReadStream().pipe(fs.createWriteStream(outPath));

encoder.start();
encoder.setRepeat(0);            // 0 = loop forever
encoder.setDelay(FRAME_DELAY_MS);
encoder.setQuality(1);           // 1 = best (smallest color-cube error), important for 10x10

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

for (let f = 0; f < FRAMES; f++) {

    // Clear to black
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, H);

    for (const col of columns) {
        // Head drop: brightest green
        const headY = Math.floor(col.y);
        if (headY >= 0 && headY < H) {
            ctx.fillStyle = '#00ff00';
            ctx.fillRect(col.x, headY, 1, 1);
        }

        // Trail: fade from bright to dim green behind the head.
        // Values chosen for good separation when GIF-palette quantized.
        const TRAIL_SHADES = [192, 128, 64]; // one per trail step
        for (let t = 1; t <= TRAIL; t++) {
            const ty = headY - t;
            if (ty < 0 || ty >= H) continue;
            const shade = TRAIL_SHADES[t - 1];
            ctx.fillStyle = `rgb(0, ${shade}, 0)`;
            ctx.fillRect(col.x, ty, 1, 1);
        }

        // Advance drop by its column-specific speed
        col.y += col.speed;

        // Respawn above the top once it has fully left the bottom (head + trail gone)
        if (col.y - TRAIL > H + 1) {
            col.y = -col.respawnAbove;
            // Slightly jitter the speed on respawn to keep it varied over time
            col.speed = 0.25 + rand() * 0.9;
        }
    }

    // Push the frame to the encoder (pass the canvas context directly)
    encoder.addFrame(ctx);
}

encoder.finish();

console.log('Wrote', outPath);
console.log('Dimensions: 10x10, frames:', FRAMES, ', delay:', FRAME_DELAY_MS, 'ms/frame, loop: forever');
