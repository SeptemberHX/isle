// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Settings runs outside GNOME Shell: nothing it imports may import the shell's own modules or libraries.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../gnome-extension');
const SHELL_ONLY = /^(resource:\/\/\/org\/gnome\/shell\/|gi:\/\/(St|Clutter|Meta|Mtk|Shell|Cogl)(\?|$))/;

/** Every module `file` imports, with what each one imports, from the extension's own files. */
function imports(file, seen = new Map()) {
    if (seen.has(file))
        return seen;
    const specs = [...readFileSync(file, 'utf8').matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);
    seen.set(file, specs);
    for (const spec of specs.filter(s => s.startsWith('.')))
        imports(resolve(dirname(file), spec), seen);
    return seen;
}

test('nothing Settings loads imports GNOME Shell', () => {
    const bad = [...imports(resolve(root, 'prefs.js'))].flatMap(([file, specs]) =>
        specs.filter(spec => SHELL_ONLY.test(spec)).map(spec => `${file.slice(root.length + 1)}: ${spec}`));
    assert.deepEqual(bad, []);
});

/** What `file` exports by name. */
function exported(file) {
    const source = readFileSync(file, 'utf8');
    const names = [...source.matchAll(/^export (?:async )?(?:const|let|function\*?|class) (\w+)/gm)].map(m => m[1]);
    for (const [, list] of source.matchAll(/^export \{([^}]*)\}/gm))
        names.push(...list.split(',').map(name => name.trim().split(/\s+as\s+/).at(-1)).filter(Boolean));
    return new Set(names);
}

// A name one module moved elsewhere fails only as GNOME Shell loads the extension: found here instead.
test('every name imported from one of Isle\'s modules is exported there', () => {
    const missing = [];
    for (const entry of ['extension.js', 'prefs.js']) {
        for (const file of imports(resolve(root, entry)).keys()) {
            const source = readFileSync(file, 'utf8');
            for (const [, list, spec] of source.matchAll(/^import \{([^}]*)\} from '(\.[^']*)';/gm)) {
                const names = exported(resolve(dirname(file), spec));
                for (const name of list.split(',').map(one => one.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
                    if (!names.has(name))
                        missing.push(`${file.slice(root.length + 1)}: ${name} from ${spec}`);
                }
            }
        }
    }
    assert.deepEqual(missing, []);
});
