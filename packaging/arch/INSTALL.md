# Installing git-client on Arch Linux

The release page contains a ready-made package for 64-bit Arch Linux. Verify
all downloaded release assets first, then install the exact package filename:

```sh
sha256sum -c SHA256SUMS
sudo pacman -U git-client-<pkgver>-<pkgrel>-x86_64.pkg.tar.zst
```

The package installs the executable as `/usr/bin/git-client`, registers the
`Git Client` desktop entry, and installs the PNG and SVG icons into the
hicolor icon theme. Git and the Linux window/graphics libraries are declared
as runtime dependencies; `kdialog` and `zenity` are optional folder-picker
integrations.

To remove the package later:

```sh
sudo pacman -Rns git-client
```

For a non-Arch Linux installation, use the portable Linux archive and run the
included `git-client` executable directly.
