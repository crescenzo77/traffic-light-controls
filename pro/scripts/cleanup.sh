#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# A private D-Bus session may exit before the doc and gvfs mounts detach.
cleanup_test_dir() {
    for dir_path in "$@"; do
        tries=0
        while ! rm -rf --one-file-system -- "$dir_path" 2>/dev/null; do
            tries=$((tries + 1))
            if [ "$tries" -ge 30 ]; then
                echo "Could not remove temporary directory $dir_path" >&2
                return 1
            fi
            sleep 0.1
        done
    done
}
