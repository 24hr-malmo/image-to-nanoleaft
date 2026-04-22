const jimp = require('jimp');
const zeroFill = require('zero-fill');
const { parseGIF, decompressFrames } = require('gifuct-js');

const nanoleaf = require('./nanoleaf');

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const isGifBuffer = (buf) => {
    if (!Buffer.isBuffer(buf) || buf.length < 6) return false;
    // "GIF87a" or "GIF89a"
    return buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
};

const createMatrixControl = (options) => {

    const clients = options.controllers.reduce((all, controller) => {
        all[controller.id] = nanoleaf(controller);
        return all;
    }, {});

    let matrixRows = options.matrix.split('\n');
    matrixRows = matrixRows
        .map(row => row.replace(/(^\s+|\s+$)/g, ''))
        .filter(row => row !== '')
        .map(row => row.replace(/\s+/g, ' '));

    const matrixControlList = {};
    // Flat list of all cells with their clientId/panelId/calibration, used by
    // drawAnimation() which needs to build full frame arrays per panel.
    const cells = [];

    let maxX = 0;
    let maxY = 0;

    let debug = [];
    let buffer = [];
    let useBuffer = options.buffer;

    matrixRows.forEach((row, y) => {
        const items = row.split(' ');
        maxY = y;
        items.forEach((column, x) => {
            maxX = x;
            let [clientId, panelId, calibrationColor] = column.split(':');
            panelId = parseInt(panelId, 10);
            debug.push(`${x},${y}-${zeroFill(5, panelId, ' ')}:${clientId}`);
            cells.push({ x, y, clientId, panelId, calibrationColor });
            matrixControlList[`${x},${y}`] = async (r, g, b) => {
                if (calibrationColor) {
                    [r, g, b] = calibrationColor.split(',');
                }
                if (useBuffer) {
                    buffer.push({ clientId, panelId, r, g, b });
                    return;
                }
                await wait(50);
                return await clients[clientId].setPanelColor(panelId, r, g, b);
            };
        });
    });

    return {
        width: maxX + 1,
        height: maxY + 1,
        cells,
        setColor: async (x, y, r, g, b) => {
            try {
                await matrixControlList[`${x},${y}`](r, g, b);
                if (!useBuffer) {
                    console.log('\tOK', x, y, r, g, b);
                }
            } catch (err) {
                console.log('\tError with', x, y, err.code);
            }
        },
        controllers: clients,
        render: async () => {
            const panels = buffer.reduce((all, panel) => {
                all[panel.clientId] = all[panel.clientId] || [];
                all[panel.clientId].push(panel);
                return all;
            }, {});
            const all = Object.entries(panels).map(([clientId, panelData]) => {
                return clients[clientId].setPanelColor(panelData);
            });
            buffer = [];
            return Promise.all(all);
        }
    };

};

exports.createMatrixControl = createMatrixControl;

exports.getPanelIds = async (options) => {

    const matrixControl = createMatrixControl(options);
    const ids = Object.keys(matrixControl.controllers);

    const panels = {};

    for (let i = 0, ii = ids.length; i < ii; i++) {
        const id = ids[i];
        const result = await matrixControl.controllers[id].getInfo();
        const panelIds = result.panelLayout.layout.positionData.map(data => data.panelId);
        panels[id] = panelIds;
    }

    return panels;

};

exports.getTokens = async (options) => {

    const matrixControl = createMatrixControl(options);
    const ids = Object.keys(matrixControl.controllers);

    const tokens = {};

    for (let i = 0, ii = ids.length; i < ii; i++) {
        const id = ids[i];
        const result = await matrixControl.controllers[id].getToken();
        tokens[id] = result;
    }

    return tokens;

};

exports.draw = async (options, imageSource) => {

    const matrixControl = createMatrixControl(options);

    let image = await jimp.read(imageSource);
    image = await image.resize(matrixControl.width, matrixControl.height, jimp.RESIZE_BILINEAR);

    let x = 0;
    let y = 0;

    for (let idx = 0, idxx = 4 * image.bitmap.width * image.bitmap.height; idx < idxx; idx += 4) {

        const position = idx / 4;

        let red = image.bitmap.data[idx + 0];
        let green = image.bitmap.data[idx + 1];
        let blue = image.bitmap.data[idx + 2];
        // let alpha = image.bitmap.data[idx + 3];

        x = position % image.bitmap.width;
        y = Math.floor(position / image.bitmap.width);
        await matrixControl.setColor(x, y, red, green, blue);

    }

    return matrixControl;

};

// Composite a decoded GIF frame's RGBA patch onto the persistent canvas,
// honoring disposal methods. Returns a Jimp snapshot of the canvas after
// the frame has been composited.
const compositeFrame = (canvas, frame, previousCanvas) => {
    const { left, top, width, height } = frame.dims;
    const patch = frame.patch;

    // Save the pre-frame state if the NEXT frame's disposal will want to
    // restore to this point (disposalType 3 = restore to previous).
    const snapshotBeforeDraw = canvas.clone();

    for (let i = 0; i < patch.length; i += 4) {
        const r = patch[i];
        const g = patch[i + 1];
        const b = patch[i + 2];
        const a = patch[i + 3];
        if (a === 0) continue; // transparent: keep existing pixel
        const px = (i / 4) % width;
        const py = Math.floor((i / 4) / width);
        const cx = left + px;
        const cy = top + py;
        if (cx < 0 || cy < 0 || cx >= canvas.bitmap.width || cy >= canvas.bitmap.height) continue;
        canvas.setPixelColor(jimp.rgbaToInt(r, g, b, 255), cx, cy);
    }

    const rendered = canvas.clone();

    // Apply disposal AFTER rendering, so the NEXT frame starts from the
    // correct baseline.
    const disposal = frame.disposalType || 0;
    if (disposal === 2) {
        // Restore to background: clear the frame region to transparent/background.
        for (let py = 0; py < height; py++) {
            for (let px = 0; px < width; px++) {
                const cx = left + px;
                const cy = top + py;
                if (cx < 0 || cy < 0 || cx >= canvas.bitmap.width || cy >= canvas.bitmap.height) continue;
                canvas.setPixelColor(0x00000000, cx, cy);
            }
        }
    } else if (disposal === 3) {
        // Restore to previous (pre-frame) state.
        canvas.blit(snapshotBeforeDraw, 0, 0);
    }
    // disposal 0/1: leave as-is.

    return rendered;
};

const trimEvenly = (arr, maxLen) => {
    if (arr.length <= maxLen) return arr;
    const out = [];
    const step = arr.length / maxLen;
    for (let i = 0; i < maxLen; i++) {
        out.push(arr[Math.floor(i * step)]);
    }
    return out;
};

exports.drawAnimation = async (options, gifSource, opts = {}) => {

    const {
        loop = true,
        minDelayMs = 100,
        maxFrames = 120,
        syncPrerollMs = 500,
    } = opts;

    // Normalize source to a Buffer so we can both sniff magic bytes and hand
    // it to gifuct-js (which wants an ArrayBuffer).
    let buffer;
    if (Buffer.isBuffer(gifSource)) {
        buffer = gifSource;
    } else if (gifSource instanceof ArrayBuffer) {
        buffer = Buffer.from(gifSource);
    } else {
        // Fallback: let Jimp handle it as a still image (URL/path).
        return exports.draw(options, gifSource);
    }

    if (!isGifBuffer(buffer)) {
        // Not a GIF: fall through to the still-image path.
        return exports.draw(options, buffer);
    }

    const matrixControl = createMatrixControl(options);
    const W = matrixControl.width;
    const H = matrixControl.height;

    // Decode GIF. gifuct-js wants an ArrayBuffer.
    const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const gif = parseGIF(ab);
    const rawFrames = decompressFrames(gif, true);

    if (rawFrames.length === 0) {
        throw new Error('GIF contains no frames');
    }

    const gifW = gif.lsd.width;
    const gifH = gif.lsd.height;

    // Composite frames onto a persistent canvas to handle disposal correctly.
    const canvas = new jimp(gifW, gifH, 0x00000000);
    let rendered = rawFrames.map(frame => ({
        snapshot: compositeFrame(canvas, frame, null),
        // gifuct-js delay is in ms (already converted from GIF's centiseconds).
        delayMs: Math.max(minDelayMs, frame.delay || minDelayMs),
    }));

    rendered = trimEvenly(rendered, maxFrames);

    // Resize each rendered frame to the panel matrix size.
    const resized = await Promise.all(rendered.map(async ({ snapshot, delayMs }) => {
        const img = snapshot.clone();
        if (img.bitmap.width !== W || img.bitmap.height !== H) {
            img.resize(W, H, jimp.RESIZE_BILINEAR);
        }
        return { img, delayMs };
    }));

    // Build per-cell frame lists.
    const panelsByClient = {};
    matrixControl.cells.forEach(cell => {
        const { x, y, clientId, panelId, calibrationColor } = cell;

        const frames = resized.map(({ img, delayMs }) => {
            let r, g, b;
            if (calibrationColor) {
                const parts = calibrationColor.split(',').map(v => parseInt(v, 10));
                r = parts[0]; g = parts[1]; b = parts[2];
            } else {
                const idx = (y * img.bitmap.width + x) * 4;
                r = img.bitmap.data[idx + 0];
                g = img.bitmap.data[idx + 1];
                b = img.bitmap.data[idx + 2];
            }
            return { r, g, b, transitionTime: Math.max(1, Math.round(delayMs / 100)) };
        });

        // Prepend a sync preroll frame to absorb PUT-spread across controllers.
        if (syncPrerollMs > 0 && frames.length > 0) {
            const first = frames[0];
            frames.unshift({
                r: first.r,
                g: first.g,
                b: first.b,
                transitionTime: Math.max(1, Math.round(syncPrerollMs / 100)),
            });
        }

        panelsByClient[clientId] = panelsByClient[clientId] || [];
        panelsByClient[clientId].push({ panelId, frames });
    });

    // Parallel upload: one PUT per controller.
    const calls = Object.entries(panelsByClient).map(([clientId, panelData]) => {
        return matrixControl.controllers[clientId].setPanelColor(panelData, { loop, silent: true });
    });

    await Promise.all(calls);

    return matrixControl;
};
