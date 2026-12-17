// SPDX-License-Identifier: GPL-2.0-or-later
//
// Titlebar background color sampler for seamless button overwriting.
// Pure color math (medoid selection, luminance) is exported for unit testing;
// the Shell.Screenshot.pick_color sampler verifies actor ownership before
// reading so obscured windows or our own overlay are never sampled.

/**
 * Computes WCAG relative luminance in 0..1 for an 8-bit RGB object.
 *
 * @param {{r: number, g: number, b: number}} rgb 0..255 channels
 * @returns {number} luminance 0..1
 */
export function relativeLuminance({r, g, b}) {
    const lin = c => {
        const s = Math.max(0, Math.min(255, c)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * @param {{r: number, g: number, b: number}} rgb 0..255 channels
 * @returns {boolean} true if color is perceptually dark
 */
export function isDarkColor(rgb) {
    return relativeLuminance(rgb) < 0.36;
}

/**
 * Formats an RGB object as a CSS rgb(...) string.
 *
 * @param {{r: number, g: number, b: number}} rgb
 * @returns {string}
 */
export function rgbToCss({r, g, b}) {
    const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
    return `rgb(${clamp(r)}, ${clamp(g)}, ${clamp(b)})`;
}

/**
 * Selects the medoid color from a list of RGB samples (the sample with minimum
 * sum of L1 distances to all other samples). Immune to 1-2 outlier samples
 * hitting a tab edge, icon stroke or text pixel.
 *
 * @param {Array<{r: number, g: number, b: number}>} samples
 * @returns {{r: number, g: number, b: number}|null}
 */
export function selectMedoidColor(samples) {
    if (!Array.isArray(samples) || samples.length === 0)
        return null;
    if (samples.length === 1)
        return {...samples[0]};

    let best = samples[0];
    let bestScore = Infinity;
    for (let i = 0; i < samples.length; i++) {
        const a = samples[i];
        let score = 0;
        for (let j = 0; j < samples.length; j++) {
            if (i === j)
                continue;
            const b = samples[j];
            score += Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
        }
        if (score < bestScore) {
            bestScore = score;
            best = a;
        }
    }
    return {
        r: Math.round(best.r),
        g: Math.round(best.g),
        b: Math.round(best.b),
    };
}

function pickOnePixel(screenshot, x, y) {
    return new Promise(resolve => {
        try {
            screenshot.pick_color(x, y, (_src, res) => {
                try {
                    const [ok, color] = screenshot.pick_color_finish(res);
                    if (ok && color) {
                        resolve({
                            r: Math.round(color.red),
                            g: Math.round(color.green),
                            b: Math.round(color.blue),
                        });
                    } else {
                        resolve(null);
                    }
                } catch {
                    resolve(null);
                }
            });
        } catch {
            resolve(null);
        }
    });
}

/**
 * Samples the visible titlebar color of a MetaWindowActor using Shell.Screenshot.
 * Only reads points where Clutter picking confirms the stage pixel belongs to
 * `windowActor` (not another window and not our own overlay).
 *
 * @param {object} deps {Clutter, Shell}
 * @param {object} windowActor Meta.WindowActor
 * @param {Array<{x: number, y: number}>} points stage coordinates to sample
 * @returns {Promise<{r: number, g: number, b: number}|null>}
 */
export async function sampleWindowTitlebarColor({Clutter, Shell}, windowActor, points) {
    if (!windowActor || !Array.isArray(points) || points.length === 0)
        return null;

    const stage = global.stage;
    const [stageW, stageH] = stage.get_size();
    const validPoints = [];

    for (const pt of points) {
        if (pt.x < 0 || pt.y < 0 || pt.x >= stageW || pt.y >= stageH)
            continue;
        let picked = null;
        try {
            picked = stage.get_actor_at_pos(Clutter.PickMode.ALL, pt.x, pt.y);
        } catch {
            continue;
        }
        if (picked && (picked === windowActor || windowActor.contains(picked)))
            validPoints.push(pt);
    }

    if (validPoints.length === 0)
        return null;

    const screenshot = new Shell.Screenshot();
    const samples = [];
    for (const pt of validPoints) {
        // eslint-disable-next-line no-await-in-loop
        const rgb = await pickOnePixel(screenshot, pt.x, pt.y);
        if (rgb)
            samples.push(rgb);
    }
    return selectMedoidColor(samples);
}
