// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// The resting island: the clock, a moon before it in Do Not Disturb, between one sign on each side. Left: the first
// live activity (recording, call, music, the timer's ring). Right: a warning, a call's muted microphone, the next
// activity's sign, or what goes with the first (the song's bars); then the privacy dots. It is as wide as what it
// shows: both sides as wide as the wider, each sign as far in from its end as from the top and bottom.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {paletteFor} from './bot.js';
import {BotIcon} from './botIcon.js';
import {cssLength, iconSize, onUiScale, px, uiScale} from './compat.js';
import * as Format from './format.js';
import {_} from './i18n.js';
import * as Palette from './palette.js';
import * as Playback from './playback.js';
import * as Theme from './theme.js';
import {watchClock} from './wallClock.js';
import {leftOf} from './timerRules.js';
import {Companion} from './companion.js';
import {degrees, iconName, isStale} from './weather.js';
import {Art, Bars, LOW_BATTERY, PrivacyDots, RecordingDot, Ring, icon, restsAt, slideBy} from './widgets.js';

/** Sizes hanging below the top bar, and inside it with smaller text, in CSS pixels. `clock` is the
 * island with nothing beside the clock, and the least it gets beside an activity. */
const SIZES = {
    hanging: {clock: 152, art: 24, artRadius: 6, ring: 20, bars: 16, moon: 14, call: 15, bot: 19.5},
    // In the bar (34 px with the island in it, see the stylesheet) a sign is 3 px clear of the island above and
    // below: 24 px in a notch (30 px with the space below it), 22 px in a pill (28 px).
    inBar: {clock: 140, art: 24, artRadius: 6, ring: 19, bars: 15, moon: 14, call: 15, bot: 19},
    pillInBar: {clock: 140, art: 22, artRadius: 6, ring: 17, bars: 14, moon: 14, call: 15, bot: 17.5},
};
/** The same with Settings → Size on Large: the bar 2 px taller again (36 px), every sign and the type larger with
 * it, as clear of the island's edge as on Standard. */
const LARGE_SIZES = {
    hanging: {clock: 164, art: 27, artRadius: 7, ring: 22, bars: 18, moon: 15, call: 16, bot: 21.5},
    inBar: {clock: 152, art: 26, artRadius: 7, ring: 21, bars: 17, moon: 15, call: 16, bot: 20.5},
    pillInBar: {clock: 152, art: 24, artRadius: 7, ring: 19, bars: 15, moon: 15, call: 16, bot: 19},
};
/** The island's height below the top bar, or in it, until it is laid out (see `vfunc_allocate`); and its
 * corners' radius (COMPACT_RADIUS and IN_BAR_RADIUS in controller.js). */
const PILL_HEIGHT = {hanging: 32, inBar: 28};
/** The clock alone in a pill (Settings → Shape), which needs not hold the bar's middle as the notch does: narrower. */
const PILL_CLOCK = {hanging: 126, inBar: 116};
const LARGE_PILL_CLOCK = {hanging: 134, inBar: 128};
/** The room each side of the time (and the day before it) at least, in CSS pixels: past the clock's own width, the
 * island grows by what it shows, by this much each side. */
const CLOCK_SIDE = {hanging: 26, inBar: 24};
const LARGE_CLOCK_SIDE = {hanging: 28, inBar: 26};
/** The companion's height over a sign's, in CSS pixels. */
const PET_OVER = 4;
/** The room the line sung has in place of the clock, in CSS pixels: about twenty Chinese characters, or a short
 * English line. */
const LYRIC_WIDTH = {hanging: 260, inBar: 240};
const CORNER_RADIUS = {hanging: 16, inBar: 10};
/** How far in from the island's end text on the right (the weather) sits, in CSS pixels: as far as the round sign's
 * ink on the left looks, where the inset that suits a round sign would crowd text. */
const TEXT_INSET = {hanging: 13, inBar: 10};
/** The song's title and artist in the clock's place (Settings) take this much at most, in CSS pixels; past it they
 * are cut short. */
const SONG_MAX = 200;
/** A new song: the cover and title fade out, the island takes its new width, and they fade back in (ms). */
const SONG_OUT_MS = 160;
const SONG_IN_DELAY_MS = 200;
const SONG_IN_MS = 320;
/** What rests is this opaque: the music bars while the song is paused, the timer's ring while it is. */
const PAUSED_OPACITY = 110;
/** How long a sign that is leaving takes to fade, before the sides are set anew and the island takes its width. */
const LEAVE_MS = 140;
/** How long the island waits before it narrows: wider again by then (a song paused and played, the next one's
 * lyrics come), it never moved. */
const NARROW_HOLD_MS = 160;
/** How long the line sung keeps its room once nothing is sung, the song still there (paused, or the next one's
 * lyrics not read yet). */
const LYRIC_HOLD_MS = 1500;
/** How long the time takes to its new place as the day or the weather beside it comes or goes. */
const GLIDE_MS = 320;
/** How often the timer's ring is redrawn; it moves too slowly to need more. */
const RING_REFRESH_S = 5;
/** The focus timer's colour: white while focusing, green on a break. */
export function timerColor(phase) {
    return phase === 'focus' || phase === 'idle' ? Palette.WHITE : Palette.GREEN;
}

/** Lays each child at its own size, centred, even past its box: a time fading out as a narrower one fades in
 * (the clock giving way to a recording's length) keeps its place, centred, rather than being pushed aside. */
const CentreLayout = GObject.registerClass(
class CentreLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container, _forHeight) {
        // No least width: given less (a wider time still fading out), it lets its child run past its edges.
        const widths = container.get_children().filter(child => child.visible).map(child => child.get_preferred_width(-1));
        return [0, Math.max(0, ...widths.map(([, natural]) => natural))];
    }

    vfunc_get_preferred_height(container, _forWidth) {
        const heights = container.get_children().filter(child => child.visible).map(child => child.get_preferred_height(-1));
        return [Math.max(0, ...heights.map(([min]) => min)), Math.max(0, ...heights.map(([, natural]) => natural))];
    }

    vfunc_allocate(container, box) {
        for (const child of container.get_children().filter(each => each.visible)) {
            const [, width] = child.get_preferred_width(-1);
            const [, height] = child.get_preferred_height(width);
            const x = Math.round(box.x1 + (box.get_width() - width) / 2), y = Math.round(box.y1 + (box.get_height() - height) / 2);
            child.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
        }
    }
});

/** The notifications' bell: the Notifications tab's icon, and a red dot on its corner (its last child) while some
 * are unread. */
function unreadBell() {
    const bell = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
    bell.add_child(new St.Icon({gicon: icon('isle-bell'), icon_size: 15, style_class: 'isle-unread-bell'}));
    bell.add_child(new St.Widget({style_class: 'isle-unread-badge', x_expand: true, y_expand: true,
        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START}));
    return bell;
}

/** The closed island's contents; emits `width-changed` when it needs another width. */
export const CompactView = GObject.registerClass({
    Signals: {'width-changed': {}},
}, class CompactView extends St.Widget {
    /** `privacy` and `call` are the shell's recording and call watchers. */
    _init(daemon, settings, privacy, call) {
        super._init({
            style_class: 'isle-compact',
            layout_manager: new Clutter.BinLayout(),
        });
        this._daemon = daemon;
        this._settings = settings;
        this._privacy = privacy;
        this._call = call;
        this._idle = false;
        this._inBar = false;
        /** In a pill (Settings → Shape): its ends as round as half its height (see `_fit`). */
        this._pill = false;
        this._timeouts = {};

        const row = new St.BoxLayout({style_class: 'isle-compact-row', x_expand: true, y_expand: true});
        this._row = row;
        this.add_child(row);

        // Each side's padding is its gap to the centre; `_fit` makes both as wide as the wider side. A sign sits
        // centred in a square as big as the cover at the island's end, so a round one is concentric with it.
        this._left = new St.Bin({style_class: 'isle-compact-slot isle-compact-start', x_expand: false, y_align: Clutter.ActorAlign.CENTER});
        this._lead = new St.Bin({y_align: Clutter.ActorAlign.CENTER});
        // Unread notifications with both sides taken: a red dot on the left sign's corner.
        this._leadBadge = new St.Widget({style_class: 'isle-unread-badge', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, visible: false});
        const leadBox = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER});
        leadBox.add_child(this._lead);
        leadBox.add_child(this._leadBadge);
        this._left.child = leadBox;
        // The timer: a ring filling as its phase runs, alone (nothing on the right) or beside the privacy dots.
        this._ring = new Ring({size: 20, lineWidth: 3});
        this._art = new Art({size: 24, radius: 6});
        // Unread notifications: the Notifications tab's bell with a red dot, on the left, else the right.
        this._bell = unreadBell();
        this._secondBell = unreadBell();
        this._recordingDot = new RecordingDot();
        // A call: a green phone, and on the right a red microphone while it is muted.
        this._phone = new St.Icon({gicon: icon('isle-phone-symbolic'), icon_size: iconSize(15), style_class: 'isle-call-icon', y_align: Clutter.ActorAlign.CENTER});
        this._micOff = new St.Icon({gicon: icon('isle-mic-off-symbolic'), icon_size: iconSize(15), style_class: 'isle-call-muted', y_align: Clutter.ActorAlign.CENTER});
        // isled is not running: what needs it cannot work (see the controller's service watch).
        this._serviceDown = new St.Icon({gicon: icon('dialog-warning-symbolic'), icon_size: iconSize(15), style_class: 'isle-compact-warning', y_align: Clutter.ActorAlign.CENTER});
        // The assistant at work with the island closed: still, but for a blink and a glance every few seconds.
        // In a slot as big as the cover's, as far in from the edge; a little smaller, as a solid shape looks bigger.
        this._assistant = new BotIcon(SIZES.hanging.art, this._botLook(), {body: SIZES.hanging.bot});
        this._assistant.y_align = Clutter.ActorAlign.CENTER;
        // The companion (Settings): a face of two eyes on a side nothing else takes, in the music bars' place
        // while a song plays (see companion.js). A little taller than the signs: it is mostly air.
        this._pet = new Companion(SIZES.hanging.art + PET_OVER, settings.get_string('companion-kind'));
        this._pet.y_align = Clutter.ActorAlign.CENTER;
        /** What the companion is pleased by, as it was last: reminders done, files on the shelf, the timer's phase. */
        this._petSeen = {};
        this._botLookChanged = ['bot-shape', 'bot-color', 'bot-glow'].map(key =>
            settings.connect(`changed::${key}`, () => (this._assistant.look = this._botLook())));
        this._botLookChanged.push(settings.connect('changed::companion', () => this._refresh()));
        this._botLookChanged.push(settings.connect('changed::companion-kind',
            () => (this._pet.kind = settings.get_string('companion-kind'))));

        const center = new St.Widget({layout_manager: new CentreLayout(), x_expand: true});
        const times = new St.Widget({layout_manager: new CentreLayout(), y_align: Clutter.ActorAlign.CENTER});
        // The day before the time (Settings), quieter; the time and, with a 12-hour clock, a smaller AM or PM: each
        // its own label, so each keeps its own size. The day goes beside an activity, where the room is the sides'.
        this._clockDate = new St.Label({style_class: 'isle-compact-date', y_align: Clutter.ActorAlign.END, visible: false});
        this._clockTime = new St.Label({style_class: 'isle-compact-clock', y_align: Clutter.ActorAlign.END});
        this._meridiem = new St.Label({style_class: 'isle-compact-meridiem', y_align: Clutter.ActorAlign.END, visible: false});
        this._clock = new St.BoxLayout({style_class: 'isle-compact-clock-row', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._clock.add_child(this._clockDate);
        this._clock.add_child(this._clockTime);
        this._clock.add_child(this._meridiem);
        // The weather after the time (Settings → Weather): its icon and the temperature, quieter, and as the day
        // only while no activity takes the sides' room.
        this._weatherIcon = new St.Icon({style_class: 'isle-compact-weather-icon', y_align: Clutter.ActorAlign.CENTER});
        this._weatherTemp = new St.Label({style_class: 'isle-compact-weather-temp', y_align: Clutter.ActorAlign.CENTER});
        this._weatherTemp.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._clockWeather = new St.BoxLayout({style_class: 'isle-compact-weather', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._clockWeather.add_child(this._weatherIcon);
        this._clockWeather.add_child(this._weatherTemp);
        this._clock.add_child(this._clockWeather);
        /** Whether there is weather to show beside the clock (see `_syncWeather`). */
        this._weatherOn = false;
        // The same on the island's right, across from the bell alone: the time stays in the middle, a sign on
        // each side of it, where the weather after the time would leave the right bare and the time off centre.
        this._sideWeatherIcon = new St.Icon({style_class: 'isle-compact-weather-icon', y_align: Clutter.ActorAlign.CENTER});
        this._sideWeatherTemp = new St.Label({style_class: 'isle-compact-weather-temp', y_align: Clutter.ActorAlign.CENTER});
        this._sideWeatherTemp.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._sideWeather = new St.BoxLayout({style_class: 'isle-compact-weather isle-compact-weather-side', y_align: Clutter.ActorAlign.CENTER});
        this._sideWeather.add_child(this._sideWeatherIcon);
        this._sideWeather.add_child(this._sideWeatherTemp);
        // How long the screen has been recording, in place of the clock. A call keeps the clock.
        this._elapsed = new St.Label({style_class: 'isle-compact-clock', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, visible: false});
        // The line being sung, in place of the clock (Settings → Appearance → Lyrics on the closed island): while a
        // song with synced lyrics plays and is the island's first activity. As wide whatever the line, so the island
        // keeps its width from one line to the next; a longer line ends in "…".
        this._lyric = new St.Label({style_class: 'isle-compact-lyric', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._lyric.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        /** Whether the line sung stands in for the clock (see `_syncLyric`). */
        this._lyricOn = false;
        // Never "1:0…": the one fading out may be wider than the room left for the one fading in.
        for (const time of [this._clockDate, this._clockTime, this._meridiem, this._elapsed])
            time.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        // The playing song's title and artist, in place of the clock (Settings): one label, so it is cut as one.
        this._song = new St.Label({style_class: 'isle-compact-song', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._song.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        /** The song shown ("title\nartist"), and the one a fade is making way for (see `_refresh`). */
        this._track = '';
        this._nextTrack = null;
        /** The clock alone with its sides (see CLOCK_SIDE), in stage pixels; 0 beside an activity. See `_fit`. */
        this._clockWidth = 0;
        times.add_child(this._clock);
        times.add_child(this._elapsed);
        times.add_child(this._lyric);
        times.add_child(this._song);
        // Do Not Disturb: a moon before the time (or what takes its place), whatever the sides hold.
        this._moon = new St.Icon({gicon: icon('isle-moon'), icon_size: iconSize(14), style_class: 'isle-dnd-moon', y_align: Clutter.ActorAlign.CENTER, visible: false});
        // As wide as the moon after the time, so the time itself is centred and the moon hangs before it.
        this._moonBalance = new St.Widget({visible: false});
        this._centerRow = new St.BoxLayout({style_class: 'isle-compact-clock-box', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._centerRow.add_child(this._moon);
        this._centerRow.add_child(times);
        this._centerRow.add_child(this._moonBalance);
        center.add_child(this._centerRow);

        // The right side: its sign in a square as the left's (or the timer's time), then the privacy dots, at the
        // island's end; its x_expand only aligns it in the side, which is told not to expand.
        this._rightSide = new St.Bin({style_class: 'isle-compact-slot isle-compact-end', x_expand: false, y_align: Clutter.ActorAlign.CENTER});
        this._trail = new St.BoxLayout({style_class: 'isle-compact-trail', x_expand: true, x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER});
        this._rightSide.child = this._trail;
        this._right = new St.Bin({x_expand: false, y_align: Clutter.ActorAlign.CENTER});
        this._trail.add_child(this._right);
        this._privacyDots = new PrivacyDots();
        this._trail.add_child(this._privacyDots);
        this._bars = new Bars({height: 16});
        // The next activity's sign: the timer's ring, a song's cover, a call's green phone (its length is on the open
        // island's pages).
        this._secondRing = new Ring({size: 20, lineWidth: 3});
        this._secondArt = new Art({size: 24, radius: 6});
        this._secondPhone = new St.Icon({gicon: icon('isle-phone-symbolic'), icon_size: iconSize(15), style_class: 'isle-call-icon', y_align: Clutter.ActorAlign.CENTER});
        /** The width the island needs for both sides around the centre, in stage pixels (0: no activity). */
        this._contentWidth = 0;
        /** The island's height where the signs sit, in stage pixels, once laid out; and the inset it gives. */
        this._pillHeight = 0;
        this._inset = -1;
        // The sides are told not to expand, or their children's x_expand (which the alignment needs) would widen them.
        for (const actor of [this._ring, this._art, this._bell, this._recordingDot, this._phone, this._bars, this._micOff,
            this._serviceDown, this._assistant, this._secondRing, this._secondArt, this._secondPhone, this._secondBell, this._pet])
            actor.set({x_align: Clutter.ActorAlign.CENTER, x_expand: true});
        // From its side's start: the room `_fit` leaves after it keeps it off the island's end.
        this._sideWeather.set({x_align: Clutter.ActorAlign.START, x_expand: true});

        row.add_child(this._left);
        row.add_child(center);
        row.add_child(this._rightSide);

        this._daemonChanged = daemon.connect('changed', (_daemon, key) => {
            this._petNotices(key);
            if (['nowPlaying', 'pomodoro', 'share', 'lyrics'].includes(key))
                this._refreshSoon();
            else if (key === 'weather')
                this._syncWeather();
        });
        this._lyricsChanged = settings.connect('changed::closed-lyrics', () => this._refresh());
        this._weatherChanged = ['weather-enabled', 'weather-closed'].map(key =>
            settings.connect(`changed::${key}`, () => this._syncWeather()));
        this._syncWeather();
        this._settingsChanged = settings.connect('changed::privacy-indicators', () => this._refresh());
        this._songChanged = settings.connect('changed::compact-song-title', () => this._refresh());
        this._dateChanged = settings.connect('changed::clock-date', () => {
            this._tickClock();
            this._refit();
        });
        this._pagesChanged = settings.connect('changed::hidden-pages', () => this._refresh());
        this._privacyChanged = privacy.connect('changed', () => this._refreshSoon());
        this._callChanged = call.connect('changed', () => this._refreshSoon());
        // Music bars only dance, and the times and the timer's ring only move, while this view is on screen.
        this.connect('notify::mapped', () => {
            this._syncBars();
            this._tickLyric();
            this._tickRecording();
            this._refreshRing();
            // Measure what could not be off the stage: the sides and the centre.
            if (this.mapped)
                this._refit();
        });
        this._tickClock();
        this._stopClock = watchClock(() => this._tickClock());
        this._refresh();
        // Another scale: the signs sized for it first (their own updates may come after this one), then measured.
        onUiScale(this, () => {
            this._sizeSigns();
            this._refresh();
        }, {now: false});
        this.connect('destroy', () => this._onDestroy());
    }

    /** Whether stage (`x`, `y`) is on the companion when it is a cat, which takes the pointer for itself: resting
     * there strokes it and opens nothing. */
    onPet(x, y) {
        return this._settings.get_boolean('companion') && this._pet.touches(x, y);
    }

    /** A click on the cat at stage (`x`, `y`); whether there was a cat to take it. */
    pokePet(x, y) {
        if (!this.onPet(x, y))
            return false;
        this._pet.poke();
        return true;
    }

    /** The wheel on the cat at stage (`x`, `y`); whether there was a cat to take it. */
    strokePet(x, y) {
        if (!this.onPet(x, y))
            return false;
        this._pet.stroke();
        return true;
    }

    /** Something went on for the companion to look at: 'alert'. */
    petNotice(name) {
        this._pet.notice(name);
    }

    /** The page the side at stage `x` opens (its sign's: music, the timer, a call, notifications), or null for
     * the clock, an empty side or a sign with no page of its own (the screen recording, the assistant). */
    pageAt(x) {
        const over = actor => {
            if (!actor.mapped)
                return false;
            const [actorX] = actor.get_transformed_position();
            const [width] = actor.get_transformed_size();
            return x >= actorX && x < actorX + width;
        };
        for (const [slot, page] of [[this._left, this._leftPage], [this._rightSide, this._rightPage]]) {
            if (page && over(slot))
                return page;
        }
        // The time (and the day before it) is the calendar's, the weather after it the weather's; not the line
        // sung or a recording's time in their place.
        if (this._clock.visible && over(this._clock))
            return over(this._clockWeather) ? 'weather' : 'calendar';
        return null;
    }

    /** The theme changed (the island asks, see its `refreshTheme`): the timer's colours follow it. */
    syncTheme() {
        this._refresh();
    }

    /** The time (and day) kept clear, its room kept, with Settings' Clock in the island off (#62): the island as wide
     * as ever, with nothing in it but what comes and goes. */
    set clockAway(away) {
        if (away === Boolean(this._clockAway))
            return;
        this._clockAway = away;
        const opacity = away ? 0 : 255;
        const animate = this.mapped && St.Settings.get().enable_animations;
        for (const time of [this._clockDate, this._clockTime, this._meridiem]) {
            time.remove_transition('opacity');
            if (animate)
                time.ease({opacity, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            else
                time.opacity = opacity;
        }
    }

    /** Its clock stays where it is as the island widens or narrows (see island.js `_onViewWidth`). */
    get keepsMiddle() {
        return true;
    }

    /** The width the island should have to fit what is shown. */
    get preferredWidth() {
        const size = this._sizes;
        // The clock alone (the island widens for the moon and the day only past the room it has), and no narrower
        // beside an activity.
        const place = this._inBar ? 'inBar' : 'hanging';
        const clock = this._pill ? (this._large ? LARGE_PILL_CLOCK : PILL_CLOCK)[place] : size.clock;
        return Math.max(px(clock), this._clockWidth, this._contentWidth);
    }

    /** Sizes both sides as wide as the wider (its sign, and its gap to the centre), and finds the width
     * that holds them around the centre. The privacy dots count in the right side. */
    _fit() {
        // Measured only on the stage; off it, the next refresh or showing does it.
        const stage = Boolean(this.get_stage());
        const widthOf = actor => (actor && stage ? Math.ceil(actor.get_preferred_width(-1)[1]) : 0);
        const size = this._sizes;
        // Set only when it changes: each refresh (a song's every update) would lay the row out again.
        const setWidth = (actor, width) => {
            if (!actor.natural_width_set || actor.natural_width !== width)
                actor.width = width;
        };
        // Each end's square as far in as it is from the top and bottom, and the cover's corner no nearer the
        // island's than that (a hanging island's are wider), in CSS pixels (St scales the style).
        const place = this._inBar ? 'inBar' : 'hanging';
        const pill = this._pillHeight / uiScale() || PILL_HEIGHT[place];
        // In a pill the ends are half its height round: a cover at an end keeps concentric with them.
        const corner = this._pill ? pill / 2 : CORNER_RADIUS[place];
        const inset = Math.max(0, Math.round((pill - size.art) / 2), Math.round(corner - size.artRadius));
        if (inset !== this._inset) {
            this._inset = inset;
            this._row.style = `padding: 0 ${cssLength(inset)};`;
        }
        const square = Math.round(px(size.art));
        // The companion is wider than a sign's square.
        const lead = this._lead.child === this._pet ? Math.max(square, widthOf(this._pet)) : square;
        setWidth(this._lead, lead);
        // Each part measured itself, never a box round one just resized: Clutter may still hand back the box's
        // size from before.
        const dots = this._privacyDots.visible ? widthOf(this._privacyDots) : 0;
        // Text last on the right keeps further in than a round sign.
        const text = this._right.child === this._sideWeather && !dots ? Math.round(px(Math.max(0, TEXT_INSET[place] - inset))) : 0;
        const right = this._right.visible ? Math.max(square, widthOf(this._right.child) + text) : 0;
        setWidth(this._right, right || square);
        const spacing = right && dots && stage ? this._trail.get_theme_node().get_length('spacing') : 0;
        // The dots alone sit in the end's square, as a sign would.
        this._trail.x_align = right ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER;
        const side = Math.max(this._lead.visible ? lead : 0, right + spacing + dots, dots && square);
        // Off the stage (Isle starting mid-song) there is no style to read: St complains and returns a blank one.
        const gap = side && stage ? this._left.get_theme_node().get_padding(St.Side.RIGHT) : 0;
        for (const slot of [this._left, this._rightSide])
            setWidth(slot, side && side + gap);
        const moon = this._moon.visible ? widthOf(this._moon) : 0;
        setWidth(this._moonBalance, moon);
        this._moonBalance.visible = this._moon.visible;
        // The day before the time, the two centred together; not beside an activity (music, a call, the timer, a
        // recording, the assistant at work), whose sides take its room. The unread bell alone leaves it.
        const {date, weather} = this._besideClock(this._lead.visible ? this._lead.child : null,
            this._right.visible ? this._right.child : null);
        const coming = [[this._clockDate, date], [this._clockWeather, weather]]
            .filter(([part, shown]) => shown && !part.visible).map(([part]) => part);
        // One that was leaving and stays after all (see `_refreshSoon`) comes back.
        for (const part of [this._clockDate, this._clockWeather]) {
            if (part._leaving && !coming.includes(part)) {
                part.remove_transition('opacity');
                part.opacity = part === this._clockDate && this._clockAway ? 0 : 255;
            }
            part._leaving = false;
        }
        if (date !== this._clockDate.visible || weather !== this._clockWeather.visible)
            this._glideTime();
        this._clockDate.visible = date;
        this._clockWeather.visible = weather;
        // What comes fades in: once shown, as ease() skips to the end on what is not.
        if (this._clock.mapped && St.Settings.get().enable_animations) {
            for (const part of coming) {
                // The day keeps clear with the clock away (see `clockAway`).
                const opacity = part === this._clockDate && this._clockAway ? 0 : 255;
                part.remove_transition('opacity');
                part.opacity = 0;
                part.ease({opacity, duration: GLIDE_MS, delay: 80, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
        // The time (and the day), each label measured itself, not the row round them, which may still give its size
        // from before; the moon's room on both sides of it.
        let time = 0, moonRoom = 0;
        if (stage) {
            const labels = [this._clockDate, this._clockTime, this._meridiem, this._clockWeather].filter(label => label.visible);
            const dayGap = date ? Math.ceil(this._clockDate.get_theme_node().get_margin(St.Side.RIGHT)) : 0;
            time = this._privacy.recording ? widthOf(this._elapsed)
                : this._showsSong ? this._fitSong()
                : this._lyricOn ? Math.round(px(LYRIC_WIDTH[place]))
                : labels.reduce((sum, label) => sum + widthOf(label), 0) +
                  this._clock.get_theme_node().get_length('spacing') * (labels.length - 1) + dayGap;
            moonRoom = moon ? 2 * (moon + this._centerRow.get_theme_node().get_length('spacing')) : 0;
            if (this._lyricOn)
                setWidth(this._lyric, time);
        }
        // The clock alone with its sides: the island no wider than that needs, nor than the clock alone.
        const clockWidth = !side && time ? time + moonRoom + 2 * px((this._large ? LARGE_CLOCK_SIDE : CLOCK_SIDE)[place]) : 0;
        this._clockWidth = 2 * Math.ceil(clockWidth / 2);
        if (!side) {
            this._contentWidth = 0;
            return;
        }
        const width = 2 * px(inset) + 2 * (side + gap) + time + moonRoom;
        // Even, so the centre sits on whole pixels.
        this._contentWidth = 2 * Math.ceil(width / 2);
    }

    /** Whether the day and the weather show beside the time, with `left` and `right` the signs at the island's ends
     * (null: none). */
    _besideClock(left, right) {
        const beside = right === this._sideWeather;
        // The bell and the companion are no activity: beside them the day and the weather keep their room.
        const quiet = sign => sign === this._bell || sign === this._pet;
        const activity = Boolean((left && !quiet(left)) || (right && !beside && !quiet(right)));
        return {
            date: this._settings.get_boolean('clock-date') && !activity && !this._privacy.recording,
            weather: Boolean(this._weatherOn) && !activity && !beside && !this._privacy.recording,
        };
    }

    // The day or the weather beside the time is about to come or go: the time glides to its new place rather than
    // jumping there.
    _glideTime() {
        if (!this.mapped || !this._clock.mapped || !St.Settings.get().enable_animations)
            return;
        // On screen: the view's middle keeps its place there, whatever width the view and the island take.
        const time = this._clockTime;
        const place = () => time.get_transformed_position()[0];
        const before = place();
        if (this._glide)
            time.disconnect(this._glide);
        // Laid out anew: where it is now, less what it is slid by, is where it goes.
        this._glide = time.connect('notify::allocation', () => {
            const offset = Math.round(before - (place() - time.translation_x));
            time.disconnect(this._glide);
            this._glide = 0;
            this._cancel('glide');
            for (const part of [time, this._meridiem])
                slideBy(part, 'x', offset, 0, {duration: GLIDE_MS});
        });
        // Not laid out anew after all: nothing to glide.
        this._later('glide', 250, () => {
            time.disconnect(this._glide);
            this._glide = 0;
        });
    }

    /** The song's label as wide as its words, SONG_MAX at most (cut short past it); that width, in stage pixels. */
    _fitSong() {
        const text = this._song.clutter_text;
        // Measured only for new words or another size of type, and on a copy laid out with no width: the label's
        // own, once cut short, would answer with the width it was cut to.
        const key = `${this._songMarkup}\n${text.font_name}`;
        if (key !== this._songKey) {
            this._songKey = key;
            const layout = text.get_layout().copy();
            layout.set_width(-1);
            this._songWidth = Math.min(layout.get_pixel_size()[0], Math.round(px(SONG_MAX)));
        }
        if (!this._song.natural_width_set || this._song.natural_width !== this._songWidth)
            this._song.width = this._songWidth;
        return this._songWidth;
    }

    /** The island's height sets how far in the signs sit: measured again when it changes. */
    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const height = box.get_height() - this.get_theme_node().get_padding(St.Side.TOP);
        if (height > 0 && Math.abs(height - this._pillHeight) >= 0.5) {
            this._pillHeight = height;
            // Not while being laid out: the island takes another width from it.
            this._later('inset', 0, () => this._refit());
        }
    }

    /** Measures again after a time changed its length, asking for another width if it needs one. */
    _refit() {
        this._fit();
        this._announce();
    }

    /** Tells the island of another width: at once when wider, after a moment when narrower (see NARROW_HOLD_MS). */
    _announce(now = false) {
        const width = this.preferredWidth;
        if (width === this._announced) {
            this._cancel('narrow');
            return;
        }
        if (!now && width < this._announced && this.mapped && St.Settings.get().enable_animations) {
            if (!this._timeouts.narrow)
                this._later('narrow', NARROW_HOLD_MS, () => this._announce(true));
            return;
        }
        this._cancel('narrow');
        this._announced = width;
        this.emit('width-changed');
    }

    /** The island is `offset` px wider (or, below 0, narrower) at each end than this view, on its way to the
     * view's width (see island.js `_sync`): the sides keep to its ends, coming and going with them. */
    rideEnds(offset) {
        if (this._left.translation_x !== -offset)
            this._left.translation_x = -offset;
        if (this._rightSide.translation_x !== offset)
            this._rightSide.translation_x = offset;
    }

    /** Privacy dots are on in Settings and something is using the camera, microphone or screen. */
    _showingPrivacy() {
        return this._settings.get_boolean('privacy-indicators') && this._privacy.any;
    }

    /** Whether some notifications are unread: the bell's red dot. With the left taken the bell goes on the right
     * in place of what goes with the first activity, else it is a red dot on the left sign. */
    set unseenNotifications(unseen) {
        if (unseen === this._unseen)
            return;
        this._unseen = unseen;
        this._refreshSoon();
    }

    // The companion is pleased when something is done: a focus session over, a reminder ticked, a file put on
    // the shelf (as Daozai's is). `key` is what changed in isled's state.
    _petNotices(key) {
        const {state} = this._daemon;
        const seen = this._petSeen;
        const more = (name, count) => {
            const before = seen[name];
            seen[name] = count;
            return before !== undefined && count > before;
        };
        let pleased = false;
        if (key === 'tasks')
            pleased = more('done', (state.tasks ?? []).filter(task => task.done).length);
        else if (key === 'shelf')
            pleased = more('shelf', (state.shelf ?? []).length);
        else if (key === 'pomodoro') {
            const phase = state.pomodoro?.phase;
            pleased = seen.phase === 'focus' && phase !== 'focus' && phase !== 'idle' && phase !== undefined;
            seen.phase = phase;
        } else if (key === 'system') {
            const {battery, network} = state.system ?? {};
            this._pet.worried = Boolean(battery && battery.percent <= LOW_BATTERY && !battery.charging) ||
                network?.connected === false;
        }
        if (pleased && this._settings.get_boolean('companion'))
            this._pet.cheer();
    }

    /** Whether there are notifications, read or not: the bell stays, on a side that is free, until they are
     * cleared; without its red dot once all are read. */
    set waitingNotifications(waiting) {
        if (waiting === this._waiting)
            return;
        this._waiting = waiting;
        this._refreshSoon();
    }

    /** Shows a moon before the time while Do Not Disturb is on. */
    set doNotDisturb(on) {
        if (on === this._moon.visible)
            return;
        // Measured before it shows: the clock alone makes room for it (see `preferredWidth`).
        this._moon.visible = on;
        this._fit();
        this._announce();
    }

    /** Shows that isled is not running, on the right before anything else. */
    get serviceDown() {
        return Boolean(this._isServiceDown);
    }

    /** Set by the controller's service watch. */
    set serviceDown(down) {
        if (down === Boolean(this._isServiceDown))
            return;
        this._isServiceDown = down;
        this._refreshSoon();
    }

    /** Shows that the assistant works on a request, on the right, first of all. */
    set assistantBusy(busy) {
        if (busy === Boolean(this._assistantBusy))
            return;
        this._assistantBusy = busy;
        this._refreshSoon();
    }

    /** In a pill (Settings → Shape): its ends round as half its height, and its clock alone narrower. */
    set pill(pill) {
        if (pill === this._pill)
            return;
        this._pill = pill;
        this._applySizes();
        // Measured afresh, not told: the island reads the width as it shapes itself (see `bodyHeight`).
        this._fit();
        this._announced = this.preferredWidth;
    }

    /** Settings → Size on Large: every sign and the type a step larger, the island sized round them by the
     * controller. */
    set large(large) {
        if (large === Boolean(this._large))
            return;
        this._large = large;
        if (large)
            this.add_style_class_name('isle-compact-large');
        else
            this.remove_style_class_name('isle-compact-large');
        this._applySizes();
        this._refresh();
    }

    /** The signs' sizes where the island is: below the bar, or in it as a notch or a pill. */
    get _sizes() {
        return (this._large ? LARGE_SIZES : SIZES)[!this._inBar ? 'hanging' : this._pill ? 'pillInBar' : 'inBar'];
    }

    /** The island's height where the signs sit, in stage pixels, as the controller shapes it: known before it is laid
     * out, so its first frame has the width its next one would (see `vfunc_allocate`, which measures it after). */
    set bodyHeight(height) {
        if (Math.abs(height - this._pillHeight) < 0.5)
            return;
        this._pillHeight = height;
        this._fit();
        this._announced = this.preferredWidth;
    }

    /** Fits the view inside the top bar, like a notch, or below it. */
    set inBar(inBar) {
        if (inBar === this._inBar)
            return;
        this._inBar = inBar;
        // Its height there is known once laid out; till then, the usual one.
        this._pillHeight = 0;
        this._applySizes();
        if (inBar)
            this.add_style_class_name('isle-compact-in-bar');
        else
            this.remove_style_class_name('isle-compact-in-bar');
        this._refresh();
    }

    /** Every sign at the size its place asks for. */
    _applySizes() {
        const size = this._sizes;
        this._sizeSigns();
        this._bars.maxHeight = size.bars;
        this._moon.icon_size = iconSize(size.moon);
        this._phone.icon_size = this._micOff.icon_size = this._secondPhone.icon_size = iconSize(size.call);
        for (const bell of [this._bell, this._secondBell])
            bell.get_first_child().icon_size = iconSize(size.call);
    }

    /** Sizes the signs set in stage pixels (cover, assistant, the timer's ring) for the place and the scale. */
    _sizeSigns() {
        const size = this._sizes;
        this._art.resize(size.art, size.artRadius);
        this._secondArt.resize(size.art, size.artRadius);
        this._assistant.resize(size.art, size.bot);
        this._pet.resize(size.art + PET_OVER);
        this._ring.resize(size.ring);
        this._secondRing.resize(size.ring);
    }

    /** Whether the user is away (no input for a while); the bars rest meanwhile, nobody is watching. */
    get idle() {
        return this._idle;
    }

    /** Starts or rests the bars. */
    set idle(idle) {
        this._idle = idle;
        this._syncBars();
    }

    /** What each side shows, from what goes on: the signs, the pages they open, and what they were picked by. */
    _pick() {
        const {nowPlaying, pomodoro} = this._daemon.state;
        const playing = Playback.isPlaying(nowPlaying);
        // A paused song stays until its player closes, a browser's until it is over; none with the Music page left out.
        const hasTrack = Playback.showsClosed(nowPlaying) && !this._settings.get_strv('hidden-pages').includes('music');
        const timerActive = pomodoro && pomodoro.phase !== 'idle';
        const recording = this._privacy.recording;
        const onCall = this._call.active;

        // The first activity that applies takes the left: recording, a call, the music, the timer. The next, if any,
        // shows its sign on the right; the rest only on the open island.
        const activities = [recording && 'recording', onCall && 'call', hasTrack && 'music', timerActive && 'timer']
            .filter(Boolean);
        const [primary, second] = activities;
        // On a call the green phone already says the microphone is on, unless another app records too.
        const privacy = this._showingPrivacy() ? this._privacy : {};
        const microphone = privacy.microphone && (!onCall || this._call.othersRecording);
        // Sharing with a phone: a dot of its own, whatever Settings says of the others, so it's never forgotten.
        const phone = Boolean(this._daemon.state.share?.active);
        const dots = {camera: privacy.camera, microphone, screenShare: privacy.screenShare, phone};
        const anyDot = Object.values(dots).some(Boolean);
        // Left: the activity's sign, else the notifications' bell.
        let left = {recording: this._recordingDot, call: this._phone, music: this._art, timer: this._ring}[primary] ?? null;
        let leftPage = {call: 'call', music: 'music', timer: 'focus'}[primary] ?? null;
        const bell = this._unseen || this._waiting;
        if (!left && bell) {
            left = this._bell;
            leftPage = 'notifications';
        }
        // The companion on the left when nothing is there.
        const pet = this._settings.get_boolean('companion');
        if (!left && pet)
            left = this._pet;
        // Right, the first that applies: isled down, the assistant at work, a call's muted microphone, the next
        // activity's sign, what goes with the first (the song's bars; the timer's ring says it all on the left).
        let right = second ? {music: this._secondArt, timer: this._secondRing, call: this._secondPhone}[second]
            : primary === 'music' ? this._bars : null;
        let rightPage = right ? {music: 'music', timer: 'focus', call: 'call'}[second ?? primary] ?? null : null;
        // Unread with the left taken: the bell on a free right, or in place of the song's bars (they only go
        // with the cover), never before the timer's time left, another activity's sign or what follows.
        // Read ones waiting take a free right only.
        if (bell && left !== this._bell && (!right || (this._unseen && right === this._bars))) {
            right = this._secondBell;
            rightPage = 'notifications';
        }
        // The bell alone on the left and the right free: the weather there, not after the time (see `_sideWeather`).
        // The bell on the left: the companion across from it, the weather staying after the time. A song
        // playing: it sings where the music bars would be.
        if (pet && !anyDot && !recording && ((left === this._bell && !right) || right === this._bars)) {
            right = this._pet;
            rightPage = left === this._art ? 'music' : null;
        }
        if ((left === this._bell || left === this._pet) && !right && this._weatherOn && !anyDot && !recording) {
            right = this._sideWeather;
            rightPage = this._settings.get_strv('hidden-pages').includes('weather') ? null : 'weather';
        }
        if (onCall && this._call.muted) {
            right = this._micOff;
            rightPage = 'call';
        }
        if (this._assistantBusy) {
            right = this._assistant;
            rightPage = null;
        }
        if (this._isServiceDown) {
            right = this._serviceDown;
            rightPage = null;
        }
        return {left, right, leftPage, rightPage, primary, playing, hasTrack, timerActive, recording, dots, pomodoro,
            nowPlaying};
    }

    /** As `_refresh`, for what goes on changing: a sign that is to leave fades out first, the sides set anew
     * after; what changes meanwhile is shown with it, the island changing shape once. */
    _refreshSoon() {
        if (!this._refreshed || !this.mapped || !St.Settings.get().enable_animations) {
            this._refresh();
            return;
        }
        if (this._timeouts.leave)
            return;
        const {left, right} = this._pick();
        const leaving = [[this._lead, left], [this._right, right]]
            .filter(([side, sign]) => side.visible && side.child && side.child !== sign).map(([side]) => side.child);
        // The day and the weather beside the time go as the signs do: faded out, then the time glides over.
        const beside = this._besideClock(left ?? null, right ?? null);
        for (const [part, stays] of [[this._clockDate, beside.date], [this._clockWeather, beside.weather]]) {
            if (part.visible && part.mapped && !stays && part.opacity > 0) {
                part._leaving = true;
                leaving.push(part);
            }
        }
        if (!leaving.length) {
            this._refresh();
            return;
        }
        for (const sign of leaving) {
            sign.remove_transition('opacity');
            sign.ease({opacity: 0, duration: LEAVE_MS, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        }
        this._later('leave', LEAVE_MS, () => this._refresh());
    }

    /** Picks what each side shows, and emits `width-changed` when the island needs another width. */
    _refresh() {
        this._refreshed = true;
        this._cancel('leave');
        const {left, right, leftPage, rightPage, primary, playing, hasTrack, timerActive, recording, dots, pomodoro,
            nowPlaying} = this._pick();
        /** The page each side opens when the pointer rests on it (see `pageAt`). */
        this._leftPage = leftPage;
        this._rightPage = rightPage;
        const stays = [this._lead, this._right].filter(side => side.child === (side === this._lead ? left : right))
            .map(side => side.child);
        if (this._lead.child !== left)
            this._swap(this._lead, left);
        this._lead.visible = Boolean(left);
        this._pet.singing = playing && primary === 'music';
        this._pet.focusing = Boolean(pomodoro?.running && pomodoro.phase === 'focus');
        this._assistant.alive = right === this._assistant;
        // Both sides taken: the unread bell is a red dot on the left sign.
        this._leadBadge.visible = Boolean(this._unseen && left && left !== this._bell && right !== this._secondBell);
        for (const sign of [this._bell, this._secondBell])
            sign.get_last_child().visible = Boolean(this._unseen);
        this._privacyDots.update(dots);
        if (this._right.child !== right)
            this._swap(this._right, right);
        // Hidden when empty: then nothing on the right is measured (see `_fit`).
        this._right.visible = Boolean(right);
        // Paused: the bars rest, dimmed, and the timer's ring, all of it. Eased only to a change: each refresh ran two
        // 200 ms eases to nothing.
        for (const [actor, on, paused] of [[this._bars, playing, PAUSED_OPACITY], [this._ring, pomodoro?.running, PAUSED_OPACITY],
            [this._secondRing, pomodoro?.running, PAUSED_OPACITY]]) {
            const opacity = on ? 255 : paused;
            if (!restsAt(actor, 'opacity', opacity))
                actor.ease({opacity, duration: 200});
        }
        // One that was leaving and stays after all (see `_refreshSoon`) comes back; not a cover fading for the
        // next song's, which comes back with it (see `_showNextTrack`).
        const dimmed = [this._bars, this._ring, this._secondRing];
        const fading = this._nextTrack !== null || this._songComing ? [this._art, this._secondArt] : [];
        for (const sign of stays) {
            if (sign && !dimmed.includes(sign) && !fading.includes(sign) && !restsAt(sign, 'opacity', 255))
                sign.ease({opacity: 255, duration: 200});
        }
        this._syncBars();

        if (timerActive) {
            this._ring.color = this._secondRing.color = Theme.semantic(timerColor(pomodoro.phase));
            this._refreshRing();
        } else {
            this._cancel('ring');
        }
        const art = primary === 'music' ? this._art : this._secondArt;
        const track = hasTrack ? `${nowPlaying.title}\n${nowPlaying.artist ?? ''}` : '';
        // The title in the clock's place: only while the song plays and leads, so a pause gives the time back.
        this._showsSong = playing && primary === 'music' && !recording && this._settings.get_boolean('compact-song-title');
        // Another song while one shows: the old cover and title fade out first, and what follows waits for that.
        if (track && this._track && track !== this._track && this.mapped && St.Settings.get().enable_animations) {
            if (this._nextTrack === null) {
                for (const actor of [art, this._song])
                    actor.ease({opacity: 0, duration: SONG_OUT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                this._later('song', SONG_OUT_MS, () => this._showNextTrack());
            }
            this._nextTrack = track;
            return;
        }
        if (this._nextTrack !== null) {
            // The song it was making way for is gone again: the cover comes back as it was.
            this._cancel('song');
            this._nextTrack = null;
            art.ease({opacity: 255, duration: SONG_OUT_MS});
        }
        this._track = track;
        if (hasTrack) {
            art.setPath(nowPlaying.art_path);
            const artist = nowPlaying.artist ? `<span weight="400" alpha="70%">  ${GLib.markup_escape_text(`${nowPlaying.artist}`, -1)}</span>` : '';
            const markup = `${GLib.markup_escape_text(`${nowPlaying.title}`, -1)}${artist}`;
            if (this._songMarkup !== markup) {
                this._songMarkup = markup;
                this._song.clutter_text.set_markup(markup);
            }
        }

        // The line sung in place of the clock: the song playing, first of the activities, its lyrics timed.
        const {lyrics} = this._daemon.state;
        const lyricsOn = primary === 'music' && this._settings.get_boolean('closed-lyrics');
        this._lyricSung = lyricsOn && playing && lyrics?.status === 'synced' && lyrics.lines?.length > 0;
        // Nothing sung, the song still there (paused, or the next one's lyrics not read yet): the line keeps its room
        // a moment, the island its width if it is sung again by then.
        const held = this._lyricOn && lyricsOn && !this._lyricSung && !this._lyricHeld && this.mapped &&
            St.Settings.get().enable_animations;
        if (held && !this._timeouts.lyricHold) {
            this._later('lyricHold', LYRIC_HOLD_MS, () => {
                this._lyricHeld = true;
                this._refresh();
            });
        } else if (!held) {
            this._cancel('lyricHold');
            this._lyricOn = this._lyricSung;
            this._lyricHeld = false;
        }
        if (recording) {
            this._crossfade(this._elapsed);
            this._tickRecording();
        } else {
            this._cancel('recording');
            // The line sung before the song's name: it says more, and the cover beside it says whose.
            this._crossfade(this._lyricOn ? this._lyric : this._showsSong ? this._song : this._clock);
        }
        this._tickLyric();

        this._fit();
        this._announce();
    }

    /** The song that waited for the last one to fade out: shown, the island given its width, then faded in. */
    _showNextTrack() {
        this._track = this._nextTrack ?? '';
        this._nextTrack = null;
        this._songComing = true;
        this._refresh();
        this._songComing = false;
        const fade = {opacity: 255, delay: SONG_IN_DELAY_MS, duration: SONG_IN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD};
        for (const actor of [this._art, this._secondArt])
            actor.ease(fade);
        if (this._showsSong)
            this._song.ease(fade);
    }

    /** Puts `sign` in `side`, fading in once on screen: one sign giving way to another reads as a change. */
    _swap(side, sign) {
        // The companion goes from one side to the other (the bell came or went): out of the one first, or the
        // other could not take it and stayed bare.
        const from = sign?.get_parent();
        if (from && from !== side)
            from.child = null;
        side.child = sign;
        if (!sign)
            return;
        // To full: a paused song's bars or timer's ring are dimmed after (see `_refresh`).
        sign.remove_transition('opacity');
        if (!this.mapped || !St.Settings.get().enable_animations) {
            // It may have faded out as it left (see `_refreshSoon`).
            sign.opacity = 255;
            return;
        }
        sign.opacity = 0;
        sign.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    /** Fades `actor` in and the other centre actors out. */
    _crossfade(actor) {
        for (const other of [this._clock, this._elapsed, this._lyric, this._song]) {
            if (other === actor) {
                if (!other.visible) {
                    other.opacity = 0;
                    other.show();
                }
                // The line sung a touch later: the island is widening for it.
                if (!restsAt(other, 'opacity', 255))
                    other.ease({opacity: 255, duration: other === this._lyric ? 260 : 200, delay: other === this._lyric ? 100 : 0});
            } else if (other.visible) {
                other.ease({opacity: 0, duration: 150, onComplete: () => other.hide()});
            }
        }
    }

    /** The timer's ring, redrawn every few seconds while it shows; its words (for a screen reader) the time left. */
    _refreshRing() {
        const {pomodoro} = this._daemon.state;
        // Only while one shows: on the left, or the timer second, on the right.
        const ring = this._lead.child === this._ring ? this._ring : this._right.child === this._secondRing ? this._secondRing : null;
        if (!pomodoro || pomodoro.phase === 'idle' || !this.mapped || !ring) {
            this._cancel('ring');
            return;
        }
        const now = Format.nowMs();
        // Lit with the time gone, from 12 o'clock clockwise (Ring).
        ring.progress = 1 - leftOf(pomodoro, now);
        const remaining = pomodoro.running ? Math.max(0, pomodoro.ends_at_ms - now) : pomodoro.remaining_ms;
        ring.accessible_name = pomodoro.running
            ? _('{phase}, {time} left', {phase: Format.phaseName(pomodoro.phase), time: Format.duration(remaining)})
            : _('{phase}, {time} left, paused', {phase: Format.phaseName(pomodoro.phase), time: Format.duration(remaining)});
        if (pomodoro.running)
            this._later('ring', RING_REFRESH_S * 1000, () => this._refreshRing());
    }

    /** Bars dance only when on screen, the user is here and the song plays. */
    _syncBars() {
        const playing = this.mapped && !this._idle && Playback.isPlaying(this._daemon.state.nowPlaying);
        this._bars.playing = playing;
    }

    /** Shows how long the screen has been recording, once a second while on screen. */
    _tickRecording() {
        if (!this._privacy.recording || !this.mapped) {
            this._cancel('recording');
            return;
        }
        const elapsedMs = (GLib.get_monotonic_time() - this._privacy.recordingSince) / 1000;
        const length = this._elapsed.text.length;
        this._elapsed.text = Format.duration(elapsedMs);
        // Longer (9:59 to 10:00): the centre is measured again.
        if (this._elapsed.text.length !== length)
            this._refit();
        this._later('recording', 1000 - (elapsedMs % 1000) + 10, () => this._tickRecording());
    }

    /** The line sung now in place of the clock, and the next as it comes, while on screen. Between lines (the
     * intro, a break) a note stands for the music. */
    _tickLyric() {
        if (!this._lyricOn || !this.mapped) {
            this._cancel('lyric');
            return;
        }
        const {nowPlaying, lyrics} = this._daemon.state;
        // Its room kept with nothing sung (see `_refresh`): the line it had while its song is paused, a note for
        // another's.
        if (!this._lyricSung) {
            this._cancel('lyric');
            if (lyrics?.status !== 'synced')
                this._lyric.text = '♪';
            return;
        }
        const index = Playback.lineIndexAt(lyrics.lines, Playback.positionMs(nowPlaying));
        const text = lyrics.lines[index]?.text.trim() || '♪';
        if (this._lyric.text !== text) {
            this._lyric.text = text;
            if (St.Settings.get().enable_animations && this._lyric.visible) {
                this._lyric.remove_transition('opacity');
                this._lyric.opacity = 90;
                this._lyric.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
        const wait = Playback.msUntilLine(nowPlaying, lyrics.lines, index);
        if (wait === null)
            this._cancel('lyric');
        else
            this._later('lyric', wait + 10, () => this._tickLyric());
    }

    /** The weather beside the clock, as isled last read it: its icon and the temperature, dimmer once it is old
     * (isled could not read it for an hour); none while its switches are off or nothing is read yet. */
    _syncWeather() {
        const report = this._daemon.state.weather?.report;
        const on = Boolean(report) && this._settings.get_boolean('weather-enabled') && this._settings.get_boolean('weather-closed');
        const text = on ? degrees(report.temp) : '';
        const name = on ? iconName(report.code, report.day) : null;
        const old = on && isStale(report.at_ms, Date.now());
        if (on === this._weatherOn && text === this._weatherTemp.text && name === this._weatherIconName && old === this._weatherOld)
            return;
        this._weatherOn = on;
        this._weatherIconName = name;
        this._weatherOld = old;
        this._weatherTemp.text = this._sideWeatherTemp.text = text;
        if (name)
            this._weatherIcon.gicon = this._sideWeatherIcon.gicon = icon(name);
        // On the parts, not the boxes: a sign put on a side fades in to full (see `_swap`).
        for (const part of [this._weatherIcon, this._weatherTemp, this._sideWeatherIcon, this._sideWeatherTemp])
            part.opacity = old ? 140 : 255;
        // Where it goes is the sides' to say (see `_refresh`); before the first one, only its room.
        if (this._refreshed)
            this._refresh();
        else
            this._refit();
    }

    /** Sets the clock's text; `watchClock` calls it again as the minute changes. */
    _tickClock() {
        const before = `${this._clockTime.text}${this._meridiem.text}`;
        const dateBefore = this._clockDate.text;
        const {time, meridiem} = Format.clockParts();
        this._clockTime.text = time;
        this._meridiem.text = meridiem;
        this._meridiem.visible = Boolean(meridiem);
        this._clockDate.text = this._settings.get_boolean('clock-date') ? Format.shortDate() : '';
        // Longer or shorter (12:59 to 1:00, or the format changed): the centre is measured again; not while being built.
        // A new day is measured as it comes: "Thu 30" and "Fri 31" are as long, not as wide.
        if (`${time}${meridiem}`.length !== before.length || this._clockDate.text !== dateBefore)
            this._refit();
    }

    /** Runs `callback` once after `ms`, replacing any timeout of the same name. */
    _later(name, ms, callback) {
        this._cancel(name);
        this._timeouts[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, Math.round(ms)), () => {
            delete this._timeouts[name];
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Drops the timeout of that name, if any. */
    _cancel(name) {
        if (this._timeouts[name]) {
            GLib.source_remove(this._timeouts[name]);
            delete this._timeouts[name];
        }
    }

    /** The assistant's shape and colours, from Settings (see bot.js). */
    _botLook() {
        const shape = this._settings.get_string('bot-shape');
        return {shape, palette: paletteFor(this._settings.get_string('bot-color'), this._settings.get_string('bot-glow'), shape)};
    }

    /** Stops timers and signals, and destroys the signs not in a slot right now. */
    _onDestroy() {
        this._stopClock();
        for (const name of Object.keys(this._timeouts))
            this._cancel(name);
        this._daemon.disconnect(this._daemonChanged);
        this._settings.disconnect(this._settingsChanged);
        this._settings.disconnect(this._songChanged);
        this._settings.disconnect(this._dateChanged);
        this._weatherChanged.forEach(id => this._settings.disconnect(id));
        this._settings.disconnect(this._lyricsChanged);
        this._settings.disconnect(this._pagesChanged);
        for (const id of this._botLookChanged)
            this._settings.disconnect(id);
        this._privacy.disconnect(this._privacyChanged);
        this._call.disconnect(this._callChanged);
        // Slots may hold actors that are not currently children.
        for (const actor of [this._ring, this._art, this._bell, this._recordingDot, this._bars, this._phone, this._micOff, this._assistant, this._serviceDown,
            this._secondRing, this._secondArt, this._secondPhone, this._secondBell, this._sideWeather, this._pet]) {
            if (!actor.get_parent())
                actor.destroy();
        }
    }
});
