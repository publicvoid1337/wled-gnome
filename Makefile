UUID := wled@publicvoid1337
DEST := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: schemas install uninstall pack

schemas:
	glib-compile-schemas schemas/

# Symlinks the repo into the extensions dir, so edits apply after a shell reload.
install: schemas
	mkdir -p $(dir $(DEST))
	ln -sfn $(CURDIR) $(DEST)

uninstall:
	rm -f $(DEST)

pack:
	gnome-extensions pack --force .
