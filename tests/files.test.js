// SPDX-License-Identifier: GPL-2.0-or-later
// File handling against a temporary directory: create, preserve, remove, symlinks.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assert, assertEqual, run, test} from './harness.js';
import {BLOCK_BEGIN} from '../src/lib/css.js';
import {applyBlock, clearBlock, gtkCssPath} from '../src/lib/cssFiles.js';

const root = GLib.dir_make_tmp('tlc-files-XXXXXX');

function read(path) {
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
}

function write(path, text) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
}

let n = 0;
function freshConfig() {
    const dir = GLib.build_filenamev([root, `case-${n++}`]);
    GLib.mkdir_with_parents(dir, 0o755);
    return dir;
}

test('creates the toolkit directory and file', async () => {
    const path = gtkCssPath('4.0', freshConfig());
    const r = await applyBlock(path, 'a {}');
    assertEqual(r, {status: 'written', created: true});
    assert(read(path).startsWith(BLOCK_BEGIN));
});

test('second apply with the same CSS does not rewrite', async () => {
    const path = gtkCssPath('4.0', freshConfig());
    await applyBlock(path, 'a {}');
    assertEqual((await applyBlock(path, 'a {}')).status, 'unchanged');
});

test('user content is kept and restored', async () => {
    const path = gtkCssPath('3.0', freshConfig());
    write(path, '@import url("colors.css");\nlabel { color: blue; }\n');
    assertEqual((await applyBlock(path, 'a {}')).created, false);
    assert(read(path).startsWith('@import url("colors.css");'));
    const r = await clearBlock(path, {deleteIfEmpty: false});
    assertEqual(r, {status: 'removed', deleted: false});
    assertEqual(read(path), '@import url("colors.css");\nlabel { color: blue; }\n');
});

test('a file the extension created is deleted when empty', async () => {
    const path = gtkCssPath('4.0', freshConfig());
    await applyBlock(path, 'a {}');
    assertEqual(await clearBlock(path, {deleteIfEmpty: true}), {status: 'removed', deleted: true});
    assert(!GLib.file_test(path, GLib.FileTest.EXISTS));
});

test('a created file the user added to is kept', async () => {
    const path = gtkCssPath('4.0', freshConfig());
    await applyBlock(path, 'a {}');
    write(path, `${read(path)}mine {}\n`);
    const r = await clearBlock(path, {deleteIfEmpty: true});
    assertEqual(r.deleted, false);
    assertEqual(read(path), 'mine {}\n');
});

test('symlinked gtk.css is never modified', async () => {
    const dir = freshConfig();
    const target = GLib.build_filenamev([dir, 'dotfiles.css']);
    write(target, 'x {}\n');
    const path = gtkCssPath('4.0', dir);
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    Gio.File.new_for_path(path).make_symbolic_link(target, null);
    assertEqual((await applyBlock(path, 'a {}')).status, 'skipped-symlink');
    assertEqual((await clearBlock(path, {deleteIfEmpty: true})).status, 'skipped-symlink');
    assertEqual(read(target), 'x {}\n');
});

test('clearing a missing file is harmless', async () => {
    const path = gtkCssPath('3.0', freshConfig());
    assertEqual(await clearBlock(path, {deleteIfEmpty: true}), {status: 'absent', deleted: false});
});

await run('files');
GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(root)}`);
