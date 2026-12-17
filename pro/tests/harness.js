// SPDX-License-Identifier: GPL-2.0-or-later
// Minimal test runner for gjs -m. Supports both queued run(suite) and direct finish().

import System from 'system';

const queued = [];
let directPassed = 0;
let directFailed = 0;

export function assert(condition, message = 'assertion failed') {
    if (!condition)
        throw new Error(message);
}

export function assertEqual(actual, expected, message = '') {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e)
        throw new Error(`${message}\n  expected: ${e}\n  actual:   ${a}`);
}

export function assertDeepEqual(actual, expected, message = '') {
    assertEqual(actual, expected, message);
}

export function test(name, fn) {
    queued.push({name, fn});
}

export async function testAsync(name, fn) {
    try {
        await fn();
        directPassed++;
        print(`ok - ${name}`);
    } catch (e) {
        directFailed++;
        print(`not ok - ${name}\n  ${e.message ?? e}`);
    }
}

export async function run(suite) {
    let failed = 0;
    for (const {name, fn} of queued) {
        try {
            // eslint-disable-next-line no-await-in-loop
            await fn();
            print(`ok - ${suite}: ${name}`);
        } catch (e) {
            failed++;
            print(`not ok - ${suite}: ${name}\n  ${e.message ?? e}`);
        }
    }
    print(`# ${suite}: ${queued.length - failed}/${queued.length} passed`);
    queued.length = 0;
    if (failed)
        System.exit(1);
}

export function finish() {
    // Run any queued sync tests too.
    for (const {name, fn} of queued) {
        try {
            fn();
            directPassed++;
            print(`ok - ${name}`);
        } catch (e) {
            directFailed++;
            print(`not ok - ${name}\n  ${e.message ?? e}`);
        }
    }
    queued.length = 0;
    print(`# ${directPassed} passed, ${directFailed} failed`);
    if (directFailed > 0)
        System.exit(1);
}
