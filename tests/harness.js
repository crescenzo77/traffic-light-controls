// SPDX-License-Identifier: GPL-2.0-or-later
// Minimal test runner for gjs -m. Exits non-zero when any test fails.

import System from 'system';

const tests = [];

export function test(name, fn) {
    tests.push({name, fn});
}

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

export async function run(suite) {
    let failed = 0;
    for (const {name, fn} of tests) {
        try {
            // eslint-disable-next-line no-await-in-loop
            await fn();
            print(`ok - ${suite}: ${name}`);
        } catch (e) {
            failed++;
            print(`not ok - ${suite}: ${name}\n  ${e.message}`);
        }
    }
    print(`# ${suite}: ${tests.length - failed}/${tests.length} passed`);
    if (failed)
        System.exit(1);
}
