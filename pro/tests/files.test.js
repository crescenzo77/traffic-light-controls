// SPDX-License-Identifier: GPL-2.0-or-later
// Real filesystem tests for GTK CSS, Flatpak overrides and Firefox profiles.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assert, assertDeepEqual, assertEqual, finish, testAsync} from './harness.js';
import {buildGtk4Css} from '../src/lib/css.js';
import {applyBlock, clearBlock, gtkCssPath} from '../src/lib/cssFiles.js';
import {
    applyFirefoxProfiles,
    clearFirefoxProfiles,
    discoverFirefoxProfiles,
} from '../src/lib/firefox.js';
import {
    FLATPAK_GTK3_TOKEN,
    FLATPAK_GTK4_TOKEN,
    clearFlatpakOverrides,
    flatpakOverridePath,
    syncFlatpakOverrides,
} from '../src/lib/flatpak.js';

const dir = GLib.dir_make_tmp('tlc-pro-files-XXXXXX');

function readFile(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

function writeFile(path, text) {
    const file = Gio.File.new_for_path(path);
    GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755);
    GLib.file_set_contents(path, text);
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function rmrf(path) {
    const file = Gio.File.new_for_path(path);
    const info = file.query_info('standard::type,standard::is-symlink',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
        const iter = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        for (let child = iter.next_file(null); child; child = iter.next_file(null))
            rmrf(GLib.build_filenamev([path, child.get_name()]));
    }
    file.delete(null);
}

async function run() {
    await testAsync('gtk.css create, preserve user content, delete created file, skip symlink', async () => {
        const cfg = GLib.build_filenamev([dir, 'cfg']);
        const p4 = gtkCssPath('4.0', cfg);
        const css = buildGtk4Css();

        const r1 = await applyBlock(p4, css);
        assertEqual(r1.status, 'written');
        assert(r1.created);

        const r2 = await clearBlock(p4, {deleteIfEmpty: true});
        assertEqual(r2.status, 'removed');
        assert(r2.deleted);
        assert(!exists(p4));

        // Existing user file is preserved byte-for-byte after clear.
        const p3 = gtkCssPath('3.0', cfg);
        const userCss = 'window { outline: 1px solid #fff; }\n';
        writeFile(p3, userCss);
        const r3 = await applyBlock(p3, css);
        assertEqual(r3.created, false);
        assert(readFile(p3).includes('window { outline'));
        const r4 = await clearBlock(p3, {deleteIfEmpty: false});
        assertEqual(r4.deleted, false);
        assertEqual(readFile(p3), userCss);

        // Symlinked gtk.css is untouched.
        const target = GLib.build_filenamev([dir, 'sym-target.css']);
        writeFile(target, '/* dotfiles */\n');
        const symDir = GLib.build_filenamev([dir, 'symcfg', 'gtk-4.0']);
        GLib.mkdir_with_parents(symDir, 0o755);
        const symPath = GLib.build_filenamev([symDir, 'gtk.css']);
        Gio.File.new_for_path(symPath).make_symbolic_link(target, null);
        const r5 = await applyBlock(symPath, css);
        assertEqual(r5.status, 'skipped-symlink');
        assertEqual(readFile(target), '/* dotfiles */\n');
    });

    await testAsync('Flatpak overrides: create/delete when new, preserve existing user entries', async () => {
        const data1 = GLib.build_filenamev([dir, 'fp1']);
        const fp1 = flatpakOverridePath(data1);

        const a1 = await syncFlatpakOverrides(fp1, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN], []);
        assertEqual(a1.status, 'written');
        assert(a1.created);
        assertDeepEqual(a1.trackedTokens, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN]);
        assert(readFile(fp1).includes('xdg-config/gtk-4.0:ro'));

        const c1 = await clearFlatpakOverrides(fp1, a1.trackedTokens, {deleteIfEmpty: true});
        assert(c1.deleted);
        assert(!exists(fp1));

        // Existing user override file with other settings.
        const data2 = GLib.build_filenamev([dir, 'fp2']);
        const fp2 = flatpakOverridePath(data2);
        const orig = '[Environment]\nMOZ_ENABLE_WAYLAND=1\n\n[Context]\nfilesystems=home;xdg-config/gtk-3.0:ro;\n';
        writeFile(fp2, orig);

        const a2 = await syncFlatpakOverrides(fp2, [FLATPAK_GTK4_TOKEN, FLATPAK_GTK3_TOKEN], []);
        assertEqual(a2.created, false);
        assertDeepEqual(a2.trackedTokens, [FLATPAK_GTK4_TOKEN]);
        assert(readFile(fp2).includes('xdg-config/gtk-4.0:ro'));

        const c2 = await clearFlatpakOverrides(fp2, a2.trackedTokens, {deleteIfEmpty: false});
        assertEqual(c2.deleted, false);
        assertEqual(readFile(fp2), orig);
    });

    await testAsync('Firefox multi-profile discovery, userChrome.css + user.js apply and clean undo', async () => {
        const fakeHome = GLib.build_filenamev([dir, 'ffhome']);
        const nativeRoot = GLib.build_filenamev([fakeHome, '.mozilla', 'firefox']);
        const flatpakRoot = GLib.build_filenamev([fakeHome, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox']);

        const prof1 = GLib.build_filenamev([nativeRoot, 'p1.default-release']);
        const prof2 = GLib.build_filenamev([flatpakRoot, 'p2.default-release']);
        GLib.mkdir_with_parents(prof1, 0o755);
        GLib.mkdir_with_parents(prof2, 0o755);

        writeFile(GLib.build_filenamev([nativeRoot, 'profiles.ini']),
            '[Profile0]\nName=default\nIsRelative=1\nPath=p1.default-release\n');
        writeFile(GLib.build_filenamev([flatpakRoot, 'profiles.ini']),
            '[Profile0]\nName=default\nIsRelative=1\nPath=p2.default-release\n');

        // Pre-existing user userChrome.css in prof2 should survive clear.
        const p2Chrome = GLib.build_filenamev([prof2, 'chrome', 'userChrome.css']);
        const userChromeOrig = '/* my firefox tweak */\n#TabsToolbar { font-size: 13px; }\n';
        writeFile(p2Chrome, userChromeOrig);

        const discovered = await discoverFirefoxProfiles(fakeHome);
        assertEqual(discovered.length, 2);

        const applied = await applyFirefoxProfiles({diameter: 14, spacing: 8}, [], fakeHome);
        assertEqual(applied.profileCount, 2);
        assertEqual(applied.managedFiles.length, 4);
        assert(readFile(GLib.build_filenamev([prof1, 'chrome', 'userChrome.css'])).includes('.titlebar-close'));
        assert(readFile(GLib.build_filenamev([prof1, 'user.js'])).includes('toolkit.legacyUserProfileCustomizations.stylesheets'));
        assert(readFile(p2Chrome).includes('my firefox tweak'));
        assert(readFile(p2Chrome).includes('.titlebar-close'));

        // Clear restores prof2's userChrome.css and deletes files we created in prof1.
        const cleared = await clearFirefoxProfiles(applied.managedFiles, applied.createdFiles);
        assertEqual(cleared.createdFiles.length, 0);
        assert(!exists(GLib.build_filenamev([prof1, 'chrome', 'userChrome.css'])));
        assert(!exists(GLib.build_filenamev([prof1, 'user.js'])));
        assert(!exists(GLib.build_filenamev([prof2, 'user.js'])));
        assertEqual(readFile(p2Chrome), userChromeOrig);
    });
}

try {
    await run();
} finally {
    rmrf(dir);
}
finish();
