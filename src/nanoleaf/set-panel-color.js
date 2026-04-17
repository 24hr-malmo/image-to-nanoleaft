module.exports = (fetch) => async (panelId, red, green, blue, extra) => {

    // Signatures supported:
    //   setPanelColor(panelId, r, g, b)
    //     -> single panel, single frame
    //   setPanelColor([{panelId, r, g, b}, ...])
    //     -> batched single-frame
    //   setPanelColor([{panelId, frames: [{r, g, b, transitionTime}, ...]}, ...], { loop })
    //     -> batched multi-frame animation (any per-panel frames array length is allowed,
    //        but Nanoleaf animations expect the same numFrames across all panels)

    let animData = '';
    let options = {};

    if (Array.isArray(panelId)) {
        options = red || {};
        const panels = panelId;

        // Detect animation mode: any entry carrying a `frames` array.
        const animated = panels.some(p => Array.isArray(p.frames) && p.frames.length > 0);

        if (animated) {
            const parts = [String(panels.length)];
            panels.forEach(p => {
                const frames = p.frames || [{ r: p.r, g: p.g, b: p.b, transitionTime: 1 }];
                parts.push(String(p.panelId));
                parts.push(String(frames.length));
                frames.forEach(f => {
                    const tt = Math.max(1, Math.round(f.transitionTime || 1));
                    parts.push(`${f.r} ${f.g} ${f.b} 0 ${tt}`);
                });
            });
            animData = parts.join(' ');
        } else {
            animData = panels.length + ' ' + panels.map(({ panelId, r, g, b }) => `${panelId} 1 ${r} ${g} ${b} 0 1`).join(' ');
        }
    } else {
        options = extra || {};
        animData = `1 ${panelId} 1 ${red} ${green} ${blue} 0 0 1`;
    }

    const loop = !!options.loop;

    if (!options.silent) {
        console.log('setPanelColor', animData.length > 200 ? `${animData.slice(0, 200)}...(${animData.length} bytes)` : animData);
    }

    const result = await fetch.put('/effects', {
        write: {
            command: 'display',
            animType: 'static',
            animData,
            loop,
            palette: [],
        }
    });
    if (!options.silent) {
        console.log(result.status);
    }

    return result;
};
