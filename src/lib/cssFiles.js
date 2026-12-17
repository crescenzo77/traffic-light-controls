// SPDX-License-Identifier: GPL-2.0-or-later
//
// Asynchronous edits of ~/.config/gtk-{3.0,4.0}/gtk.css. Only the managed block
// is touched. Symlinked files are left alone, since they usually belong to a
// dotfiles repository or another theme.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {removeBlock, upsertBlock} from './css.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'make_directory_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

/**
 * @param {string} version '3.0' or '4.0'
 * @param {string} [configDir] defaults to the user's config directory
 * @returns {string} path of that toolkit's user stylesheet
 */
export function gtkCssPath(version, configDir = GLib.get_user_config_dir()) {
    return GLib.build_filenamev([configDir, `gtk-${version}`, 'gtk.css']);
}

async function inspect(file) {
    try {
        const info = await file.query_info_async('standard::is-symlink,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
        return {exists: true, symlink: info.get_is_symlink()};
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return {exists: false, symlink: false};
        throw e;
    }
}

async function readText(file) {
    const [bytes] = await file.load_contents_async(null);
    return new TextDecoder().decode(bytes);
}

async function writeText(file, text) {
    const bytes = new GLib.Bytes(new TextEncoder().encode(text));
    await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null);
}

async function ensureParent(file) {
    try {
        await file.get_parent().make_directory_async(GLib.PRIORITY_DEFAULT, null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
}

/**
 * Writes or refreshes the managed block.
 *
 * @param {string} path gtk.css path
 * @param {string} css block contents
 * @returns {Promise<{status: string, created: boolean}>} status is one of
 *   written, unchanged, skipped-symlink or skipped-malformed
 */
export async function applyBlock(path, css) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspect(file);
    if (symlink)
        return {status: 'skipped-symlink', created: false};
    const before = exists ? await readText(file) : '';
    const {text, malformed} = upsertBlock(before, css);
    if (malformed)
        return {status: 'skipped-malformed', created: false};
    if (exists && text === before)
        return {status: 'unchanged', created: false};
    if (!exists)
        await ensureParent(file);
    await writeText(file, text);
    return {status: 'written', created: !exists};
}

/**
 * Removes the managed block.
 *
 * @param {string} path gtk.css path
 * @param {{deleteIfEmpty: boolean}} options delete the file when nothing else
 *   is left in it; pass true only for files this extension created
 * @returns {Promise<{status: string, deleted: boolean}>} status is one of
 *   removed, absent, skipped-symlink or skipped-malformed
 */
export async function clearBlock(path, {deleteIfEmpty}) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspect(file);
    if (!exists)
        return {status: 'absent', deleted: false};
    if (symlink)
        return {status: 'skipped-symlink', deleted: false};
    const before = await readText(file);
    const {text, found, malformed} = removeBlock(before);
    if (malformed)
        return {status: 'skipped-malformed', deleted: false};
    if (deleteIfEmpty && text.trim() === '') {
        await file.delete_async(GLib.PRIORITY_DEFAULT, null);
        return {status: 'removed', deleted: true};
    }
    if (!found)
        return {status: 'absent', deleted: false};
    await writeText(file, text);
    return {status: 'removed', deleted: false};
}
