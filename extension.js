import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import St from 'gi://St';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const ICON_NAME = 'display-brightness-symbolic';

/** One WLED controller. Plain JS; notifies `onChange` after every request. */
class WledDevice {
    constructor(session, name, host, onChange) {
        this._session = session;
        this._name = name;
        this._deviceName = null;
        this._onChange = onChange;
        this._cancellable = null;

        host = host.trim().replace(/\/+$/, '');
        this.host = host;
        this._base = /^https?:\/\//.test(host) ? host : `http://${host}`;

        this.on = false;
        this.bri = null; // 1..255, null = unknown
        this.reachable = null; // null = not contacted yet
        this._pendingBri = null;
        this._briBusy = false;
    }

    /** True while brightness changes are still being sent. */
    get adjusting() {
        return this._briBusy;
    }

    get label() {
        return this._name || this._deviceName || this.host;
    }

    /** GET /json: state plus info (for the device's own name). */
    refresh() {
        return this._request('GET', '/json', null);
    }

    /** POST the desired state; `v: true` makes WLED reply with the new state. */
    setOn(on) {
        return this._request('POST', '/json/state', {on, v: true});
    }

    /**
     * Set brightness (1..255) and switch on. Calls are coalesced: while a
     * request is in flight only the newest value is kept and sent next, so
     * dragging a slider can't flood the controller.
     */
    async setBrightness(bri) {
        this._pendingBri = Math.round(Math.min(255, Math.max(1, bri)));
        if (this._briBusy)
            return;
        this._briBusy = true;
        try {
            while (this._pendingBri !== null) {
                const value = this._pendingBri;
                this._pendingBri = null;
                // eslint-disable-next-line no-await-in-loop
                await this._request('POST', '/json/state', {on: true, bri: value, v: true});
            }
        } finally {
            this._briBusy = false;
        }
        this._onChange(this);
    }

    async _request(method, path, body) {
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();

        try {
            const message = Soup.Message.new(method, `${this._base}${path}`);
            if (!message)
                throw new Error('invalid host');
            if (body) {
                message.set_request_body_from_bytes('application/json',
                    new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
            }

            const bytes = await this._session.send_and_read_async(
                message, GLib.PRIORITY_DEFAULT, cancellable);
            if (message.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${message.get_status()}`);

            const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            const state = json.state ?? json;
            if (json.info?.name)
                this._deviceName = json.info.name;
            this.on = !!state.on;
            if (typeof state.bri === 'number')
                this.bri = state.bri;
            this.reachable = true;
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            console.warn(`[wled] request to ${this._base}${path} failed: ${e.message}`);
            this.reachable = false;
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
        this._onChange(this);
    }

    destroy() {
        this._cancellable?.cancel();
        this._onChange = () => {};
    }
}

const WledToggle = GObject.registerClass(
class WledToggle extends QuickMenuToggle {
    constructor(extension) {
        super({
            title: 'WLED',
            iconName: ICON_NAME,
            // `checked` is derived from the devices' real state, never flipped locally.
            toggleMode: false,
        });

        this._extension = extension;
        this._settings = extension.getSettings();
        this._session = new Soup.Session({timeout: 5});
        this._devices = [];
        this._items = new Map();

        this.menu.setHeader(ICON_NAME, 'WLED');
        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('WLED Settings', () => this._extension.openPreferences());

        this.connect('clicked', () => this._toggleAll());
        this._settings.connectObject('changed::devices', () => this._loadDevices(), this);

        this._loadDevices();
    }

    _loadDevices() {
        this._devices.forEach(d => d.destroy());
        this._section.removeAll();
        this._items.clear();

        this._devices = this._settings.get_value('devices').deepUnpack()
            .filter(([, host]) => host.trim())
            .map(([name, host]) => new WledDevice(
                this._session, name, host, d => this._onDeviceChanged(d)));

        for (const device of this._devices) {
            const toggle = new PopupMenu.PopupSwitchMenuItem(device.label, false);
            toggle.connect('toggled', (_item, state) => {
                if (!this._syncing)
                    device.setOn(state);
            });

            const sliderItem = new PopupMenu.PopupBaseMenuItem({activate: false});
            sliderItem.add_child(new St.Icon({
                icon_name: ICON_NAME,
                style_class: 'popup-menu-icon',
            }));
            const slider = new Slider(0);
            slider.x_expand = true;
            slider.accessible_name = `${device.label} brightness`;
            slider.connect('notify::value', () => {
                if (!this._syncing)
                    device.setBrightness(slider.value * 255);
            });
            sliderItem.add_child(slider);
            sliderItem.visible = false; // until the brightness is known

            const item = {toggle, sliderItem, slider, dragging: false};
            slider.connect('drag-begin', () => (item.dragging = true));
            slider.connect('drag-end', () => {
                item.dragging = false;
                this._onDeviceChanged(device);
            });

            this._section.addMenuItem(toggle);
            this._section.addMenuItem(sliderItem);
            this._items.set(device, item);
        }

        // The menu holds the brightness sliders, so it's always useful.
        this.menuEnabled = this._devices.length > 0;
        this._sync();
        this.refresh();
    }

    refresh() {
        this._devices.forEach(d => d.refresh());
    }

    _toggleAll() {
        if (this._devices.length === 0) {
            this._extension.openPreferences();
            return;
        }
        // Like other grouped toggles: anything on -> all off, else all on.
        const target = !this._devices.some(d => d.on);
        this._devices.forEach(d => d.setOn(target));
    }

    _onDeviceChanged(device) {
        const item = this._items.get(device);
        if (item) {
            const {toggle, sliderItem, slider} = item;
            this._syncing = true;
            toggle.label.text = device.label;
            toggle.setToggleState(device.on);
            toggle.setStatus(device.reachable === false ? 'Unreachable' : null);
            sliderItem.visible = device.reachable !== false && device.bri !== null;
            // Don't yank the handle away while the user is still moving it.
            if (device.bri !== null && !item.dragging && !device.adjusting)
                slider.value = device.bri / 255;
            this._syncing = false;
        }
        this._sync();
    }

    _sync() {
        const devices = this._devices;
        const on = devices.filter(d => d.on);
        this.checked = on.length > 0;

        if (devices.length === 0)
            this.subtitle = 'Set up in settings';
        else if (devices.every(d => d.reachable === false))
            this.subtitle = 'Unreachable';
        else if (devices.length === 1 || on.length === 0)
            this.subtitle = null;
        else if (on.length === devices.length)
            this.subtitle = 'All on';
        else if (on.length === 1)
            this.subtitle = on[0].label;
        else
            this.subtitle = `${on.length} of ${devices.length} on`;
    }

    destroy() {
        this._devices.forEach(d => d.destroy());
        this._settings.disconnectObject(this);
        this._session.abort();
        super.destroy();
    }
});

const WledIndicator = GObject.registerClass(
class WledIndicator extends SystemIndicator {
    constructor(extension) {
        super();
        this.toggle = new WledToggle(extension);
        this.quickSettingsItems.push(this.toggle);
    }
});

export default class WledExtension extends Extension {
    enable() {
        this._migrateSettings();

        this._indicator = new WledIndicator(this);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        // Re-sync whenever the quick settings menu opens, in case the lights
        // were switched from somewhere else (app, button, automation...).
        Main.panel.statusArea.quickSettings.menu.connectObject(
            'open-state-changed', (_menu, isOpen) => {
                if (isOpen)
                    this._indicator.toggle.refresh();
            }, this);
    }

    /** Move the old single `host` setting into the `devices` list. */
    _migrateSettings() {
        const settings = this.getSettings();
        const host = settings.get_string('host').trim();
        if (!host)
            return;
        const devices = settings.get_value('devices').deepUnpack();
        if (devices.length === 0)
            settings.set_value('devices', new GLib.Variant('a(ss)', [['', host]]));
        settings.reset('host');
    }

    disable() {
        Main.panel.statusArea.quickSettings.menu.disconnectObject(this);
        this._indicator.quickSettingsItems.forEach(item => item.destroy());
        this._indicator.destroy();
        this._indicator = null;
    }
}
