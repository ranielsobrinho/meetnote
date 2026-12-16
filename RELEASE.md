# Meetnote QA and release guide

## Current verification status

Already tested by the maintainer:

- UI use
- Microphone and system audio capture
- Transcription
- Markdown and HTML exports

The remaining checks below should use a disposable meeting and test data. Do not
use an important recording for deletion, recovery, or retention tests.

## Automated checks

GitHub Actions runs these checks on pushes and pull requests:

```bash
npm ci
npm run format:check
npm run typecheck
npm test
npm run build
```

The real Whisper/Ollama tests are opt-in and do not run in CI. On the Omarchy
machine with the model installed and Ollama running, run:

```bash
MEETNOTE_E2E=1 npm test
```

## Manual QA checklist

### CLI and daemon

With the user service running, check health and basic controls:

```bash
meetnote doctor
systemctl --user status meetnote
meetnote status --json
meetnote start --title "Meetnote QA"
meetnote status
meetnote stop
meetnote list
```

Copy the disposable meeting ID from `meetnote list`, then exercise its stored
transcript and summary:

```bash
meetnote show <ID>
meetnote summarize <ID>
meetnote export <ID> --format md --out /tmp/meetnote-qa.md
meetnote export <ID> --format html --out /tmp/meetnote-qa.html
```

Also check `meetnote toggle` once to verify its start/stop behavior. `meetnote
retranscribe <ID>` is intended for interrupted meetings with saved WAV files;
use the recovery scenario below to test it.

### UI, search, and deletion

- Search for a distinctive phrase from the disposable transcript.
- Open its detail view and regenerate a summary.
- Cancel a Delete confirmation and verify the meeting remains.
- Confirm deletion and verify the row, transcript search result, summaries, and
  meeting audio directory are gone.
- Attempt deletion while a meeting is recording; the server should reject it.

### Desktop integration and operations

- Press SUPER+M and confirm recording starts and stops.
- Confirm Waybar shows the recording state and its click action toggles capture.
- Confirm start, stop, and summary notifications appear.
- Restart the user service and inspect logs with
  `journalctl --user -u meetnote`.
- During a disposable recording, kill the daemon, restart the service, confirm
  the meeting is marked interrupted, and run `meetnote retranscribe <ID>`.
- Change the default audio device during a disposable recording and confirm
  capture resumes.
- Test audio retention only with disposable data; confirm WAVs are removed while
  transcript and summary records remain.

## Build and validate the Arch package

After creating the `v0.1.0` GitHub tag, replace the `SKIP` checksum in
`packaging/PKGBUILD` with the archive checksum. On Arch, install packaging tools
and validate the source and package:

```bash
sudo pacman -S --needed base-devel devtools namcap pacman-contrib
cd packaging
updpkgsums
makepkg --verifysource
makepkg -s
namcap PKGBUILD ./*.pkg.tar.zst
```

For a clean-chroot build, run `extra-x86_64-build` from the directory containing
the PKGBUILD. Test-install the package on a clean Arch/Omarchy machine and check
`meetnote doctor`, the user service, and the UI. Arch documents clean-chroot
package builds in its [developer guide](https://wiki.archlinux.org/title/DeveloperWiki:Building_in_a_clean_chroot).

## GitHub release and AUR submission

After CI, manual QA, and package validation pass, create and push the release
tag from the merged `main` branch:

```bash
git checkout main
git pull --ff-only
git status --short
git tag -a v0.1.0 -m "Meetnote v0.1.0"
git push origin v0.1.0
gh release create v0.1.0 --generate-notes
```

Update `packaging/PKGBUILD` with the real checksum, rebuild and revalidate it,
then commit the updated PKGBUILD. Create an AUR account, add your SSH public key,
and submit the package using the [AUR submission guide](https://wiki.archlinux.org/title/AUR_submission_guidelines).
Generate `.SRCINFO` from the final PKGBUILD and include both files in the initial
submission and every future AUR update:

```bash
cd packaging
makepkg --printsrcinfo > .SRCINFO
```

The package is not installable with `yay -S meetnote` until the AUR submission
has been accepted and indexed. Update the README’s AUR section only after
confirming the package page exists.
