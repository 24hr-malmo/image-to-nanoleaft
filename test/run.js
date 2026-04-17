// Test harness for @24hr/image-to-nanoleaf v0.8.0
//
// Mocks node-fetch so no real HTTP calls are made. Feeds real GIF fixtures
// through the public API and asserts on the captured PUT bodies.
//
// Run:  node test/run.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');

// --- Mock node-fetch BEFORE requiring the library ------------------------
const captured = [];
const nodeFetchPath = require.resolve('node-fetch');
const mockFetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    captured.push({ url, method: init && init.method, body });
    return {
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
    };
};
require.cache[nodeFetchPath] = {
    id: nodeFetchPath,
    filename: nodeFetchPath,
    loaded: true,
    exports: mockFetch,
};

// Silence the library's own console.log spam during tests.
const origLog = console.log;
console.log = () => {};
const say = (...args) => origLog(...args);

const imageToNanoleaf = require('..'); // /src/index.js

// ---- Helpers ------------------------------------------------------------

const loadFixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));

const baseOptions = (matrix) => ({
    controllers: [
        { id: 'p1', token: 'tok1', ip: '10.0.0.1' },
        { id: 'p2', token: 'tok2', ip: '10.0.0.2' },
    ],
    matrix,
});

// A 2x2 matrix split across two controllers.
const matrix2x2 = `
    p1:11 p1:12
    p2:21 p2:22
`;

// A 2x2 matrix with a calibration color override on panel 12.
const matrix2x2Calibrated = `
    p1:11 p1:12:7,8,9
    p2:21 p2:22
`;

// Parse an animData string into panel descriptors:
//   numPanels, then for each panel: panelId numFrames (r g b w tt)*numFrames
const parseAnimData = (animData) => {
    const tokens = animData.trim().split(/\s+/).map(Number);
    let i = 0;
    const numPanels = tokens[i++];
    const panels = [];
    for (let p = 0; p < numPanels; p++) {
        const panelId = tokens[i++];
        const numFrames = tokens[i++];
        const frames = [];
        for (let f = 0; f < numFrames; f++) {
            const r = tokens[i++];
            const g = tokens[i++];
            const b = tokens[i++];
            const w = tokens[i++];
            const tt = tokens[i++];
            frames.push({ r, g, b, w, tt });
        }
        panels.push({ panelId, numFrames, frames });
    }
    return { numPanels, panels, trailing: tokens.slice(i) };
};

// ---- Test runner --------------------------------------------------------

let passed = 0;
let failed = 0;
const results = [];

const test = async (name, fn) => {
    captured.length = 0;
    try {
        await fn();
        results.push({ name, ok: true });
        passed++;
        say(`  PASS  ${name}`);
    } catch (err) {
        results.push({ name, ok: false, err });
        failed++;
        say(`  FAIL  ${name}`);
        say('        ' + (err.stack || err.message).split('\n').slice(0, 6).join('\n        '));
    }
};

// ---- Tests --------------------------------------------------------------

(async () => {

say('\n--- drawAnimation tests ---\n');

await test('1. single-frame GIF produces 1 animation frame + preroll = 2 frames per panel', async () => {
    const gif = loadFixture('single-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 500, minDelayMs: 100 });

    assert.strictEqual(captured.length, 2, 'should PUT once per controller');

    const parsed = parseAnimData(captured[0].body.write.animData);
    assert.strictEqual(parsed.numPanels, 2, 'p1 covers 2 panels');
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 2, 'expect 1 real + 1 preroll');
        // Both frames should be red
        p.frames.forEach(f => {
            assert.strictEqual(f.r, 255);
            assert.strictEqual(f.g, 0);
            assert.strictEqual(f.b, 0);
            assert.strictEqual(f.w, 0, 'white channel always 0');
        });
        // Preroll first with tt=5 (500ms / 100ms)
        assert.strictEqual(p.frames[0].tt, 5, 'preroll tt=500ms/100ms=5');
        // Real frame tt=1 (100ms)
        assert.strictEqual(p.frames[1].tt, 1);
    });
});

await test('2. two-frame GIF produces preroll + 2 frames with correct colors', async () => {
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 500, minDelayMs: 100 });

    assert.strictEqual(captured.length, 2);
    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 3, 'preroll + 2 real');
        // Preroll is red (copy of first real frame)
        assert.deepStrictEqual([p.frames[0].r, p.frames[0].g, p.frames[0].b], [255, 0, 0]);
        assert.strictEqual(p.frames[0].tt, 5, 'preroll 500ms');
        // Real frame 1: red
        assert.deepStrictEqual([p.frames[1].r, p.frames[1].g, p.frames[1].b], [255, 0, 0]);
        assert.strictEqual(p.frames[1].tt, 1, '100ms');
        // Real frame 2: blue
        assert.deepStrictEqual([p.frames[2].r, p.frames[2].g, p.frames[2].b], [0, 0, 255]);
        assert.strictEqual(p.frames[2].tt, 1);
    });
});

await test('3. non-GIF buffer falls through to draw() (no multi-frame animData)', async () => {
    const png = loadFixture('non-gif.png');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), png);

    // draw() uses buffer:false by default -> sends one PUT per pixel with
    // a wait(50) between them. With 4 pixels that's 4 PUTs. No multi-frame
    // animData should appear.
    assert.ok(captured.length >= 1, 'should have sent at least one PUT');
    captured.forEach(c => {
        const parsed = parseAnimData(c.body.write.animData);
        // Single-panel single-frame form: "1 <panelId> 1 r g b 0 0 1"
        // (Note: the legacy single-panel form includes an extra trailing byte)
        parsed.panels.forEach(p => {
            assert.strictEqual(p.numFrames, 1, 'non-GIF should not produce multi-frame animData');
        });
    });
});

await test('4. maxFrames trims 200-frame GIF down to cap', async () => {
    const gif = loadFixture('many-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, {
        syncPrerollMs: 0,
        minDelayMs: 100,
        maxFrames: 30,
    });

    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 30, 'trimmed to maxFrames');
    });
});

await test('5. syncPrerollMs=0 disables preroll frame', async () => {
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0, minDelayMs: 100 });

    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 2, '2 real frames, no preroll');
        assert.deepStrictEqual([p.frames[0].r, p.frames[0].g, p.frames[0].b], [255, 0, 0]);
        assert.deepStrictEqual([p.frames[1].r, p.frames[1].g, p.frames[1].b], [0, 0, 255]);
    });
});

await test('6. calibrationColor overrides every frame for that panel', async () => {
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2Calibrated), gif, { syncPrerollMs: 0, minDelayMs: 100 });

    // p1 controller has panels 11 (normal) and 12 (calibrated to 7,8,9)
    const parsedP1 = parseAnimData(captured[0].body.write.animData);
    const panel11 = parsedP1.panels.find(p => p.panelId === 11);
    const panel12 = parsedP1.panels.find(p => p.panelId === 12);

    // Panel 11: normal frames (red, blue)
    assert.deepStrictEqual([panel11.frames[0].r, panel11.frames[0].g, panel11.frames[0].b], [255, 0, 0]);
    assert.deepStrictEqual([panel11.frames[1].r, panel11.frames[1].g, panel11.frames[1].b], [0, 0, 255]);

    // Panel 12: every frame forced to 7,8,9
    panel12.frames.forEach(f => {
        assert.strictEqual(f.r, 7);
        assert.strictEqual(f.g, 8);
        assert.strictEqual(f.b, 9);
    });
});

await test('7. minDelayMs clamps frame delays', async () => {
    // ten-frame-8x8.gif has delay=50ms per frame. With minDelayMs=200 the
    // clamped tt should be round(200/100)=2.
    const gif = loadFixture('ten-frame-8x8.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, {
        syncPrerollMs: 0,
        minDelayMs: 200,
    });

    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        p.frames.forEach(f => {
            assert.strictEqual(f.tt, 2, 'each frame should be clamped to 200ms=tt 2');
        });
    });
});

await test('8. 8x8 GIF is resized to match 2x2 matrix', async () => {
    const gif = loadFixture('ten-frame-8x8.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0, minDelayMs: 100 });

    const parsed = parseAnimData(captured[0].body.write.animData);
    assert.strictEqual(parsed.numPanels, 2, 'matrix still 2 panels per controller');
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 10, 'all 10 frames should be sent');
        // Colors will have been bilinearly resampled, but should be valid
        p.frames.forEach(f => {
            assert.ok(f.r >= 0 && f.r <= 255);
            assert.ok(f.g >= 0 && f.g <= 255);
            assert.ok(f.b >= 0 && f.b <= 255);
        });
    });
});

await test('9. loop option is propagated to the PUT body', async () => {
    const gif = loadFixture('two-frame.gif');

    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { loop: true, syncPrerollMs: 0 });
    captured.forEach(c => {
        assert.strictEqual(c.body.write.loop, true, 'loop should be true');
    });

    captured.length = 0;
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { loop: false, syncPrerollMs: 0 });
    captured.forEach(c => {
        assert.strictEqual(c.body.write.loop, false, 'loop should be false');
    });
});

await test('10. each controller gets exactly one PUT to /effects', async () => {
    const gif = loadFixture('five-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });

    assert.strictEqual(captured.length, 2, 'one PUT per controller');
    // Controllers may be called in parallel - check both IPs appear exactly once.
    const ips = captured.map(c => new URL(c.url).hostname).sort();
    assert.deepStrictEqual(ips, ['10.0.0.1', '10.0.0.2']);
    captured.forEach(c => {
        assert.ok(c.url.endsWith('/effects'), 'should PUT /effects');
        assert.strictEqual(c.method, 'PUT');
        assert.strictEqual(c.body.write.command, 'display');
        assert.strictEqual(c.body.write.animType, 'static');
    });
});

await test('11. animData format matches Nanoleaf spec exactly for known input', async () => {
    // Use two-frame GIF with syncPrerollMs=0 -> 2 frames per panel.
    // Build expected string manually: "2 <id1> 2 255 0 0 0 1 0 0 255 0 1 <id2> 2 255 0 0 0 1 0 0 255 0 1"
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, {
        syncPrerollMs: 0,
        minDelayMs: 100,
    });

    const p1 = captured.find(c => c.url.includes('10.0.0.1'));
    // p1 covers panels 11 and 12 (top row of matrix)
    const expected = '2 11 2 255 0 0 0 1 0 0 255 0 1 12 2 255 0 0 0 1 0 0 255 0 1';
    assert.strictEqual(p1.body.write.animData, expected);
});

await test('12. setPanelColor backwards-compat: single color signature still works', async () => {
    // Call the underlying panel client directly to make sure we didn't break
    // the existing draw() path.
    captured.length = 0;
    const control = await imageToNanoleaf.draw(baseOptions(matrix2x2), loadFixture('non-gif.png'));
    // draw() uses buffer:false by default, so each setColor triggers a PUT.
    // 4 pixels * 1 controller group -> up to 4 PUTs; all should be single-frame.
    captured.forEach(c => {
        const parsed = parseAnimData(c.body.write.animData);
        parsed.panels.forEach(p => {
            assert.strictEqual(p.numFrames, 1);
        });
    });
    assert.ok(captured.length > 0, 'draw() should still emit PUTs');
});

await test('13. drawAnimation returns a matrixControl object', async () => {
    const gif = loadFixture('two-frame.gif');
    const mc = await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });
    assert.strictEqual(typeof mc, 'object');
    assert.strictEqual(mc.width, 2);
    assert.strictEqual(mc.height, 2);
    assert.ok(typeof mc.setColor === 'function');
    assert.ok(Array.isArray(mc.cells));
});

await test('14. GIF with very short delays clamps at default minDelayMs=100', async () => {
    // ten-frame-8x8.gif has delay=50ms. Default minDelayMs=100 should clamp to tt=1.
    const gif = loadFixture('ten-frame-8x8.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });
    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        p.frames.forEach(f => {
            assert.strictEqual(f.tt, 1, '50ms clamped to 100ms -> tt=1');
        });
    });
});

await test('15. createMatrixControl is exported publicly', async () => {
    assert.strictEqual(typeof imageToNanoleaf.createMatrixControl, 'function');
    const mc = imageToNanoleaf.createMatrixControl(baseOptions(matrix2x2));
    assert.strictEqual(mc.width, 2);
    assert.strictEqual(mc.height, 2);
    assert.strictEqual(mc.cells.length, 4);
});

await test('16. disposal-type GIF composites without crashing', async () => {
    // disposal-bg.gif has frames with disposalType=2 (restore to background)
    // at different x/y positions. Just verify it parses & emits a valid
    // multi-frame animData without throwing.
    const gif = loadFixture('disposal-bg.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });
    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 3);
    });
});

await test('17. partial-frame GIF composites without crashing (handles out-of-bounds)', async () => {
    const gif = loadFixture('partial.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });
    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 2);
    });
});

await test('18. URL includes controller token', async () => {
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, { syncPrerollMs: 0 });
    const p1 = captured.find(c => c.url.includes('10.0.0.1'));
    const p2 = captured.find(c => c.url.includes('10.0.0.2'));
    assert.ok(p1.url.includes('/tok1/'), 'p1 URL should include tok1');
    assert.ok(p2.url.includes('/tok2/'), 'p2 URL should include tok2');
});

await test('19. maxFrames trimming is evenly distributed (first & last frame preserved)', async () => {
    const gif = loadFixture('many-frame.gif'); // 200 frames, red channel ramps 1..199
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif, {
        syncPrerollMs: 0,
        minDelayMs: 100,
        maxFrames: 10,
    });
    const parsed = parseAnimData(captured[0].body.write.animData);
    const panel = parsed.panels[0];
    assert.strictEqual(panel.numFrames, 10);
    // The first kept frame should be the original frame 0 (r=1).
    assert.strictEqual(panel.frames[0].r, 1, 'first kept frame = frame 0');
    // The red channel should be monotonically non-decreasing since ramp is linear.
    for (let i = 1; i < panel.frames.length; i++) {
        assert.ok(panel.frames[i].r >= panel.frames[i - 1].r,
            `red channel should not decrease: frame ${i} (${panel.frames[i].r}) < ${panel.frames[i-1].r}`);
    }
});

await test('20. default options produce sensible defaults (loop=true, preroll=500ms)', async () => {
    const gif = loadFixture('two-frame.gif');
    await imageToNanoleaf.drawAnimation(baseOptions(matrix2x2), gif); // no opts
    captured.forEach(c => {
        assert.strictEqual(c.body.write.loop, true, 'default loop=true');
    });
    const parsed = parseAnimData(captured[0].body.write.animData);
    parsed.panels.forEach(p => {
        assert.strictEqual(p.numFrames, 3, 'preroll + 2 real frames by default');
        assert.strictEqual(p.frames[0].tt, 5, 'default preroll is 500ms');
    });
});

await test('21. hacker-rain.gif: 10x10 animation through full 10x10 matrix works', async () => {
    // Build a full 10x10 single-controller matrix with panels 1..100.
    const rows = [];
    for (let y = 0; y < 10; y++) {
        const row = [];
        for (let x = 0; x < 10; x++) row.push('c1:' + (y * 10 + x + 1));
        rows.push(row.join(' '));
    }
    const matrix10 = rows.join('\n');

    const gif = loadFixture('hacker-rain.gif');
    const mc = await imageToNanoleaf.drawAnimation({
        controllers: [{ id: 'c1', token: 't', ip: '1.1.1.1' }],
        matrix: matrix10,
    }, gif, { syncPrerollMs: 500, minDelayMs: 100 });

    assert.strictEqual(mc.width, 10);
    assert.strictEqual(mc.height, 10);
    assert.strictEqual(captured.length, 1, 'one PUT for the only controller');

    const parsed = parseAnimData(captured[0].body.write.animData);
    assert.strictEqual(parsed.numPanels, 100, 'all 100 panels in animData');
    assert.strictEqual(parsed.panels[0].numFrames, 61, '60 frames + 1 preroll');

    // Every panel should show some green at some point during the animation.
    // (Rain passes through every column, and columns span all rows over 60 frames.)
    const greenPanels = parsed.panels.filter(p =>
        p.frames.some(f => f.g > 30 && f.r < 50 && f.b < 50)
    ).length;
    assert.strictEqual(greenPanels, 100, 'all panels should see green at some frame');

    // Frame 0 (after the preroll) should already have activity - not all-black.
    // The preroll is a copy of the first real frame, so frames[0] === frames[1]
    // in terms of color. Check the real frame 1 instead.
    const anyColumnLit = parsed.panels.some(p => p.frames[1].g > 30);
    assert.ok(anyColumnLit, 'first real frame should have at least one lit pixel');
});

// ---- Summary ------------------------------------------------------------

say(`\n--- ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);

})().catch(err => {
    origLog('Unhandled:', err);
    process.exit(1);
});
