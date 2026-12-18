// SPDX-License-Identifier: GPL-2.0-or-later

import {assert, assertDeepEqual, assertEqual, finish, test} from './harness.js';

import {
    BLOCK_BEGIN,
    BLOCK_END,
    DEFAULTS,
    buildGtk3Css,
    buildGtk4Css,
    darken,
    hexToRgbUnit,
    isHexColor,
    normalizeOptions,
    removeBlock,
    upsertBlock,
} from '../src/lib/css.js';
import {isDarkColor, relativeLuminance, rgbToCss, selectMedoidColor} from '../src/lib/colorSampler.js';
import {
    buildMenusFromGtkActions,
    findShortcutProfile,
    planPanelBarLayout,
    stripMnemonic,
} from '../src/lib/menuProfiles.js';
import {buildFirefoxCss, parseFirefoxProfilesIni} from '../src/lib/firefox.js';
import {
    INACTIVE_OPACITY,
    activeMonitorIndex,
    secondaryMenuWidth,
    secondaryMonitorIndices,
} from '../src/lib/monitorLayout.js';
import {
    FLATPAK_GTK3_TOKEN,
    FLATPAK_GTK4_TOKEN,
    addFlatpakFilesystems,
    removeFlatpakFilesystems,
} from '../src/lib/flatpak.js';
import {buttonOrderForCorner, isValidLayout, layoutSide, planApply, planRestore} from '../src/lib/layout.js';
import {
    findBuiltinPreset,
    normalizeAppKey,
    parseAppRules,
    sanitizeAppRule,
    serializeAppRules,
} from '../src/lib/presets.js';
import {classifyWindow, computeOverlayGeometry, resolveWindowOverlay} from '../src/lib/windowMatch.js';

// --- CSS & option validation ---
test('normalizeOptions rejects CSS injection in colours and clamps numbers', () => {
    const o = normalizeOptions({
        diameter: 99,
        spacing: -5,
        closeColor: '#FF0000; } body { display:none',
        minimizeColor: '#00ff00',
        maximizeColor: 'red',
        highContrast: true,
        symbols: 'hover',
        maximizeGlyph: 'plus',
    });
    assertEqual(o.diameter, 16);
    assertEqual(o.spacing, 6);
    assertEqual(o.closeColor, DEFAULTS.closeColor);
    assertEqual(o.minimizeColor, '#00FF00');
    assertEqual(o.maximizeColor, DEFAULTS.maximizeColor);
    assertEqual(o.symbols, 'always'); // high contrast forces symbols on
    assertEqual(o.maximizeGlyph, 'plus');
    assert(isHexColor('#12abEF'));
    assert(!isHexColor('#123'));
});

test('darken and hexToRgbUnit compute expected values', () => {
    assertEqual(darken('#FF0000', 0.5), '#800000');
    const [r, g, b] = hexToRgbUnit('#FF8000');
    assertEqual(r, 1);
    assert(Math.abs(g - 128 / 255) < 1e-6);
    assertEqual(b, 0);
});

test('GTK 4 and GTK 3 stylesheets include required selectors', () => {
    const css4 = buildGtk4Css({diameter: 14, spacing: 8});
    assert(css4.includes('windowcontrols > button.close > image'));
    assert(css4.includes('#FF5F57'));
    assert(css4.includes('-gtk-icon-filter: opacity(0)'));

    const css3 = buildGtk3Css({diameter: 14, spacing: 8, symbols: 'always'});
    assert(css3.includes('headerbar button.titlebutton.close image'));
    assert(css3.includes('radial-gradient'));
    assert(!css3.includes('\n    color: transparent;'));
});

test('upsertBlock and removeBlock preserve user content and detect malformed blocks', () => {
    const user = '@define-color x #123456;\n';
    const applied = upsertBlock(user, 'a { color: red; }\n');
    assert(!applied.malformed);
    assert(applied.text.includes(BLOCK_BEGIN));
    assert(applied.text.includes(BLOCK_END));
    assert(applied.text.startsWith(user));

    const removed = removeBlock(applied.text);
    assert(removed.found && !removed.malformed);
    assertEqual(removed.text, user);

    const broken = `${user}${BLOCK_BEGIN}\nbody {}`;
    const check = removeBlock(broken);
    assert(check.malformed);
    assertEqual(check.text, broken);
});

test('rejects nested, orphan and inline markers without changing any bytes', () => {
    for (const text of [
        `${BLOCK_BEGIN}\nuser {}\n${BLOCK_BEGIN}\ncss\n${BLOCK_END}\n`,
        `mine\n${BLOCK_END}\n`,
        `${BLOCK_BEGIN}\n${BLOCK_END.slice(0, -4)}\nuser {}\n${BLOCK_END}\n`,
        `${BLOCK_BEGIN}\nuser {}\n${BLOCK_BEGIN.slice(0, -4)}\n${BLOCK_END}\n`,
        `label {}${BLOCK_BEGIN}\n${BLOCK_END}`,
    ]) {
        assertEqual(removeBlock(text), {text, found: false, malformed: true});
        assertEqual(upsertBlock(text, 'new'), {text, malformed: true});
    }
    for (const original of ['mine', 'mine\r\n', ' ', 'mine\n\n'])
        assertEqual(removeBlock(upsertBlock(original, 'style').text).text, original);
});

test('matching an externally changed value relinquishes layout ownership', () => {
    const state = {valid: true, saved: 'appmenu:close', applied: 'close:'};
    const next = planApply({current: ':close', desired: ':close', state});
    assertEqual(planRestore({current: ':close', state: next.state}).write, null);
});

// --- Layout helpers ---
test('layout validation, side detection, button order and save/restore', () => {
    assert(isValidLayout('close,minimize,maximize:'));
    assert(isValidLayout(':minimize,maximize,close'));
    assert(!isValidLayout('close,unknown:'));
    assert(!isValidLayout('close'));

    assertEqual(layoutSide('close,minimize,maximize:'), 'left');
    assertEqual(layoutSide(':minimize,maximize,close'), 'right');
    assertDeepEqual(buttonOrderForCorner('close,minimize,maximize:', 'left'), ['close', 'minimize', 'maximize']);
    assertDeepEqual(buttonOrderForCorner('close,minimize,maximize:', 'right'), ['minimize', 'maximize', 'close']);

    const s0 = {valid: false, saved: '', applied: ''};
    const r1 = planApply({current: ':minimize,maximize,close', desired: 'close,minimize,maximize:', state: s0});
    assertEqual(r1.write, 'close,minimize,maximize:');
    assertEqual(r1.state.saved, ':minimize,maximize,close');

    const r2 = planRestore({current: 'close,minimize,maximize:', state: r1.state});
    assertEqual(r2.write, ':minimize,maximize,close');

    const r3 = planRestore({current: ':close', state: r1.state});
    assertEqual(r3.write, null); // user modified layout -> keep user choice
});

// --- Flatpak INI adapter ---
test('Flatpak override INI add/remove preserves unrelated sections and user entries', () => {
    const initial = '[Environment]\nFOO=bar\n\n[Context]\nfilesystems=home;xdg-config/gtk-3.0;\n';
    const added = addFlatpakFilesystems(initial, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN]);
    // gtk-3.0 is already granted (rw), so only gtk-4.0:ro should be added!
    assertDeepEqual(added.added, [FLATPAK_GTK4_TOKEN]);
    assert(added.text.includes('FOO=bar'));
    assert(added.text.includes('filesystems=home;xdg-config/gtk-3.0;xdg-config/gtk-4.0:ro;'));

    const removed = removeFlatpakFilesystems(added.text, added.added);
    assertDeepEqual(removed.removed, [FLATPAK_GTK4_TOKEN]);
    assert(!removed.empty);
    assertEqual(removed.text, initial);
});

test('Flatpak override creates from empty and cleans up to empty', () => {
    const added = addFlatpakFilesystems('', [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN]);
    assertDeepEqual(added.added, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN]);
    assert(added.text.includes('[Context]'));

    const removed = removeFlatpakFilesystems(added.text, added.added);
    assert(removed.empty);
    assertEqual(removed.text, '');
});

test('Flatpak round trips whitespace, comments, empty keys, missing delimiters and CRLF', () => {
    for (const initial of ['  \n# user\n[Environment]\nFOO=b', '[Context]', '[Context]\n',
        '[Context]\nfilesystems=\n', '[Context]\r\n  filesystems =home;other\r\n\r\n',
        '# mine\n[Context]\nfoo=bar\n[Other]\nend=1', '[Context]\nfilesystems=home']) {
        const {text, added} = addFlatpakFilesystems(initial, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN]);
        const partial = removeFlatpakFilesystems(text, [added[0]]);
        assertEqual(removeFlatpakFilesystems(partial.text, [added[1]]).text, initial);
    }
    const {text, added} = addFlatpakFilesystems('', [FLATPAK_GTK4_TOKEN]);
    const saved = text.replace('filesystems=', 'filesystems=other;');
    assertEqual(removeFlatpakFilesystems(saved, added).text, '[Context]\nfilesystems=other;\n');
});

test('Flatpak override respects explicit negation !xdg-config/gtk-4.0', () => {
    const initial = '[Context]\nfilesystems=!xdg-config/gtk-4.0;\n';
    const added = addFlatpakFilesystems(initial, [FLATPAK_GTK4_TOKEN]);
    assertDeepEqual(added.added, []);
    assertEqual(added.text, initial);
});

// --- Firefox adapter ---
test('Firefox userChrome.css and profiles.ini parser', () => {
    const css = buildFirefoxCss({diameter: 14, spacing: 8, closeColor: '#AA1122'});
    assert(css.includes('.titlebar-buttonbox .titlebar-close'));
    assert(css.includes('#AA1122'));
    assert(css.includes(':-moz-window-inactive'));


    const ini = `[General]
StartWithLastProfile=1

[Profile0]
Name=default-release
IsRelative=1
Path=abc123.default-release

[Profile1]
Name=custom
IsRelative=0
Path=/opt/ff-profile
`;
    const profiles = parseFirefoxProfilesIni(ini, '/home/user/.mozilla/firefox');
    assertDeepEqual(profiles, [
        '/home/user/.mozilla/firefox/abc123.default-release',
        '/opt/ff-profile',
    ]);
});

// --- Presets & rules ---
test('built-in presets resolve Chrome, T3 Code, Codex, Discord and Flatpak IDs', () => {
    assertEqual(findBuiltinPreset(['Google-chrome'])?.key, 'google-chrome');
    assertEqual(findBuiltinPreset(['com.google.Chrome'])?.key, 'google-chrome');
    assertEqual(findBuiltinPreset(['t3code'])?.preset.corner, 'left');
    assertEqual(findBuiltinPreset(['t3code'])?.preset.eraseOpposite, true);
    assertEqual(findBuiltinPreset(['ChatGPT'])?.preset.corner, 'left');
    assertEqual(findBuiltinPreset(['ChatGPT'])?.preset.eraseOpposite, true);
    assertEqual(findBuiltinPreset(['discord'])?.preset.corner, 'left');
    assertEqual(findBuiltinPreset(['discord'])?.preset.eraseOpposite, true);
    assertEqual(findBuiltinPreset(['org.qbittorrent.qBittorrent'])?.preset.corner, 'left');
    assertEqual(normalizeAppKey('  Google-Chrome.desktop '), 'google-chrome');
});

test('app rules parser sanitizes fields and ignores corrupt JSON', () => {
    assertDeepEqual(parseAppRules('not-json'), {});
    const json = serializeAppRules({
        'Google-Chrome': {mode: 'force', corner: 'right', offsetX: 999, maskColor: '#112233', bogus: 123},
        'bad-color': {maskColor: 'javascript:alert(1)'},
    });
    const parsed = parseAppRules(json);
    assertEqual(parsed['google-chrome'].mode, 'force');
    assertEqual(parsed['google-chrome'].corner, 'right');
    assertEqual(parsed['google-chrome'].offsetX, 64);
    assertEqual(parsed['google-chrome'].maskColor, '#112233');
    assertEqual(parsed['google-chrome'].bogus, undefined);
    assertEqual(parsed['bad-color'], undefined);
    assertDeepEqual(sanitizeAppRule(null), {});
});

// --- Window classifier & geometry ---
test('window classifier skips native GTK and X11 SSD, overlays Chrome/T3 Code/Codex/Qt', () => {
    const baseAdapters = {applyGtk4: true, applyGtk3: true, applyFlatpak: true, applyFirefox: true, firefoxApplied: ['native']};
    const baseCfg = {
        overlayEnabled: true,
        overlayMode: 'auto',
        defaultMaskMode: 'auto',
        buttonLayout: 'close,minimize,maximize:',
        adapters: baseAdapters,
        appRules: {},
    };

    const ptyxis = {wmClass: 'org.gnome.Ptyxis', gtkApplicationId: 'org.gnome.Ptyxis', clientType: 'wayland', decorated: false, isNormal: true, width: 800, height: 600};
    assertEqual(classifyWindow(ptyxis, baseAdapters), 'gtk-native');
    assert(!resolveWindowOverlay(ptyxis, baseCfg).overlay);

    const vscodeSsd = {wmClass: 'Code', gtkApplicationId: '', clientType: 'x11', decorated: true, isNormal: true, width: 1000, height: 700};
    assertEqual(classifyWindow(vscodeSsd, baseAdapters), 'x11-ssd');
    assert(!resolveWindowOverlay(vscodeSsd, baseCfg).overlay);

    const flatpakGtk = {wmClass: 'com.mattjakeman.ExtensionManager', gtkApplicationId: 'com.mattjakeman.ExtensionManager', sandboxedAppId: 'com.mattjakeman.ExtensionManager', clientType: 'wayland', decorated: false, isNormal: true, width: 800, height: 600};
    assertEqual(classifyWindow(flatpakGtk, baseAdapters), 'gtk-flatpak');
    assertEqual(classifyWindow(flatpakGtk, {...baseAdapters, applyFlatpak: false}), 'custom-csd');

    const chrome = {wmClass: 'Google-chrome', gtkApplicationId: '', clientType: 'wayland', decorated: false, isNormal: true, width: 1200, height: 800};
    const chromeRes = resolveWindowOverlay(chrome, baseCfg);
    assert(chromeRes.overlay);
    assertEqual(chromeRes.profile.corner, 'left');
    assertEqual(chromeRes.profile.presetKey, 'google-chrome');
    const config = {...baseCfg, appRules: {'google-chrome': {offsetY: 19}}};
    assertEqual(resolveWindowOverlay(chrome, config).profile.maximizedOffsetY, 19);
    const firefox = {...chrome, wmClass: 'firefox'};
    assertEqual(classifyWindow(firefox, baseAdapters), 'firefox-native');
    assertEqual(classifyWindow({...firefox, gtkApplicationId: 'org.mozilla.firefox', sandboxedAppId: 'org.mozilla.firefox'}, baseAdapters), 'custom-csd');
    assertEqual(classifyWindow({...firefox, wmClass: 'librewolf'}, baseAdapters), 'custom-csd');

    const t3 = {wmClass: 't3code', gtkApplicationId: '', clientType: 'wayland', decorated: false, isNormal: true, width: 1200, height: 800};
    const t3Res = resolveWindowOverlay(t3, baseCfg);
    assert(t3Res.overlay);
    assertEqual(t3Res.profile.corner, 'left');
    assertEqual(t3Res.profile.coverHeight, 32);

    const codex = {wmClass: 'ChatGPT', gtkApplicationId: '', clientType: 'x11', decorated: false, isNormal: true, width: 1100, height: 750};
    const codexRes = resolveWindowOverlay(codex, baseCfg);
    assert(codexRes.overlay);
    assertEqual(codexRes.profile.corner, 'left');

    // Per-app off overrides auto
    const offRes = resolveWindowOverlay(chrome, {...baseCfg, appRules: {'google-chrome': {mode: 'off'}}});
    assert(!offRes.overlay);
    assertEqual(offRes.reason, 'rule-off');

    // Allowlist mode skips apps without force rule
    assert(!resolveWindowOverlay(chrome, {...baseCfg, overlayMode: 'allowlist'}).overlay);
    assert(resolveWindowOverlay(chrome, {...baseCfg, overlayMode: 'allowlist', appRules: {'google-chrome': {mode: 'force'}}}).overlay);
});

test('computeOverlayGeometry computes left/right coordinates and safe sample points', () => {
    const rect = {x: 100, y: 50, width: 1000, height: 700};
    const leftProfile = {corner: 'left', offsetX: 4, offsetY: 4, maximizedOffsetY: 2, coverWidth: 104, coverHeight: 32};
    const gLeft = computeOverlayGeometry(rect, leftProfile, false);
    assertEqual(gLeft.x, 104);
    assertEqual(gLeft.y, 54);
    assertEqual(gLeft.width, 104);
    assert(gLeft.samplePoints.length >= 4);
    for (const p of gLeft.samplePoints)
        assert(p.x > gLeft.x + gLeft.width, 'left sample point sits outside mask');

    const gMax = computeOverlayGeometry(rect, leftProfile, true);
    assertEqual(gMax.y, 52);

    const rightProfile = {corner: 'right', offsetX: 2, offsetY: 2, maximizedOffsetY: 2, coverWidth: 132, coverHeight: 32};
    const gRight = computeOverlayGeometry(rect, rightProfile, false);
    assertEqual(gRight.x, 100 + 1000 - 2 - 132);
    assertEqual(gRight.eraser, null);
    for (const p of gRight.samplePoints)
        assert(p.x < gRight.x, 'right sample point sits to the left of mask');

    // Dual-side eraser geometry for Electron WCO apps (left traffic lights + top-right eraser).
    const dualProfile = {
        corner: 'left', offsetX: 8, offsetY: 4, maximizedOffsetY: 4, coverWidth: 74, coverHeight: 32,
        eraseOpposite: true, eraseWidth: 146, eraseHeight: 38, eraseOffsetX: 1, eraseOffsetY: 1,
    };
    const gDual = computeOverlayGeometry(rect, dualProfile, false);
    assert(gDual.eraser !== null, 'eraser geometry returned');
    assertEqual(gDual.eraser.side, 'right');
    assertEqual(gDual.eraser.x, 100 + 1000 - 1 - 146);
    assertEqual(gDual.eraser.width, 146);
    assert(gDual.eraser.samplePoints.length >= 4);
    for (const p of gDual.eraser.samplePoints)
        assert(p.x < gDual.eraser.x, 'top-right eraser sample points sit to the left of eraser patch');
});

// --- Color sampler math ---
test('selectMedoidColor ignores outlier pixels and computes luminance', () => {
    const samples = [
        {r: 32, g: 33, b: 36},
        {r: 32, g: 33, b: 36},
        {r: 255, g: 255, b: 255}, // stray white text pixel
        {r: 33, g: 34, b: 37},
        {r: 32, g: 33, b: 36},
    ];
    const picked = selectMedoidColor(samples);
    assertDeepEqual(picked, {r: 32, g: 33, b: 36});
    assert(isDarkColor(picked));
    assert(!isDarkColor({r: 240, g: 240, b: 242}));
    assert(relativeLuminance({r: 255, g: 255, b: 255}) > 0.99);
    assertEqual(rgbToCss(picked), 'rgb(32, 33, 36)');
});

// --- Focused-app top-panel menu bar ---
test('planPanelBarLayout guarantees zero panel displacement across widths', () => {
    const widths = [110, 50, 50, 55, 70]; // total = 335
    assertDeepEqual(
        planPanelBarLayout({itemWidths: widths, availableWidth: 400, compactWidth: 115}),
        {mode: 'full', visibleCount: 5, overflowCount: 0});
    assertDeepEqual(
        planPanelBarLayout({itemWidths: widths, availableWidth: 260, compactWidth: 115, overflowButtonWidth: 34}),
        {mode: 'overflow', visibleCount: 3, overflowCount: 2});
    assertDeepEqual(
        planPanelBarLayout({itemWidths: widths, availableWidth: 130, compactWidth: 115, overflowButtonWidth: 34}),
        {mode: 'compact', visibleCount: 1, overflowCount: 4});
    assertDeepEqual(
        planPanelBarLayout({itemWidths: widths, availableWidth: 90, compactWidth: 115}),
        {mode: 'hidden', visibleCount: 0, overflowCount: 0});
    assertDeepEqual(
        planPanelBarLayout({itemWidths: widths, availableWidth: 400, compactWidth: 115, forceCompact: true}),
        {mode: 'compact', visibleCount: 1, overflowCount: 4});
});

test('stripMnemonic and buildMenusFromGtkActions handle real GTK actions cleanly', () => {
    assertEqual(stripMnemonic('_File'), 'File');
    assertEqual(stripMnemonic('Save__As_'), 'Save_As');

    const res = buildMenusFromGtkActions([
        {prefix: 'app', name: 'new-window', enabled: true, paramType: '', state: null},
        {prefix: 'app', name: 'preferences', enabled: true, paramType: '', state: null},
        {prefix: 'app', name: 'focus-tab-by-uuid', enabled: true, paramType: 's', state: null},
        {prefix: 'win', name: 'show-hidden-files', enabled: true, paramType: '', state: true},
        {prefix: 'win', name: 'undo', enabled: false, paramType: '', state: null},
    ]);
    assertEqual(res.appItems.length, 1);
    assertEqual(res.appItems[0].label, 'Settings…');
    assertEqual(res.menus.map(m => m.title).join(','), 'File,Edit,View');
    assertEqual(res.menus[1].items[0].enabled, false);
    assertEqual(res.menus[2].items[0].checked, true);
});

test('findShortcutProfile resolves Chrome, T3 Code, Codex, VS Code, Ptyxis and returns null for unknown', () => {
    assertEqual(findShortcutProfile(['Google-chrome'])?.id, 'chromium');
    assertEqual(findShortcutProfile(['com.t3tools.t3code'])?.id, 't3code');
    assertEqual(findShortcutProfile(['ChatGPT'])?.id, 'chatgpt');
    assertEqual(findShortcutProfile(['Code'])?.id, 'vscode');
    assertEqual(findShortcutProfile(['org.gnome.Ptyxis'])?.id, 'terminal');
    assertEqual(findShortcutProfile(['org.gnome.Nautilus'])?.id, 'files');
    assertEqual(findShortcutProfile(['some-unknown-app-xyz']), null);
    assertEqual(findShortcutProfile(['org.gnome.Zenity']), null);
});

test('menu bar on every monitor: one extra bar per non-primary monitor', () => {
    const monitors = [{index: 0}, {index: 1}, {index: 2}];
    assertDeepEqual(secondaryMonitorIndices(monitors, 1), [0, 2]);
    assertDeepEqual(secondaryMonitorIndices([{index: 0}], 0), []);
});

test('menu bar on every monitor: the focused window picks the bright bar', () => {
    assertEqual(activeMonitorIndex(1, 0), 1);
    assertEqual(activeMonitorIndex(null, 0), 0, 'no focused window: primary');
    assertEqual(activeMonitorIndex(-1, 2), 2, 'window not on any monitor: primary');
    assert(INACTIVE_OPACITY > 0 && INACTIVE_OPACITY < 255, 'inactive bars are dimmed, not hidden');
});

test('menu bar on every monitor: menus stop before the centered clock', () => {
    // 1920 px bar, 160 px clock: clock starts at 880, minus gap and margin.
    assertEqual(secondaryMenuWidth(1920, 160), 860);
    assertEqual(secondaryMenuWidth(100, 400), 0, 'never negative');
});

finish();
