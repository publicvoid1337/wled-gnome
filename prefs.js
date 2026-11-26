import Adw from 'gi://Adw';
import Gio from 'gi://Gio';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class WledPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'WLED Device',
            description: 'IP or hostname, e.g. 192.168.1.50 or wled.local',
        });

        const hostRow = new Adw.EntryRow({title: 'Host'});
        settings.bind('host', hostRow, 'text', Gio.SettingsBindFlags.DEFAULT);

        group.add(hostRow);
        page.add(group);
        window.add(page);
    }
}
