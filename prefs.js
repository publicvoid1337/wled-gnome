import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class WledPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        // Keep the settings alive as long as the window.
        window._settings = settings;

        let devices = settings.get_value('devices').deepUnpack();
        let rows = [];
        let saving = false;

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Devices',
            description: 'Name is optional; it defaults to the name set on the device.',
        });
        page.add(group);
        window.add(page);

        const addButton = new Gtk.Button({
            icon_name: 'list-add-symbolic',
            tooltip_text: 'Add device',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        group.set_header_suffix(addButton);

        const save = () => {
            saving = true;
            settings.set_value('devices', new GLib.Variant('a(ss)', devices));
            saving = false;
        };

        const rowTitle = ([name, host]) => name || host || 'New device';

        const rebuild = (expandIndex = -1) => {
            rows.forEach(r => group.remove(r));
            rows = devices.map((device, i) => {
                const row = new Adw.ExpanderRow({
                    title: GLib.markup_escape_text(rowTitle(device), -1),
                    subtitle: device[0] ? GLib.markup_escape_text(device[1], -1) : '',
                    expanded: i === expandIndex,
                });

                const nameRow = new Adw.EntryRow({
                    title: 'Name',
                    text: device[0],
                    show_apply_button: true,
                });
                const hostRow = new Adw.EntryRow({
                    title: 'Host (IP or hostname)',
                    text: device[1],
                    show_apply_button: true,
                });
                // Save on Enter / apply only, so the shell doesn't fire
                // requests at half-typed IP addresses.
                const apply = () => {
                    devices[i] = [nameRow.text.trim(), hostRow.text.trim()];
                    row.title = GLib.markup_escape_text(rowTitle(devices[i]), -1);
                    row.subtitle = devices[i][0] ? GLib.markup_escape_text(devices[i][1], -1) : '';
                    save();
                };
                nameRow.connect('apply', apply);
                hostRow.connect('apply', apply);

                const removeRow = new Adw.ActionRow({
                    title: 'Remove device',
                    activatable: true,
                    css_classes: ['error'],
                });
                removeRow.add_prefix(new Gtk.Image({icon_name: 'user-trash-symbolic'}));
                removeRow.connect('activated', () => {
                    devices.splice(i, 1);
                    save();
                    rebuild();
                });

                row.add_row(nameRow);
                row.add_row(hostRow);
                row.add_row(removeRow);
                group.add(row);
                return row;
            });
        };

        addButton.connect('clicked', () => {
            devices.push(['', '']);
            save();
            rebuild(devices.length - 1);
        });

        settings.connect('changed::devices', () => {
            if (saving)
                return;
            devices = settings.get_value('devices').deepUnpack();
            rebuild();
        });

        rebuild();
    }
}
