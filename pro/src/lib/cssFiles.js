// SPDX-License-Identifier: GPL-2.0-or-later
// Shared asynchronous edits. Keep Gio prototypes untouched in the Shell process.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {removeBlock, upsertBlock} from './css.js';

const PRIORITY = GLib.PRIORITY_DEFAULT;
const NO_FOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const MOVE = Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE;

function call(object, method, args, finish = method) {
    return new Promise((resolve, reject) => {
        object[`${method}_async`](...args, (source, result) => {
            try {
                resolve(source[`${finish}_finish`](result));
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function gtkCssPath(version, configDir = GLib.get_user_config_dir()) {
    return GLib.build_filenamev([configDir, `gtk-${version}`, 'gtk.css']);
}

export async function inspectFile(file) {
    try {
        const info = await call(file, 'query_info', [
            'standard::type,standard::is-symlink,id::file,etag::value,unix::mode', NO_FOLLOW, PRIORITY, null,
        ]);
        return {
            exists: true,
            symlink: info.get_is_symlink(),
            type: info.get_file_type(),
            id: info.get_attribute_string('id::file'),
            etag: info.get_etag(),
            mode: info.get_attribute_uint32('unix::mode') & 0o777,
        };
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return {exists: false};
        throw e;
    }
}

async function read(file) {
    const [, bytes, etag] = await call(file, 'load_contents', [null]);
    const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (text.includes('\0'))
        throw new Error('Refusing to edit a binary file');
    return {text, etag};
}

export async function readText(file) {
    return (await read(file)).text;
}

async function ensureDirectory(dir) {
    const info = await inspectFile(dir);
    if (!info.exists) {
        await ensureDirectory(dir.get_parent());
        await call(dir, 'make_directory', [PRIORITY, null]);
    } else if (info.symlink || info.type !== Gio.FileType.DIRECTORY) {
        throw new Error(`Unsafe configuration directory: ${dir.get_path()}`);
    }
}

async function create(file, bytes) {
    const stream = await call(file, 'create', [Gio.FileCreateFlags.PRIVATE, PRIORITY, null]);
    try {
        let offset = 0;
        while (offset < bytes.length) {
            const part = new GLib.Bytes(bytes.subarray(offset));
            // eslint-disable-next-line no-await-in-loop
            const count = await call(stream, 'write_bytes', [part, PRIORITY, null]);
            if (count <= 0)
                throw new Error('Short write');
            offset += count;
        }
    } finally {
        await call(stream, 'close', [PRIORITY, null]);
    }
}

function sameFile(a, b) {
    return b.exists && !b.symlink && b.type === Gio.FileType.REGULAR &&
        a.id && a.id === b.id && a.etag && a.etag === b.etag && a.mode === b.mode;
}

// REPLACE_DESTINATION prevents following a late symlink, but creates a
// private inode. Restore ordinary access bits only on our own replacement.
// This is post-commit work: never repeat a successful edit on chmod failure.
async function restoreMode(file, etag, mode) {
    if (mode === 0o600 || !etag)
        return;
    try {
        const info = await inspectFile(file);
        if (info.symlink || info.type !== Gio.FileType.REGULAR || info.etag !== etag)
            return;
        const attributes = new Gio.FileInfo();
        attributes.set_attribute_uint32('unix::mode', mode);
        await call(file, 'set_attributes', [attributes, NO_FOLLOW, PRIORITY, null]);
    } catch (e) {
        console.warn(`Traffic lights: could not restore permissions at ${file.get_path()}`, e);
    }
}

// Gio has no conditional unlink. Move the candidate aside without following
// links, then verify its identity AND bytes before deleting that private name.
// A file saved concurrently at the original path is never unlinked.
async function removeOwned(file, info, text) {
    const temp = file.get_parent().get_child(`.tlc-${GLib.uuid_string_random()}`);
    await call(file, 'move', [temp, MOVE, PRIORITY, null, null]);
    try {
        if (!sameFile(info, await inspectFile(temp)) || (await read(temp)).text !== text)
            throw new Error('File changed during removal');
        await call(temp, 'delete', [PRIORITY, null]);
    } catch (e) {
        try {
            await call(temp, 'move', [file, MOVE, PRIORITY, null, null]);
        } catch (restoreError) {
            throw new Error(`Concurrent edit preserved at ${temp.get_path()}: ${restoreError.message}`, {cause: restoreError});
        }
        throw e;
    }
}

// transform must be pure. A concurrent save causes a fresh read and merge,
// avoiding a replay of stale bytes. Only writes already in progress may finish
// after the owning enable cycle ends.
export async function editFile(path, transform, active = () => true, retries = 2) {
    const file = Gio.File.new_for_path(path);
    if (!active())
        return {status: 'cancelled'};
    try {
        const parent = await inspectFile(file.get_parent());
        const info = await inspectFile(file);
        if (parent.symlink || info.symlink)
            return {status: 'skipped-symlink'};
        if (info.exists && info.type !== Gio.FileType.REGULAR)
            return {status: 'skipped-nonregular'};
        const {text, etag} = info.exists ? await read(file) : {text: ''};
        const result = transform(text, info.exists);
        if (result.text === undefined)
            return result;
        const {text: next, ...outcome} = result;
        if (!active())
            return {status: 'cancelled'};
        if (!parent.exists)
            await ensureDirectory(file.get_parent());
        const directory = await inspectFile(file.get_parent());
        if (directory.symlink)
            return {status: 'skipped-symlink'};
        if (parent.exists && parent.id !== directory.id)
            throw new Error('Configuration directory changed during edit');
        const current = await inspectFile(file);
        if (!active())
            return {status: 'cancelled'};
        if (info.exists ? !sameFile(info, current) || etag !== info.etag : current.exists) {
            if (retries > 0)
                return editFile(path, transform, active, retries - 1);
            throw new Error('Configuration changed repeatedly');
        }
        if (next === null) {
            await removeOwned(file, info, text);
        } else {
            const bytes = new TextEncoder().encode(next);
            if (info.exists) {
                // Replace the path itself even if a symlink appears after inspection.
                const flags = Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE;
                if (bytes.length) {
                    const [, newEtag] = await call(file, 'replace_contents_bytes',
                        [new GLib.Bytes(bytes), etag, false, flags, null], 'replace_contents');
                    await restoreMode(file, newEtag, info.mode);
                } else {
                    // Some GLib versions never complete an async zero-byte
                    // write. Closing an empty replacement preserves the file.
                    const stream = await call(file, 'replace', [etag, false, flags, PRIORITY, null]);
                    await call(stream, 'close', [PRIORITY, null]);
                    await restoreMode(file, stream.get_etag(), info.mode);
                }
            } else {
                await create(file, bytes);
            }
        }
        return outcome;
    } catch (e) {
        if (retries > 0 && [Gio.IOErrorEnum.WRONG_ETAG, Gio.IOErrorEnum.EXISTS,
            Gio.IOErrorEnum.NOT_FOUND].some(code => e.matches?.(Gio.IOErrorEnum, code)))
            return editFile(path, transform, active, retries - 1);
        throw e;
    }
}

export async function applyBlock(path, body, markers, active) {
    const result = await editFile(path, (before, exists) => {
        const {text, malformed, found} = upsertBlock(before, body, markers);
        if (malformed)
            return {status: 'skipped-malformed'};
        if (exists && text === before)
            return {status: 'unchanged'};
        return {status: 'written', text, created: !exists, unowned: exists && !found};
    }, active);
    return {status: result.status, created: Boolean(result.created), ...(result.unowned ? {unowned: true} : {})};
}

export async function clearBlock(path, {deleteIfEmpty, begin, end}, active) {
    const result = await editFile(path, before => {
        const {text, found, malformed} = removeBlock(before, {begin, end});
        if (malformed)
            return {status: 'skipped-malformed'};
        if (!found)
            return {status: 'absent'};
        const deleted = deleteIfEmpty && text === '';
        return {status: 'removed', text: deleted ? null : text, deleted};
    }, active);
    return {status: result.status, deleted: Boolean(result.deleted)};
}

// Isolate failures so one unreadable file cannot prevent undoing the rest.
export async function tryEdit(path, job) {
    try {
        const result = await job();
        if (result.status.startsWith('skipped-')) {
            console.warn(`Traffic lights: ${result.status} at ${path}`);
            return null;
        }
        return result.status === 'cancelled' ? null : result;
    } catch (e) {
        console.error(`Traffic lights: could not update ${path}`, e);
        return null;
    }
}

export async function syncGtkFiles(settings, wanted, active) {
    const created = new Set(settings.get_strv('created-css-files'));
    for (const {path, css} of wanted) {
        // eslint-disable-next-line no-await-in-loop
        const result = await tryEdit(path, () => css === null
            ? clearBlock(path, {deleteIfEmpty: created.has(path)}, active)
            : applyBlock(path, css, undefined, active));
        if (!result)
            continue;
        if (result.created)
            created.add(path);
        else if (css === null || result.unowned)
            created.delete(path);
        settings.set_strv('created-css-files', [...created]);
    }
}
