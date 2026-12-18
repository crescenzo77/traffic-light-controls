// SPDX-License-Identifier: GPL-2.0-or-later
//
// Manages read-only gtk.css exposure in ~/.local/share/flatpak/overrides/global.
// Pure INI helpers can be unit-tested without Gio; async file helpers never
// follow symlinks and remove only the tokens this extension added.

import GLib from 'gi://GLib';

import {editFile} from './cssFiles.js';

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

// Preserve the exact text of unrelated lines, including CRLFs, blank lines
// and a missing final newline. Tag only sections/keys that we insert.
const EMPTY_KEY = '# traffic-light-controls-pro: pre-existing empty filesystems';
const NEW_SECTION = '# traffic-light-controls-pro: added Context';
const NEW_KEY = '# traffic-light-controls-pro: added filesystems';
const JOINED_KEY = '# traffic-light-controls-pro: added filesystems after unterminated header';

function context(text) {
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let header = -1;
    let key = -1;
    let inContext = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith('[') && line.endsWith(']')) {
            inContext = line === '[Context]';
            if (inContext) {
                if (header >= 0)
                    throw new Error('Ambiguous Flatpak Context sections');
                header = i;
            }
        } else if (inContext && /^filesystems\s*=/.test(line)) {
            if (key >= 0)
                throw new Error('Ambiguous Flatpak filesystems keys');
            key = i;
        }
    }
    const raw = lines[key] ?? '';
    const prefix = raw.slice(0, raw.indexOf('=') + 1);
    const value = raw.slice(prefix.length).replace(/\r?\n$/, '');
    const ending = raw.slice(prefix.length + value.length);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    return {lines, header, key, prefix, value, ending, eol};
}

export function addFlatpakFilesystems(text, wanted) {
    const {lines, header, key, prefix, value, ending, eol} = context(text);
    const existing = splitTokens(value).map(baseFilesystem);
    const added = [];
    for (const token of wanted) {
        const base = baseFilesystem(token);
        if (!existing.includes(base) && !existing.includes(`!${base}`)) {
            added.push(token);
            existing.push(base);
        }
    }
    if (!added.length)
        return {text, added};

    const tokens = `${added.join(';')};`;
    if (key >= 0) {
        // Prepend if appending would require changing the user's delimiters.
        const next = value.endsWith(';') ? value + tokens : tokens + value;
        lines[key] = prefix + next + ending;
        if (!value)
            lines.splice(key, 0, EMPTY_KEY + eol);
    } else if (header >= 0) {
        const joined = !lines[header].endsWith('\n');
        const marker = joined ? eol + JOINED_KEY : NEW_KEY;
        lines.splice(header + 1, 0, marker + eol, `filesystems=${tokens}${eol}`);
    } else {
        lines.unshift(NEW_SECTION + eol, '[Context]' + eol, `filesystems=${tokens}${eol}`);
    }
    return {text: lines.join(''), added};
}

export function removeFlatpakFilesystems(text, tokensToRemove) {
    const unchanged = {text, removed: [], empty: text === ''};
    if (!text || !tokensToRemove?.length)
        return unchanged;
    const {lines, header, key, prefix, value, ending} = context(text);
    if (key < 0)
        return unchanged;

    // Drop at most one occurrence per grant. Preserve other tokens exactly.
    const pending = new Set(tokensToRemove);
    const removed = [];
    const kept = value.split(';').filter(token => {
        if (!pending.delete(token.trim()))
            return true;
        removed.push(token.trim());
        return false;
    }).join(';');
    if (!removed.length)
        return unchanged;
    const marker = lines[key - 1]?.trim();
    const addedKey = marker === NEW_KEY || marker === JOINED_KEY;
    const addedSection = lines[header - 1]?.trim() === NEW_SECTION;
    const complete = pending.size === 0;
    lines[key] = prefix + kept + ending;
    if (!kept && marker === EMPTY_KEY) {
        lines.splice(key - 1, 1);
    } else if (!kept && (addedKey || addedSection)) {
        lines.splice(key, 1);
        if (addedKey) {
            lines.splice(key - 1, 1);
            if (marker === JOINED_KEY && header === lines.length - 1)
                lines[header] = lines[header].replace(/\r?\n$/, '');
        }
        if (addedSection) {
            // Preserve comments and blank lines that predated the new
            // section, as well as any keys the user has since added.
            const next = lines.slice(header + 1).find(line => line.trim() && !line.trimStart().startsWith('#'));
            if (!next || next.trimStart().startsWith('['))
                lines.splice(header, 1);
            lines.splice(header - 1, 1);
        }
    } else if (complete && kept && (addedKey || addedSection || marker === EMPTY_KEY) &&
        !splitTokens(kept).some(t => t === FLATPAK_GTK3_TOKEN || t === FLATPAK_GTK4_TOKEN)) {
        // A user added other grants while Pro was active.
        lines.splice(addedSection ? header - 1 : key - 1, 1);
    } else if (!kept && lines.length === 2 && header === 0 && key === 1 &&
        lines[0] === '[Context]\n' && prefix === 'filesystems=' && ending === '\n') {
        // Legacy releases created this exact two-line file without markers.
        return {text: '', removed, empty: true};
    }
    const out = lines.join('');
    return {text: out, removed, empty: out === ''};
}

export function syncFlatpakOverrides(path, wanted, previous = [], active) {
    return editFile(path, (before, exists) => {
        const unwanted = previous.filter(t => !wanted.includes(t));
        const kept = removeFlatpakFilesystems(before, unwanted);
        const {text, added} = addFlatpakFilesystems(kept.text, wanted);
        const trackedTokens = [...new Set([...previous.filter(t => wanted.includes(t)), ...added])];
        if (text === before)
            return {status: 'unchanged', created: false, trackedTokens};
        return {status: 'written', text, created: !exists, unowned: exists && !before, trackedTokens};
    }, active);
}

export function clearFlatpakOverrides(path, previous, {deleteIfEmpty}, active) {
    return editFile(path, before => {
        const {text, removed, empty} = removeFlatpakFilesystems(before, previous);
        if (!removed.length)
            return {status: 'absent', deleted: false};
        const deleted = deleteIfEmpty && empty;
        return {status: 'removed', text: deleted ? null : text, deleted};
    }, active);
}
