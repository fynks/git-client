# Installing on EndeavourOS (and other Arch systems)

The executable is self-contained: no Node.js, no Bun, no Electron, no libraries
beyond glibc. One file, about 4 MB.

Target machine it was written for: Intel i7-7500U, 8 GB RAM, a spinning disk,
EndeavourOS with KDE Plasma 6 on Wayland, x86-64.

## What you need

```sh
sudo pacman -S --needed git                   # the only requirement to run
sudo pacman -S --needed kdialog               # optional: the native folder dialog
```

- glibc 2.29 or newer (EndeavourOS has 2.4x — fine)
- Git 2.30 or newer
- a browser (Firefox or Chromium; both are tested with the UI)
- `kdialog` or `zenity` is used by the "Browse…" button inside the app. Without
  either, the built-in folder browser in the web UI still works.

## Install

Unpack the release tarball and copy one file:

```sh
tar -xzf git-client-0.1.0-linux-x64.tar.gz
cd git-client-0.1.0-linux-x64

# Optional but recommended: check the download
sha256sum -c ../SHA256SUMS --ignore-missing

install -Dm755 git-client-server ~/.local/bin/git-client-server
```

Put `~/.local/bin` on your `PATH` if it is not already (it is on EndeavourOS
with KDE by default). Then:

```sh
git-client-server            # starts, prints a URL with a one-time token, opens the browser
```

`--no-open` starts it without the browser; `--version` prints the version;
`--healthcheck` checks that the program can start, then exits — useful after
copying it to a new machine.

To remove it: delete the file. It writes nothing outside your home directory
except a lock file in `~/.cache/git-client/`, which it removes when it exits.

## Desktop entry (KDE menu, task bar)

```sh
install -Dm644 git-client.desktop ~/.local/share/applications/git-client.desktop
kbuildsycoca6      # refresh the menu; or log out and back in
```

The entry launches `git-client-server`; a second launch while it is already
running just opens a new tab on the running instance.

## Start it with your session (optional)

```sh
install -Dm644 git-client.service ~/.config/systemd/user/git-client.service
systemctl --user daemon-reload
systemctl --user enable --now git-client.service
```

With the exit protocol the server ends itself when its last tab closes, so a
session-wide service is only useful if you want it to start with Plasma. Check
it with `systemctl --user status git-client.service`; the URL with the token is
in `journalctl --user -u git-client.service`.

## What to expect on this machine

Measured on the reference machine and in the comparison (see
[`comparison/detailed-report.md`](../comparison/detailed-report.md)):

- about 5.7 MiB resident while idle, versus 24.8 MiB for the Bun build it replaced
- no CPU use while idle: the UI does not poll, and no request is in flight
- the first page arrives in about 4 ms, and the executable starts in about 3 ms
- Git does the work. On a 7200 rpm disk a `git status` of a 500-file repository
  is dominated by the disk, not by this program.

Because the disk is the bottleneck, two habits help more than any flag:

```sh
git config core.untrackedCache true    # per repository; run it yourself
git config feature.manyFiles true      # per repository, Git 2.37+
```

The program never changes your Git configuration, global or per repository.

## Avoiding the cold-start cost

The executable is read from disk once per launch. On a slow disk you can ask the
kernel to keep it in memory between sessions:

```sh
# optional: read it into the page cache at login
cat ~/.local/bin/git-client-server > /dev/null
```

Put that in `~/.profile`, or accept the first launch taking a moment longer.

## Troubleshooting

| Symptom                                     | What to do                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| "Git is not installed."                     | `sudo pacman -S git`; the program looks for `git` on `PATH`                                      |
| The browser opens but the page is blank     | Reload once. The token in the URL is valid for one exchange; the cookie then carries the session |
| "Address already in use"                    | Set `GIT_CLIENT_PORT` to another port, or stop the other instance                                |
| The window opens on the wrong port          | A running instance holds the port; the new launch opens a tab on it                              |
| The folder dialog does not appear           | Install `kdialog` or `zenity`, or use the folder browser in the page                             |
| It refuses to start: "another user owns it" | The folder belongs to another user; the program will not touch it                                |

For anything else, start it with `--no-open` and read what it prints: it says
why it could not open a folder, and every failure of Git is reported in the UI
with Git's own message.
