// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import assert from 'node:assert/strict';
import test from 'node:test';

import {ACT_NAMES, Cat, HEIGHT, IDLE_ACTS, STYLES, WIDTH} from '../../gnome-extension/src/cat.js';
import {stateFor} from '../../gnome-extension/src/pet.js';

const calm = {now: 0, focusing: false, worried: false, singing: false, alerting: false, hovered: false, idle: 0};
const STATES = ['awake', 'curious', 'waking', 'happy', 'satisfied', 'music', 'worried', 'focused', 'dozing', 'sleeping'];

// A pen that keeps the box of all it is asked to draw, and the colours.
function recorder() {
    let quiet = 0;
    const box = {left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity, shapes: 0, colours: new Set()};
    const reach = (x, y, by = 0) => {
        if (quiet)
            return;
        assert.ok(Number.isFinite(x) && Number.isFinite(y), 'a point is a number');
        box.left = Math.min(box.left, x - by);
        box.right = Math.max(box.right, x + by);
        box.top = Math.min(box.top, y - by);
        box.bottom = Math.max(box.bottom, y + by);
    };
    // Not counted: what is drawn only to be cut to the cat's shape.
    const seen = color => {
        if (color.gradient) {
            assert.equal(color.gradient.length, 4);
            assert.ok(color.stops.length >= 2);
        } else {
            assert.equal(color.length, 3);
            assert.ok(color.every(c => c >= 0 && c <= 255));
        }
        box.colours.add(JSON.stringify(color));
        box.shapes++;
    };
    return {box, pen: {
        path: (points, width, color) => (seen(color), points.forEach(([x, y]) => reach(x, y, width / 2))),
        seg: (a, b, width, color) => (seen(color), [a, b].forEach(([x, y]) => reach(x, y, width / 2))),
        circle: (x, y, r, color) => (seen(color), reach(x, y, r)),
        fill: (x, y, width, height, r, color) => (seen(color), reach(x, y), reach(x + width, y + height)),
        poly: (points, color) => (seen(color), points.forEach(([x, y]) => reach(x, y))),
        text: (x, base, text, size, color) => (seen(color), reach(x, base - size * 0.6), reach(x + size * 0.6, base)),
        faded: (k, draw) => draw(),
        layer: (k, draw) => draw(),
        masked: (shape, paint) => {
            shape();
            quiet++;
            paint();
            quiet--;
        },
        erase: draw => draw(),
        pixelated: (cell, draw) => draw(),
        sprite: () => assert.fail('a cat has no strips'),
    }};
}

test('a cat lives the eyes\' life: the same states, a reaction that ends, a waking after a rest', () => {
    const cat = new Cat('orange');
    assert.equal(stateFor(cat, calm), 'awake');
    assert.equal(stateFor(cat, {...calm, singing: true}), 'music');
    cat.react('happy');
    assert.equal(stateFor(cat, {...calm, focusing: true}), 'happy');
    cat.advance(30, false);
    assert.ok(cat.reaction);
    cat.advance(2.7, true);
    assert.equal(cat.reaction, null);
    assert.equal(cat.expressions.current, null);

    cat.noticeIdle(200, 100);
    cat.step(stateFor(cat, {...calm, now: 100, idle: 200}), 100, 0.05, [0, 0], true);
    assert.equal(cat.state, 'sleeping');
    cat.noticeIdle(0.1, 101);
    assert.equal(stateFor(cat, {...calm, now: 101, idle: 0.1}), 'waking');
    assert.equal(stateFor(cat, {...calm, now: 104, idle: 3}), 'awake');
});

test('whatever it does, in every look, it stays in its box', () => {
    for (const coat of Object.keys(STYLES)) {
        for (const state of STATES) {
            const cat = new Cat(coat);
            if (['happy', 'satisfied'].includes(state))
                cat.react(state);
            // Fifty seconds of it, the pointer going round, drawn at each step.
            for (let frame = 0; frame < 520; frame++) {
                const t = frame / 20;
                cat.step(state, t, 1 / 20, [Math.sin(t) * 3, Math.cos(t * 1.3) * 1.5], true);
                const {box, pen} = recorder();
                cat.draw(pen, WIDTH / 2, t, true, frame % 2 === 0);
                assert.ok(box.shapes > 5, `${coat} ${state}: drawn`);
                assert.ok(box.left >= 0 && box.right <= WIDTH && box.top >= 0 && box.bottom <= HEIGHT,
                    `${coat} ${state} at ${t.toFixed(2)} s: ${JSON.stringify({...box, colours: undefined})}`);
            }
        }
    }
});

const inBox = box => box.left >= 0 && box.right <= WIDTH && box.top >= 0 && box.bottom <= HEIGHT;

test('awake it does each thing of its own in turn, and comes back to sit', () => {
    const cat = new Cat('tabby');
    const done = new Set();
    for (let frame = 0; frame < 20 * 400; frame++) {
        const t = frame / 20;
        cat.step('awake', t, 1 / 20, [0, 0], true);
        if (cat.act)
            done.add(cat.act.name);
        const {box, pen} = recorder();
        cat.draw(pen, WIDTH / 2, t);
        assert.ok(inBox(box), `${cat.act?.name ?? cat.rest} at ${t} s: ${JSON.stringify({...box, colours: undefined})}`);
        assert.ok(Math.abs(cat.px) <= 5.001);
    }
    // By day, the pointer far off and still: all it does unasked, and nothing else.
    assert.deepEqual([...done].sort(), [...IDLE_ACTS].sort());
});

test('anything it does, from anywhere in its box and looking either way, stays in the box', () => {
    for (const name of ACT_NAMES) {
        for (const [px, dir] of [[-5, 1], [5, -1], [0, 1], [0, -1]]) {
            const cat = new Cat('tuxedo');
            Object.assign(cat, {px, dir});
            for (let frame = 0; frame < 10; frame++)
                cat.step('awake', frame / 20, 1 / 20, [0, 0], true);
            cat.start(name);
            for (let frame = 10; cat.act?.name === name && frame < 400; frame++) {
                cat.step('awake', frame / 20, 1 / 20, [0, 0], true);
                const {box, pen} = recorder();
                cat.draw(pen, WIDTH / 2, frame / 20);
                assert.ok(inBox(box), `${name} from ${px} looking ${dir}, frame ${frame}: ${JSON.stringify({...box, colours: undefined})}`);
            }
        }
    }
});

// Steps `cat` for `seconds` in `state`, the pointer where `pointer(t)` says ({dx, dy, speed, over, typing, night});
// returns the names of what it did.
function live(cat, state, seconds, pointer, from = 0) {
    const did = [];
    for (let frame = 0; frame < seconds * 20; frame++) {
        const t = from + frame / 20;
        const p = {dx: 0, dy: 15, speed: 0, over: false, typing: false, night: false, ...pointer(t)};
        cat.sense(p);
        cat.step(state, t, 1 / 20, [Math.max(-3, Math.min(3, p.dx / 28)), 0], true);
        if (cat.act && did.at(-1) !== cat.act.name)
            did.push(cat.act.name);
        const {box, pen} = recorder();
        cat.draw(pen, WIDTH / 2, t);
        assert.ok(inBox(box), `${cat.act?.name ?? state} at ${t} s: ${JSON.stringify({...box, colours: undefined})}`);
    }
    return did;
}

test('it faces the pointer, and goes to the end of its box the pointer is far off at', () => {
    const cat = new Cat();
    live(cat, 'awake', 3, () => ({dx: -60}));
    assert.equal(cat.dir, -1);
    const did = live(cat, 'awake', 12, () => ({dx: 400}), 3);
    assert.ok(did.includes('walk'), did.join());
    assert.ok(Math.abs(cat.px - 5) < 0.1);
    assert.equal(cat.dir, 1);
});

test('a pointer that comes by is watched, batted at while it moves, and pounced on', () => {
    const cat = new Cat();
    const did = live(cat, 'curious', 6, t => ({dx: 20 + Math.sin(t * 3) * 6, dy: 20, speed: 60}));
    assert.ok(cat._batting > 0);
    assert.ok(did.includes('pounce'), did.join());
    // Not pounced on again at once.
    assert.equal(live(cat, 'curious', 5, t => ({dx: -20 + Math.sin(t * 3) * 6, dy: 20, speed: 60}), 6).filter(name => name === 'pounce').length, 0);
});

test('a pointer that shoots past startles it, one that goes round it makes it dizzy, one that stops bores it', () => {
    const fast = new Cat();
    assert.deepEqual(live(fast, 'curious', 1.5, t => ({dx: 20, dy: 20, speed: t < 0.2 ? 2000 : 0})), ['startle']);
    const round = new Cat();
    const did = live(round, 'curious', 4, t => ({dx: Math.cos(t * 6) * 25, dy: 14 + Math.sin(t * 6) * 12, speed: 150}));
    assert.ok(did.includes('dizzy'), did.join());
    // Still for long, it goes back to what it does of itself; moved, it is watched again.
    const still = new Cat();
    const idle = live(still, 'curious', 16, () => ({dx: 30, dy: 30}));
    assert.ok(still._bored);
    assert.ok(idle.some(name => IDLE_ACTS.includes(name)), idle.join());
    live(still, 'curious', 0.2, () => ({dx: 30, dy: 30, speed: 80}), 16);
    assert.equal(still._bored, false);
});

test('the pointer on it strokes it, a click pokes it, the wheel has it lean in', () => {
    const cat = new Cat();
    live(cat, 'curious', 3, () => ({over: true, speed: 20}));
    assert.ok(cat.props.some(prop => prop.kind === 'purr'));
    assert.equal(cat.act, null);
    // Three pokes each get their own answer; poked on and on, it turns its back.
    const answers = [];
    for (let poke = 0; poke < 2; poke++) {
        cat.poke();
        answers.push(cat.act.name);
        live(cat, 'curious', 0.5, () => ({over: true}), 3 + poke);
    }
    cat.poke();
    answers.push(cat.act.name);
    assert.deepEqual(answers, ['hop', 'swat', 'huff']);
    const before = cat.dir;
    live(cat, 'curious', 2, () => ({dx: 30 * before, over: false, speed: 50}), 5);
    assert.equal(cat.act.name, 'huff');
    assert.equal(cat.dir, before);
    cat.act = null;
    cat.stroke();
    assert.equal(cat.act.name, 'lean');
    // Asleep it is left to sleep.
    const asleep = new Cat();
    asleep.step('sleeping', 0, 1 / 20, [0, 0], true);
    asleep.poke();
    asleep.stroke();
    assert.equal(asleep.act, null);
});

test('it types along, looks at what comes and what is copied, and is slow at night', () => {
    const cat = new Cat();
    assert.deepEqual(live(cat, 'awake', 3.6, () => ({typing: true})), ['type']);
    // Not again for a while.
    cat.act = null;
    assert.ok(!live(cat, 'awake', 8, () => ({typing: true}), 4).includes('type'));
    const looks = new Cat();
    looks.notice('alert');
    assert.deepEqual(live(looks, 'awake', 0.2, () => ({})), ['perk']);
    looks.act = null;
    looks.notice('copy');
    assert.deepEqual(live(looks, 'awake', 0.2, () => ({}), 1), ['sniff']);
    const late = new Cat();
    const did = live(late, 'awake', 40, () => ({night: true}));
    assert.ok(did.includes('yawn') && did.includes('lie'), did.join());
    assert.ok(!did.includes('zoom') && !did.includes('yarn'));
});

test('it is pleased, sings and sleeps in more ways than one', () => {
    const cat = new Cat();
    const shapes = new Set();
    for (let round = 0; round < 3; round++) {
        cat.react('happy');
        for (let frame = 0; frame < 12; frame++)
            cat.step('happy', frame / 20, 1 / 20, [0, 0], true);
        shapes.add(JSON.stringify(cat._pose.fl.map(Math.round)));
    }
    assert.equal(shapes.size, 3);
});

test('with animations off, or unseen, it does nothing of its own', () => {
    const still = new Cat();
    for (let frame = 0; frame < 20 * 60; frame++) {
        still.step('awake', frame / 20, 1 / 20, [0, 0], true, false);
        assert.equal(still.act, null);
    }
    const unseen = new Cat();
    for (let frame = 0; frame < 20 * 60; frame++)
        unseen.step('awake', frame / 20, 1 / 20, [0, 0], false);
    assert.equal(unseen.act, null);
    assert.equal(unseen.age, 0);
});

test('nineteen looks, each drawn its own way', () => {
    const looks = Object.keys(STYLES);
    assert.equal(looks.length, 19);
    const drawn = looks.map(look => {
        const cat = new Cat(look);
        cat.step('awake', 0, 1 / 20, [0, 0], true);
        const {box, pen} = recorder();
        const calls = [];
        for (const name of ['layer', 'masked', 'erase', 'pixelated']) {
            const call = pen[name];
            pen[name] = (...args) => (calls.push(name), call(...args));
        }
        cat.draw(pen, WIDTH / 2, 0);
        return `${[...box.colours].sort().join(" ")} ${calls.join(" ")} ${box.shapes}`;
    });
    drawn.forEach((one, index) => assert.equal(drawn.indexOf(one), index, `${looks[index]} is drawn as ${looks[drawn.indexOf(one)]}`));
    // A name that is no look is the plain one.
    assert.equal(new Cat('tiger').style, STYLES.moon);
});

test('on a light island a pale cat gets a line round it', () => {
    for (const look of ['moon', 'line', 'glass', 'ink']) {
        const colours = light => {
            const cat = new Cat(look);
            cat.step('awake', 0, 1 / 20, [0, 0], true);
            const {box, pen} = recorder();
            cat.draw(pen, WIDTH / 2, 0, true, light);
            return [...box.colours].sort().join(' ');
        };
        assert.notEqual(colours(true), colours(false), look);
    }
});
