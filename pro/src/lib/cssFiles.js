// SPDX-License-Identifier: GPL-2.0-or-later
//
// Asynchronous edits of managed blocks in user config files (gtk.css,
// Firefox userChrome.css / user.js). Symlinks are left untouched.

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

export async function inspectFile(file) {
    try {
        const info = await file.query_info_async('standard::is-symlink,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
        return {exists: true, symlink: info.get_is_symlink(), type: info.get_file_type()};
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return {exists: false, symlink: false, type: Gio.FileType.UNKNOWN};
        throw e;
    }
}

export async function readText(file) {
    const [bytes] = await file.load_contents_async(null);
    return new TextDecoder().decode(bytes);
}

export async function writeText(file, text) {
    const bytes = new GLib.Bytes(new TextEncoder().encode(text));
    await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null);
}

export async function ensureParentDirs(file) {
    const parent = file.get_parent();
    if (!parent)
        return;
    const {exists} = await inspectFile(parent);
    if (exists)
        return;
    await ensureParentDirs(parent);
    try {
        await parent.make_directory_async(GLib.PRIORITY_DEFAULT, null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
}

/**
 * Writes or refreshes a managed block in any text file.
 *
 * @param {string} path target file path
 * @param {string} body block contents
 * @param {{begin?: string, end?: string}} [markers] optional custom markers
 * @returns {Promise<{status: string, created: boolean}>}
 */
export async function applyBlock(path, body, markers) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspectFile(file);
    if (symlink)
        return {status: 'skipped-symlink', created: false};
    const before = exists ? await readText(file) : '';
    const {text, malformed} = upsertBlock(before, body, markers);
    if (malformed)
        return {status: 'skipped-malformed', created: false};
    if (exists && text === before)
        return {status: 'unchanged', created: false};
    if (!exists)
        await ensureParentDirs(file);
    await writeText(file, text);
    return {status: 'written', created: !exists};
}

/**
 * Removes a managed block from any text file.
 *
 * @param {string} path target file path
 * @param {{deleteIfEmpty: boolean, begin?: string, end?: string}} options
 * @returns {Promise<{status: string, deleted: boolean}>}
 */
export async function clearBlock(path, {deleteIfEmpty, begin, end}) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspectFile(file);
    if (!exists)
        return {status: 'absent', deleted: false};
    if (symlink)
        return {status: 'skipped-symlink', deleted: false};
    const before = await readText(file);
    const {text, found, malformed} = removeBlock(before, {begin, end});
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
