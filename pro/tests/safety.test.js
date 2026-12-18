// SPDX-License-Identifier: GPL-2.0-or-later
// Deterministic saves between the snapshot and commit in a private directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assert, assertEqual, run, test} from './harness.js';
import {applyBlock, clearBlock, editFile, syncGtkFiles} from '../src/lib/cssFiles.js';
import {removeBlock, upsertBlock} from '../src/lib/css.js';

const root = GLib.dir_make_tmp('tlc-safety-XXXXXX');
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const write = (path, text) => GLib.file_set_contents(path, text);

for (const exists of [true, false]) {
    test(`concurrent save survives during ${exists ? 'replacement' : 'creation'}`, async () => {
        const path = `${root}/editor-${exists}`;
        if (exists)
            write(path, 'old {}');
        let calls = 0;
        await editFile(path, before => {
            if (++calls === 1)
                write(path, 'editor {}');
            return upsertBlock(before, 'style {}');
        });
        assertEqual(calls, 2);
        assertEqual(removeBlock(read(path)).text, 'editor {}');
    });
}

test('replacing the file with a symlink during an edit never writes through it', async () => {
    const path = `${root}/link`;
    const target = `${root}/target`;
    write(path, 'initial');
    write(target, 'preserve');
    const result = await editFile(path, () => {
        GLib.unlink(path);
        Gio.File.new_for_path(path).make_symbolic_link(target, null);
        return {text: 'new'};
    });
    assertEqual(result.status, 'skipped-symlink');
    assertEqual(read(target), 'preserve');
    assert(GLib.file_test(path, GLib.FileTest.IS_SYMLINK));
});

test('a directory swapped for a symlink during creation is skipped', async () => {
    const dir = `${root}/parent`;
    const moved = `${dir}-saved`;
    GLib.mkdir_with_parents(dir, 0o700);
    const result = await editFile(`${dir}/gtk.css`, () => {
        const parent = Gio.File.new_for_path(dir);
        parent.move(Gio.File.new_for_path(moved), Gio.FileCopyFlags.NONE, null, null);
        parent.make_symbolic_link(moved, null);
        return {text: 'style {}'};
    });
    assertEqual(result.status, 'skipped-symlink');
    assert(!GLib.file_test(`${moved}/gtk.css`, GLib.FileTest.EXISTS));
    GLib.unlink(dir);
    GLib.rmdir(moved);
});

test('a save during deletion is re-read before removing a created file', async () => {
    const path = `${root}/delete`;
    await applyBlock(path, 'style {}');
    let changed = false;
    await editFile(path, before => {
        if (!changed) {
            changed = true;
            write(path, `${before}new rule {}`);
        }
        const {text} = removeBlock(before);
        return {text: text || null};
    });
    assertEqual(read(path), 'new rule {}');
    write(path, ' ');
    await clearBlock(path, {deleteIfEmpty: true});
    assertEqual(read(path), ' ');
});

test('ordinary file permissions and lack of final newline survive a round trip', async () => {
    const path = `${root}/mode`;
    write(path, 'mine {}');
    GLib.chmod(path, 0o640);
    const mode = () => Gio.File.new_for_path(path).query_info('unix::mode',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null).get_attribute_uint32('unix::mode') & 0o777;
    await applyBlock(path, 'style {}');
    assertEqual(mode(), 0o640);
    await clearBlock(path, {deleteIfEmpty: false});
    assertEqual(mode(), 0o640);
    assertEqual(read(path), 'mine {}');
});

test('a replacement without our markers revokes the original creation claim', async () => {
    const path = `${root}/replaced`;
    let tracked = [];
    const settings = {
        get_strv: () => tracked,
        set_strv: (_key, list) => tracked = list,
    };
    const sync = css => syncGtkFiles(settings, [{path, css}]);
    await sync('one {}');
    assertEqual(tracked, [path]);
    write(path, '');
    await sync('two {}');
    assertEqual(tracked, []);
    await sync(null);
    assertEqual(read(path), '');
});

test('invalid UTF-8 is left byte-identical', async () => {
    const path = `${root}/invalid`;
    const bytes = new Uint8Array([47, 42, 255, 42, 47, 10]);
    write(path, bytes);
    let failed = false;
    try {
        await applyBlock(path, 'style {}');
    } catch {
        failed = true;
    }
    assert(failed);
    assertEqual([...GLib.file_get_contents(path)[1]], [...bytes]);
});

test('a failed cleanup retains ownership and does not block other toolkits', async () => {
    const first = `${root}/one`;
    const second = `${root}/two`;
    let tracked = [];
    const settings = {
        get_strv: () => tracked,
        set_strv: (_key, list) => tracked = list,
    };
    const plan = css => [first, second].map(path => ({path, css}));
    await syncGtkFiles(settings, plan('style {}'));
    assertEqual(tracked, [first, second]);
    const file = Gio.File.new_for_path(first);
    const moved = Gio.File.new_for_path(`${first}.saved`);
    file.move(moved, Gio.FileCopyFlags.NONE, null, null);
    file.make_directory(null);
    await syncGtkFiles(settings, plan(null));
    assertEqual(tracked, [first]);
    assert(!GLib.file_test(second, GLib.FileTest.EXISTS));
    file.delete(null);
    moved.move(file, Gio.FileCopyFlags.NONE, null, null);
    await syncGtkFiles(settings, plan(null));
    assertEqual(tracked, []);
    assert(!GLib.file_test(first, GLib.FileTest.EXISTS));
});

test('a stale apply stops before committing', async () => {
    const path = `${root}/stale`;
    write(path, 'original');
    let active = true;
    const result = await editFile(path, () => {
        active = false;
        return {text: 'stale'};
    }, () => active);
    assertEqual(result.status, 'cancelled');
    assertEqual(read(path), 'original');
});

await run('safety');
for (const file of Gio.File.new_for_path(root).enumerate_children('standard::name',
    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null))
    GLib.unlink(`${root}/${file.get_name()}`);
GLib.rmdir(root);
