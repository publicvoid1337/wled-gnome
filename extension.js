import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const ICON_NAME = 'display-brightness-symbolic';

const WledToggle = GObject.registerClass(
class WledToggle extends QuickToggle {
    constructor(settings) {
        super({
            title: 'WLED',
            iconName: ICON_NAME,
            // We set `checked` ourselves from WLED's response instead of
            // letting the button flip it, so the UI always shows real state.
            toggleMode: false,
        });

        this._settings = settings;
        this._session = new Soup.Session({timeout: 5});
        this._cancellable = null;

        this.connect('clicked', () => this._request({on: 't'}));
        this._settings.connectObject('changed::host', () => this.refresh(), this);

        this.refresh();
    }

    _baseUrl() {
        let host = this._settings.get_string('host').trim().replace(/\/+$/, '');
        if (!host)
            return null;
        if (!/^https?:\/\//.test(host))
            host = `http://${host}`;
        return host;
    }

    /** Fetch current state without changing anything. */
    refresh() {
        this._request(null);
    }

    /**
     * GET /json/state when `body` is null, otherwise POST `body` to it.
     * With `v: true` WLED answers a POST with the full new state, so a
     * toggle is exactly one request.
     */
    async _request(body) {
        const base = this._baseUrl();
        if (!base) {
            this.subtitle = 'Set host in settings';
            this.checked = false;
            return;
        }

        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();

        try {
            const message = Soup.Message.new(body ? 'POST' : 'GET', `${base}/json/state`);
            if (!message)
                throw new Error('invalid host');
            if (body) {
                const json = JSON.stringify({...body, v: true});
                message.set_request_body_from_bytes('application/json',
                    new GLib.Bytes(new TextEncoder().encode(json)));
            }

            const bytes = await this._session.send_and_read_async(
                message, GLib.PRIORITY_DEFAULT, cancellable);
            if (message.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${message.get_status()}`);

            const state = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            this.checked = !!state.on;
            this.subtitle = null;
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            console.warn(`[wled] request to ${base} failed: ${e.message}`);
            this.subtitle = 'Unreachable';
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
    }

    destroy() {
        this._cancellable?.cancel();
        this._settings.disconnectObject(this);
        this._session.abort();
        super.destroy();
    }
});

const WledIndicator = GObject.registerClass(
class WledIndicator extends SystemIndicator {
    constructor(settings) {
        super();
        this._toggle = new WledToggle(settings);
        this.quickSettingsItems.push(this._toggle);
    }
});

export default class WledExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._indicator = new WledIndicator(this._settings);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        // Re-sync whenever the quick settings menu opens, in case the lights
        // were switched from somewhere else (app, button, automation...).
        Main.panel.statusArea.quickSettings.menu.connectObject(
            'open-state-changed', (_menu, isOpen) => {
                if (isOpen)
                    this._indicator._toggle.refresh();
            }, this);
    }

    disable() {
        Main.panel.statusArea.quickSettings.menu.disconnectObject(this);
        this._indicator.quickSettingsItems.forEach(item => item.destroy());
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
