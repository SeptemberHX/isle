// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

/** GNOME's calendar reminders, whose window Isle's own event alerts stand in for: Evolution's, and since
 * GNOME 51 the shell's calendar server's own, with the same ids. */
const CALENDAR_REMINDERS = ['org.gnome.Evolution-alarm-notify', 'org.gnome.Shell.CalendarServer'];

/** The title of the notification an agent's hook has its Ghostty tab post for Isle (isled's hook.rs
 * `mark_tab`): its body the agent's session, its default action the tab's own `present-surface`. */
const TAB_MARK = 'isle-agent-tab';
/** The agent sessions whose Ghostty tab is known, at most. */
const MAX_TABS = 64;
/** Claude Code's own notifications, as it has Ghostty post them ("Claude is waiting for your input"): its hook
 * tells Isle the same at the same moment, and Isle's alert of it stands in for this one. */
const CLAUDE_TITLE = 'Claude Code';
/** A notification of Claude Code's and its hook's event this close together (ms) are about the same thing. */
const SAME_NOTICE_MS = 2000;
/** How long (ms) after asking Ghostty for a tab its window may ask for attention, and get the focus. */
const PRESENT_WITHIN_MS = 1000;

/** `source`'s app id, without `.desktop`. */
const appOf = source => source.policy?.id ?? source.app?.get_id?.()?.replace(/\.desktop$/, '');
/** What tells an app's notifications from another's: its id; for one GNOME knows no app for (a script's
 * notify-send, all "generic" to it), the name it gives. */
function groupOf(source) {
    const id = appOf(source);
    return id && id !== 'generic' ? id : `generic:${source.title ?? ''}`;
}

/** Whether `notification` is unread: it came or changed since the Notifications page was last opened. GNOME's
 * own `acknowledged` only says its banner was shown; an alert that came and went leaves it unread. Kept on the
 * notification itself, so it lasts while Isle is turned off and on again (each screen lock). */
function isUnread(notification) {
    return Boolean(notification.isleUnreadSince) || !notification.acknowledged;
}

/** Signals: `changed` (the list), `seen-changed` (only what is read), `updated` (one changed in place; with it, when
 * its text changed while unread),
 * `banner` (notification: show it, then acknowledge it) and `dnd-changed`. */
export class NotificationCenter extends Signals.EventEmitter {
    /** `isleSettings` says whether GNOME keeps its own banners (`gnome-banners`). */
    constructor(isleSettings) {
        super();
        this._tray = Main.messageTray;
        this._sources = new Map();
        /** Each agent session's Ghostty tab, as {app, target}: Ghostty's id and `present-surface`'s target (see
         * `_takesTab`). Kept on the tray, so it lasts while Isle is turned off and on again (each screen lock):
         * the hook tells a tab once in a while, not with each event. */
        this._tabs = this._tray.isleAgentTabs ??= new Map();

        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._settingsChanged = this._settings.connect('changed::show-banners', () => this.emit('dnd-changed'));

        this._isleSettings = isleSettings;
        /** Whether Isle's own event alert stands in for the calendar reminder with this id, as (id) => boolean. */
        this.remindsOf = null;
        /** Whether Isle alerts of what Claude Code says in the terminal app `app` (its id) by itself now, as
         * (app) => boolean: then Claude Code's own notification there is taken away (see `_takesNotice`). */
        this.alertsOfAgent = null;
        block.centres++;
        this._bannersChanged = isleSettings.connect('changed::gnome-banners', () => this._syncBanners());
        this._syncBanners();
        // Held for it through the lock screen: the block is this centre's from here.
        block.held = false;
        this._eventAlertsChanged = isleSettings.connect('changed::event-alerts', () => this.dropReminders());

        for (const source of this._tray.getSources())
            this._watch(source);
        this._sourceAdded = this._tray.connect('source-added', (_tray, source) => this._watch(source));
        this._sourceRemoved = this._tray.connect('source-removed', (_tray, source) => this._unwatch(source));
    }

    /** All notifications, newest first. */
    get notifications() {
        const all = [...this._sources.keys()].flatMap(source => source.notifications);
        return all.sort((a, b) => b.datetime.compare(a.datetime));
    }

    /** How many are unread (see `isUnread`). */
    get unseenCount() {
        let count = 0;
        for (const source of this._sources.keys())
            count += source.notifications.filter(isUnread).length;
        return count;
    }

    /** Whether the unread bell shows. */
    get hasUnseen() {
        return [...this._sources.keys()].some(source => source.notifications.some(isUnread));
    }

    /** The notifications in the list, read or not, by the app they are from, the app with the latest first:
     * [{key, title, gicon, count, notifications}], each app's own latest first. Apps are told apart by their id,
     * else their name. */
    byApp() {
        const at = notification => notification.isleUnreadSince || notification.datetime.to_unix() * 1000;
        const groups = new Map();
        for (const source of this._sources.keys()) {
            const listed = [...source.notifications];
            if (!listed.length)
                continue;
            const key = groupOf(source);
            const group = groups.get(key) ?? {key, title: source.title ?? '', gicon: null, notifications: []};
            group.notifications.push(...listed);
            // The app's own icon; one with none (a script's notify-send) shows its notification's.
            group.gicon ??= source.app?.get_icon?.() ?? source.icon ?? listed.find(notification => notification.gicon)?.gicon ?? null;
            groups.set(key, group);
        }
        const list = [...groups.values()];
        for (const group of list) {
            group.notifications.sort((a, b) => at(b) - at(a));
            group.count = group.notifications.length;
        }
        return list.sort((a, b) => at(b.notifications[0]) - at(a.notifications[0]));
    }

    /** The app a notification is from, as `byApp` names it (its `key`). */
    keyOf(notification) {
        const {source} = notification;
        return source ? groupOf(source) : '';
    }

    /** Takes `notifications` off the list, as Clear does all of them; one gone meanwhile is left alone. */
    dismiss(notifications) {
        for (const notification of notifications) {
            if (notification.source?.notifications.includes(notification))
                notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
        }
    }

    /** Goes to the app of `group` (one of `byApp`) as a click on its latest notification does, and takes its
     * notifications off the list: they are looked at there. */
    openApp(group) {
        const [latest, ...rest] = group.notifications;
        this.dismiss(rest);
        latest.activate();
        // One the app keeps after a click (a "resident" one) goes too.
        this.dismiss([latest]);
    }

    /** When the latest unread one came or changed (ms since the epoch), 0 with none. */
    get latestUnreadAt() {
        let latest = 0;
        for (const source of this._sources.keys()) {
            for (const notification of source.notifications.filter(isUnread))
                latest = Math.max(latest, notification.isleUnreadSince || notification.datetime.to_unix() * 1000);
        }
        return latest;
    }

    /** Do Not Disturb: GNOME's "show banners" turned off. */
    get dnd() {
        return !this._settings.get_boolean('show-banners');
    }

    /** Writes GNOME's own setting, so the top bar's switch agrees. */
    set dnd(on) {
        this._settings.set_boolean('show-banners', !on);
    }

    /** Takes away the calendar reminders listed that Isle's event alerts stand in for: event alerts turned on, or
     * Isle's alert on screen now (a reminder that came in the moment before it is its own). */
    dropReminders() {
        for (const source of this._sources.keys())
            this._dropReminders(source);
    }

    /** Marks every notification as read (the Notifications page was opened), clearing the unread bell. */
    acknowledgeAll() {
        const unread = [...this._sources.keys()].flatMap(source => source.notifications).filter(isUnread);
        for (const notification of unread) {
            notification.acknowledged = true;
            delete notification.isleUnreadSince;
        }
        if (unread.length)
            this.emit('seen-changed');
    }

    /** Dismisses every notification, a resident one (an app's "recording saved") too, as GNOME's Clear does. */
    clearAll() {
        for (const notification of this.notifications)
            notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
    }

    /** Whether GNOME shows its own banners (as the user chose); else the island does. */
    get _gnomeBanners() {
        return this._isleSettings.get_boolean('gnome-banners');
    }

    /** Blocks or unblocks GNOME's banners to match the setting. */
    _syncBanners() {
        if (this._gnomeBanners && block.on)
            unblockBanners(this._tray);
        else if (!this._gnomeBanners && !block.on)
            blockBanners(this._tray);
    }

    /** Follows a source's notifications coming, going and asking for banners. */
    _watch(source) {
        if (this._sources.has(source))
            return;
        const ids = [
            source.connect('notification-added', (_source, notification) => {
                if (this._takesTab(source, notification) || this._takesNotice(source, notification) ||
                    this._standsInFor(source, notification)) {
                    // Once GNOME queued its banner, which this takes back too.
                    Promise.resolve().then(() => notification.destroy(MessageTray.NotificationDestroyedReason.EXPIRED));
                    return;
                }
                this._added = notification;
                notification.isleUnreadSince = Date.now();
                this._follow(notification);
                this.emit('changed');
            }),
            source.connect('notification-removed', () => this.emit('changed')),
            source.connect('notification-request-banner', (_source, notification) => {
                if (!this._isTabMark(source, notification) && !notification.isleStoodIn &&
                    !this._standsInFor(source, notification))
                    this._onBannerRequest(notification);
            }),
        ];
        this._sources.set(source, ids);
        source.notifications.forEach(notification => this._follow(notification));
        this._dropReminders(source);
        this.emit('changed');
    }

    /** Whether `notification` is an agent's Ghostty tab saying where it is, for Isle only: by its title, whatever
     * Ghostty's id (a debug or nightly build has its own), so none is ever left for the user to see. */
    _isTabMark(_source, notification) {
        return notification.title === TAB_MARK;
    }

    /** An agent's Ghostty tab saying where it is: kept by its session (the body), and taken away (true). Its
     * target is GNOME's own field: a GNOME without it keeps none, and the alert goes to the window alone. */
    _takesTab(source, notification) {
        if (!this._isTabMark(source, notification))
            return false;
        const session = String(notification.body ?? '');
        const app = appOf(source);
        const target = notification._defaultAction === 'app.present-surface' ? notification._defaultActionTarget : null;
        if (session && app && Gio.Application.id_is_valid(app) && target instanceof GLib.Variant) {
            this._tabs.delete(session);
            this._tabs.set(session, {app, target});
            if (this._tabs.size > MAX_TABS)
                this._tabs.delete(this._tabs.keys().next().value);
        }
        return true;
    }

    /** Claude Code's own notification, posted by the Ghostty tab it runs in: taken away (true) while Isle's
     * alert of the same says it instead, in the user's language and with the way to that tab. Under Do Not
     * Disturb, or with Ghostty in front (Isle then alerts of nothing), it stays as it is. Its target is the
     * tab's: the session whose hook speaks at the same moment is in that tab (see `agentSpoke`). */
    _takesNotice(source, notification) {
        const target = notification._defaultAction === 'app.present-surface' ? notification._defaultActionTarget : null;
        const app = appOf(source);
        if (notification.title !== CLAUDE_TITLE || !(target instanceof GLib.Variant) || !app ||
            !Gio.Application.id_is_valid(app) || this.dnd || !this.alertsOfAgent?.(app))
            return false;
        const now = Date.now();
        if (this._spoke && now - this._spoke.at < SAME_NOTICE_MS)
            this._learnTab(this._spoke.session, {app, target});
        this._noticed = {tab: {app, target}, at: now};
        notification.isleStoodIn = true;
        return true;
    }

    /** Claude Code's hook just spoke for `session`: a notification of its own taken a moment ago, or about to
     * be, tells that session's tab. */
    agentSpoke(session) {
        if (!session)
            return;
        const now = Date.now();
        if (this._noticed && now - this._noticed.at < SAME_NOTICE_MS)
            this._learnTab(session, this._noticed.tab);
        this._spoke = {session, at: now};
    }

    /** Keeps `tab` for `session`, unless its own mark told one already (that one is certain). */
    _learnTab(session, tab) {
        if (this._tabs.has(session))
            return;
        this._tabs.set(session, tab);
        if (this._tabs.size > MAX_TABS)
            this._tabs.delete(this._tabs.keys().next().value);
    }

    /** Whether agent `session`'s Ghostty tab is known. */
    hasTab(session) {
        return Boolean(session) && this._tabs.has(session);
    }

    /** Asks Ghostty to bring agent `session`'s tab to the front, and gives its window the focus Ghostty may not
     * take by itself (GNOME then only marks the window as asking for attention). False when the tab isn't known. */
    presentTab(session) {
        const tab = session ? this._tabs.get(session) : null;
        if (!tab)
            return false;
        // The window Ghostty presents, for a moment after asking: no other of its windows, no other app's.
        const display = global.display;
        const stop = () => {
            if (!this._presenting)
                return;
            display.disconnect(this._presenting.id);
            GLib.source_remove(this._presenting.timeout);
            this._presenting = null;
        };
        stop();
        this._presenting = {
            id: display.connect('window-demands-attention', (_display, window) => {
                if (window.get_gtk_application_id() !== tab.app)
                    return;
                stop();
                Main.activateWindow(window);
            }),
            timeout: GLib.timeout_add(GLib.PRIORITY_DEFAULT, PRESENT_WITHIN_MS, () => {
                // Removed by returning: `stop` only forgets it.
                display.disconnect(this._presenting.id);
                this._presenting = null;
                return GLib.SOURCE_REMOVE;
            }),
        };
        this._stopPresenting = stop;
        Gio.DBus.session.call(tab.app, `/${tab.app.replace(/\./g, '/').replace(/-/g, '_')}`, 'org.gtk.Actions', 'Activate',
            new GLib.Variant('(sava{sv})', ['present-surface', [tab.target], {}]),
            null, Gio.DBusCallFlags.NO_AUTO_START, 1000, null, null);
        return true;
    }

    /** An app replacing a notification still unread changes its text in place, with no banner asked for (GNOME asks
     * only for one that was read): told as `updated` once the change is complete. */
    _follow(notification) {
        const changed = () => {
            if (this._changing?.has(notification))
                return;
            this._changing ??= new Set();
            this._changing.add(notification);
            Promise.resolve().then(() => {
                this._changing?.delete(notification);
                if (!this._listed(notification))
                    return;
                // A chat's next message: as new as one that just came.
                if (notification.isleUnreadSince)
                    notification.isleUnreadSince = Date.now();
                this.emit('updated', notification);
            });
        };
        notification.connectObject('notify::title', changed, 'notify::body', changed, 'notify::urgency', changed, this);
    }

    /** Whether `notification` is a calendar reminder Isle's own event alert stands in for: clicked, they opened a
     * window of their own, and came on top of Isle's, which has the meeting's Join. */
    _standsInFor(source, notification) {
        const app = appOf(source);
        if (!CALENDAR_REMINDERS.includes(app) || !this._isleSettings.get_boolean('event-alerts') || this.dnd)
            return false;
        // Their id: the calendar, the event, its recurrence (if any) and the alarm's time, a line each.
        return Boolean(this.remindsOf?.(String(notification.id ?? '')));
    }

    /** Takes away the calendar reminders already there that Isle's event alerts stand in for. */
    _dropReminders(source) {
        for (const notification of [...source.notifications]) {
            if (this._standsInFor(source, notification))
                notification.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        }
    }

    /** Stops following a source that went away. */
    _unwatch(source) {
        const ids = this._sources.get(source);
        if (!ids)
            return;
        ids.forEach(id => source.disconnect(id));
        source.notifications.forEach(notification => notification.disconnectObject(this));
        this._sources.delete(source);
        this.emit('changed');
    }

    /** A banner asked for one already listed means it was updated in place: `updated` once complete. */
    _onBannerRequest(notification) {
        const updated = notification !== this._added;
        this._added = null;
        // Changed in place (a chat's next message): unread again, as new.
        if (updated)
            notification.isleUnreadSince = Date.now();
        this._onBanner(notification);
        if (updated) {
            Promise.resolve().then(() => {
                if (this._listed(notification))
                    this.emit('updated');
            });
        }
    }

    /** Whether it is still in the list, not dismissed meanwhile. */
    _listed(notification) {
        const source = notification.source;
        return this._sources.has(source) && source.notifications.includes(notification);
    }

    /** The same rules GNOME applies before showing a banner. */
    _onBanner(notification) {
        if (this._gnomeBanners || notification.acknowledged || notification.urgency === MessageTray.Urgency.LOW)
            return;
        const critical = notification.urgency === MessageTray.Urgency.CRITICAL;
        if (!critical && !notification.source.policy.showBanners)
            return;
        // An app updating one sets its text before its buttons: shown once the update is complete.
        Promise.resolve().then(() => {
            if (this._listed(notification) && !notification.acknowledged)
                this.emit('banner', notification);
        });
    }

    /** Marks `notification` seen once it was shown with someone there to see it (see `banner`), as GNOME does.
     * It stays unread (see `isUnread`) until the Notifications page is opened. */
    acknowledge(notification) {
        if (notification.acknowledged)
            return;
        notification.acknowledged = true;
        this.emit('seen-changed');
    }

    /** Disconnects everything and gives GNOME its banners back. */
    destroy() {
        // Tell no one about changes made while tearing down.
        this.disconnectAll();
        this._stopPresenting?.();
        this._tray.disconnect(this._sourceAdded);
        this._tray.disconnect(this._sourceRemoved);
        for (const source of [...this._sources.keys()])
            this._unwatch(source);
        this._settings.disconnect(this._settingsChanged);
        this._isleSettings.disconnect(this._bannersChanged);
        this._isleSettings.disconnect(this._eventAlertsChanged);
        block.centres--;
        if (block.on && !block.held)
            unblockBanners(this._tray);
    }
}

// GNOME's banners are hidden by keeping the tray's `bannerBlocked` set. The calendar and overview set it too, so their
// requests are remembered and applied again when the extension stops.
const block = {on: false, requested: false, held: false, centres: 0};

function blockBanners(tray) {
    block.on = true;
    // The tray only has a setter, so read the field behind it.
    block.requested = tray._bannerBlocked;
    Object.defineProperty(tray, 'bannerBlocked', {
        configurable: true,
        get() {
            return block.requested;
        },
        set(blocked) {
            block.requested = blocked;
        },
    });
    tray._bannerBlocked = true;
    tray._updateState();
}

// Drops the override and hands the tray back the block others asked for.
function unblockBanners(tray) {
    block.on = false;
    delete tray.bannerBlocked;
    tray._bannerBlocked = !block.requested;
    tray.bannerBlocked = block.requested;
}

/** While held (the screen is locked, the island taken down until it unlocks), GNOME's banners stay blocked with no
 * centre there: unlocked, GNOME would else show what waited as its own banners before the island is back (#106). */
export function holdBanners(held, blocking = false) {
    block.held = held;
    if (held && blocking && !block.on)
        blockBanners(Main.messageTray);
    else if (!held && block.on && block.centres === 0)
        unblockBanners(Main.messageTray);
}

/** Plain text of a notification body that may contain Pango markup. */
export function plainBody(notification) {
    const body = notification.body ?? '';
    if (!notification.useBodyMarkup)
        return body;
    // Only <b>, <i> and <u> are tags, as GNOME reads them: "Ann <ann@example.com>" keeps its address.
    return body
        .replace(/<\/?[biu]>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

/** The notification's icon, falling back to its app's. */
export function notificationIcon(notification) {
    return notification.gicon ?? notification.source?.icon ?? null;
}
