// SPDX-License-Identifier: GPL-2.0-or-later
//
// Manages read-only gtk.css exposure in ~/.local/share/flatpak/overrides/global.
// Pure INI helpers can be unit-tested without Gio; async file helpers never
// follow symlinks and remove only the tokens this extension added.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureParentDirs, inspectFile, readText, writeText} from './cssFiles.js';

export const FLATPAK_GTK4_TOKEN = 'xdg-config/gtk-4.0:ro';
export const FLATPAK_GTK3_TOKEN = 'xdg-config/gtk-3.0:ro';

export function flatpakOverridePath(dataDir = GLib.get_user_data_dir()) {
    return GLib.build_filenamev([dataDir, 'flatpak', 'overrides', 'global']);
}

function splitTokens(raw) {
    return raw.split(';').map(s => s.trim()).filter(Boolean);
}

function baseFilesystem(token) {
    return token.replace(/:(ro|rw|create)$/, '');
}

/**
 * Pure helper: inserts wanted filesystem tokens into the [Context] section's
 * `filesystems=` key without disturbing unrelated sections, comments, or
 * existing user grants. Skips any token whose base path is already granted
 * (including read-write) or explicitly negated (`!...`).
 *
 * @param {string} text current contents of overrides/global ('' if absent)
 * @param {string[]} wanted tokens to add, e.g. ['xdg-config/gtk-4.0:ro']
 * @returns {{text: string, added: string[]}}
 */
export function addFlatpakFilesystems(text, wanted) {
    const lines = text === '' ? [] : text.replace(/\r\n/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '')
        lines.pop();

    let contextStart = -1;
    let contextEnd = lines.length;
    let fsLineIdx = -1;

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
            if (contextStart >= 0) {
                contextEnd = i;
                break;
            }
            if (trimmed === '[Context]')
                contextStart = i;
        } else if (contextStart >= 0 && /^filesystems\s*=/.test(trimmed)) {
            fsLineIdx = i;
        }
    }

    const existing = fsLineIdx >= 0
        ? splitTokens(lines[fsLineIdx].slice(lines[fsLineIdx].indexOf('=') + 1))
        : [];

    const added = [];
    const nextTokens = [...existing];
    for (const token of wanted) {
        const base = baseFilesystem(token);
        const alreadyPresent = nextTokens.some(t =>
            t === token || baseFilesystem(t) === base || baseFilesystem(t) === `!${base}`);
        if (!alreadyPresent) {
            nextTokens.push(token);
            added.push(token);
        }
    }

    if (added.length === 0)
        return {text, added: []};

    const newFsLine = `filesystems=${nextTokens.join(';')};`;
    if (fsLineIdx >= 0) {
        lines[fsLineIdx] = newFsLine;
    } else if (contextStart >= 0) {
        lines.splice(contextEnd, 0, newFsLine);
    } else {
        if (lines.length > 0)
            lines.push('');
        lines.push('[Context]', newFsLine);
    }

    return {text: `${lines.join('\n')}\n`, added};
}

/**
 * Pure helper: removes only the specified tokens from [Context] filesystems=.
 * Drops empty filesystems= lines and empty [Context] sections.
 *
 * @param {string} text current file contents
 * @param {string[]} tokensToRemove tokens previously added by this extension
 * @returns {{text: string, removed: string[], empty: boolean}}
 */
export function removeFlatpakFilesystems(text, tokensToRemove) {
    if (!text || !tokensToRemove || tokensToRemove.length === 0)
        return {text, removed: [], empty: text.trim() === ''};

    const removeSet = new Set(tokensToRemove);
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '')
        lines.pop();

    let contextStart = -1;
    let contextEnd = lines.length;
    let fsLineIdx = -1;

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
            if (contextStart >= 0) {
                contextEnd = i;
                break;
            }
            if (trimmed === '[Context]')
                contextStart = i;
        } else if (contextStart >= 0 && /^filesystems\s*=/.test(trimmed)) {
            fsLineIdx = i;
        }
    }

    if (fsLineIdx < 0)
        return {text, removed: [], empty: text.trim() === ''};

    const existing = splitTokens(lines[fsLineIdx].slice(lines[fsLineIdx].indexOf('=') + 1));
    const removed = [];
    const kept = [];
    for (const t of existing) {
        if (removeSet.has(t))
            removed.push(t);
        else
            kept.push(t);
    }

    if (removed.length === 0)
        return {text, removed: [], empty: text.trim() === ''};

    if (kept.length > 0) {
        lines[fsLineIdx] = `filesystems=${kept.join(';')};`;
    } else {
        lines.splice(fsLineIdx, 1);
        contextEnd -= 1;
        // Drop [Context] section if it no longer contains any keys or comments.
        const sectionBody = lines.slice(contextStart + 1, contextEnd).filter(l => l.trim() !== '');
        if (sectionBody.length === 0)
            lines.splice(contextStart, contextEnd - contextStart);
    }

    // Trim trailing/leading blank lines.
    while (lines.length > 0 && lines[lines.length - 1].trim() === '')
        lines.pop();
    while (lines.length > 0 && lines[0].trim() === '')
        lines.shift();

    const out = lines.length === 0 ? '' : `${lines.join('\n')}\n`;
    return {text: out, removed, empty: out.trim() === ''};
}

/**
 * Applies Flatpak read-only CSS overrides.
 *
 * @param {string} path override file path
 * @param {string[]} wantedTokens desired tokens
 * @param {string[]} previouslyAdded tokens already tracked as ours
 * @returns {Promise<{status: string, created: boolean, trackedTokens: string[]}>}
 */
export async function syncFlatpakOverrides(path, wantedTokens, previouslyAdded = []) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspectFile(file);
    if (symlink)
        return {status: 'skipped-symlink', created: false, trackedTokens: previouslyAdded};

    const before = exists ? await readText(file) : '';
    const unwanted = previouslyAdded.filter(t => !wantedTokens.includes(t));
    let working = before;
    let tracked = [...previouslyAdded];

    if (unwanted.length > 0) {
        const stripped = removeFlatpakFilesystems(working, unwanted);
        working = stripped.text;
        tracked = tracked.filter(t => !unwanted.includes(t));
    }

    if (wantedTokens.length > 0) {
        const addedRes = addFlatpakFilesystems(working, wantedTokens);
        working = addedRes.text;
        for (const t of addedRes.added) {
            if (!tracked.includes(t))
                tracked.push(t);
        }
    }

    if (exists && working === before)
        return {status: 'unchanged', created: false, trackedTokens: tracked};

    if (!exists && working.trim() === '')
        return {status: 'absent', created: false, trackedTokens: []};

    if (!exists)
        await ensureParentDirs(file);
    await writeText(file, working);
    return {status: 'written', created: !exists, trackedTokens: tracked};
}

/**
 * Removes only the tokens previously added by this extension.
 *
 * @param {string} path override file path
 * @param {string[]} previouslyAdded tokens we added
 * @param {{deleteIfEmpty: boolean}} options delete file only if we created it
 * @returns {Promise<{status: string, deleted: boolean}>}
 */
export async function clearFlatpakOverrides(path, previouslyAdded, {deleteIfEmpty}) {
    const file = Gio.File.new_for_path(path);
    const {exists, symlink} = await inspectFile(file);
    if (!exists)
        return {status: 'absent', deleted: false};
    if (symlink)
        return {status: 'skipped-symlink', deleted: false};

    const before = await readText(file);
    const {text, removed, empty} = removeFlatpakFilesystems(before, previouslyAdded);
    if (deleteIfEmpty && empty) {
        await file.delete_async(GLib.PRIORITY_DEFAULT, null);
        return {status: 'removed', deleted: true};
    }
    if (removed.length === 0)
        return {status: 'absent', deleted: false};
    await writeText(file, text);
    return {status: 'removed', deleted: false};
}
