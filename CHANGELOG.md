# Changelog

Notable changes to guitar-toolbox. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.5.3] - 2027-01-02

### Fixed

- Retrying a `settings.json` load when the file has an invalid format no longer repeats the "Could not load settings.json:" prefix in the error message or banner.

## [0.5.2] - 2027-01-01

### Changed

- Practice activity names now use the same "Song — Section" and "Song — Removed section" wording across History, the save panel, and the conflict banner (with the "Exercise: " prefix kept in History only).

## [0.5.1] - 2026-12-31

### Fixed

- Error messages across song editing, archiving, deleting, settings recovery, custom tunings, and practice history now strip internal IPC prefixes and error class names and use plain-language explanations for filesystem errors.
- Failed practice retries now report their reason in the pending-practice banner, failed recovery or pending-practice loads show in the dismissible error banner, and a failed recovery save warns once until a save succeeds instead of failing silently.
- If the app can't read its own settings at startup, the message now names `config.json`.
- A damaged practice recovery file is now reported once and kept as a `.corrupt-…` backup.
- Archiving a song while Save to song is still running no longer loses the saved key, tuning, or capo, and a custom tuning can no longer be deleted while it is being saved to a song.
- Changing the PDF view right after opening a song is no longer undone when the song's remembered view loads.

## [0.5.0] - 2026-12-31

### Added

- **±5 BPM buttons:** the bottom bar now stacks `−1`/`−5` and `+1`/`+5` tempo buttons around the BPM box without adding width at 1024×680.
- **App version in the gear menu:** the bottom-left menu now shows the running version (e.g. `v0.5.0` in releases or `v0.5.0-dev (<commit>)` in local builds), even before a library is opened.

### Changed

- **Metronome subdivisions:** subdivision clicks now play at the same pitch as the beat (staying quieter) using pre-rendered sample buffers for consistent click playback across tempos.

### Fixed

- Changing tempo while the metronome is playing now always takes effect on the next beat (keeping the next beat's timing unchanged), and stopping cancels all queued clicks and fades out over 5 ms so no trailing clicks play.
- Rapid tempo button clicks and keyboard steps now update a single metronome state store so no steps are lost and the bottom bar, engine, and practice timer always agree.
- Rapid metronome setup changes now write `config.json` once after changes settle (and flush immediately on close) so the last tempo is never lost.
- The BPM box, speed trainer, and muted bars numeric fields now accept digits only, ignore invalid pastes/drops, save only when edited, and support `↑`/`↓` (and `Shift+↑`/`↓`) inside the BPM box.

## [0.4.2] - 2026-12-31

### Fixed

- Dropdowns (except saved presets) and the volume slider inside the metronome settings panel now respond to the arrow keys instead of changing the tempo or turning PDF pages.
- Scrolling back to the top in Scroll view now shows page 1 even when the first page is shorter than the window's reading line.
- Custom tuning **Written shift** now accepts a leading `+` (such as `+2`) and shows a validation error instead of silently saving `0` or clamping out-of-range values when you click **Save Tuning**.

## [0.4.1] - 2026-12-31

### Fixed

- Stopping the metronome mid-bar now applies pending tempo, time signature, and beat-accent changes instead of discarding them.
- Holding `↑` or `↓` while the metronome is playing no longer loses tempo steps to earlier scheduled beats, and the practice timer records the right tempo.
- Holding `Space`, `T`, `L`, or `F` now toggles once instead of repeating rapidly, while holding `↑` or `↓` still steps tempo continuously.
- Importing restricted PDFs that open without a password now counts pages using `pdf.js` instead of failing, while password-protected PDFs are still rejected with a clear message.
- **Save to song** on the fretboard now writes only the fields you changed (leaving unset keys and tunings unset unless you explicitly choose them, including saving E natural minor to a song without a key).
- Negative values such as `-2` can now be typed into a custom tuning's Written shift field, and clearing the song editor's page or capo fields no longer leaves a leading zero.

## [0.4.0] - 2026-12-30

### Added

- **Load preset:** a preset's `⋯` menu can load its saved settings again after you've changed the tempo or other settings.
- **Remembered preferences:** the selected song (per library), library sort order, fretboard display options (fret count, pitch view, labels and fret window), and last metronome setup are now saved locally across restarts. On restart, the song's tempo and time signature take precedence when set, and the saved metronome setup fills in the rest.
- **Update metronome presets:** the selected preset is remembered while the app is open, and its `⋯` menu now includes **Update with current settings** (with a confirmation naming the preset, disabled when read-only).

### Changed

- **Tempo Over Time chart:** sessions are now spaced to scale by date and time instead of evenly, the chart defaults to **Whole song** with a picker for each section (including removed sections), and unrated sessions with metronome tempos are drawn as a **Metronome** line with a legend entry.
- **Removed sections:** removing a section that has practice history now warns first, and its practice time and best tempos appear under a **Removed sections** row in Song Progress so row totals always add up to the song total.

### Fixed

- One invalid value or bad saved song view in `config.json` no longer resets all local settings or creates a new device ID; only damaged JSON resets the file (leaving a `.corrupt-*` backup), and read errors are no longer treated as corruption.
- Changing a practice record's date in History now moves its timestamp to that local date (keeping the local time of day) so History order, "Last Practised", starting tempo, and the chart all reflect the new date.
- Returning to an earlier tempo during a practice session now records it as the most recent tempo so the song reopens at the tempo you finished on.
- Loading a speed-trainer preset while the metronome is playing now begins from the trainer's start tempo and resets the bar counter instead of skipping the ramp.

## [0.3.4] - 2026-12-30

### Changed

- **More room for the PDF:** the reader toolbar, Song Info bar and fretboard controls are now compact so the sheet music keeps plenty of height even with both panels open at 1024×680. Secondary details (PDF file range, section jump buttons and full notes in Song Info; fret count, fret window and custom tunings on the fretboard) live in `More` popovers, and Archive/Delete stay in each song's `⋯` menu.
- **Clearer view and zoom controls:** the continuous scrolling view is now called **Scroll** (previously "Fit Width"), and **Fit Page** / **Fit Width** zoom options live in a zoom menu on the toolbar.
- **Bottom bar & gear menu:** **History** moved from the gear menu to an icon button with the record count beside the timer, **Fretboard** uses a compact icon button so the right side stays on one row at 1024px, and **Auto** moved into the gear menu as **Start timer with metronome**.

### Fixed

- Opening a song in Scroll view, switching to it from another view, zooming, resizing the sidebar, or retrying after a PDF read error now keeps your current page instead of jumping to page 1.
- Scrolling through tall pages or down to a short last page in Scroll view now keeps the page number in sync so arrow keys turn from the right page.
- Zooming past the window width in Scroll view no longer cuts off the left side of the page, and Fit Width no longer adds a horizontal scrollbar.
- Zooming in or out in Scroll view now steps from the page's actual scale instead of the previous view's scale.

## [0.3.3] - 2026-12-30

### Changed

- **Unsaved edits:** closing or quitting the app now asks before discarding changes in the song editor or History. Reload and its shortcuts are gone from the menu.
- **Importing:** the app shows when a PDF is being imported, and runs one import at a time.

### Fixed

- Reopening the library during a practice session offered to recover that same session, and saving the copy lost the rest of it.
- Practice waiting to be saved, and unsaved sessions, were left behind if the library folder moved or its drive letter changed. They now follow the library.
- Folders that couldn't be read made the library look empty. The app now says which folder it couldn't read, and won't delete a song unless all practice history can be read.
- A finished import replaced the song you were editing, and saving then created a second song.
- After adding a song with the timer running, practice still counted towards the previous song. With Save & Add Another, the timer moves to the last song once you close the editor.
- If practice waiting to be saved clashed with a different version already in History, the app reported it as saved and dropped it. It now shows the unsaved details, so you can enter them in History or discard them.
- Reopening the library gave no message when it failed.
- In History, editing another record or adding a manual entry discarded a changed form without asking.
- Clicking a song while the timer was paused saved a 0-second record for it.

## [0.3.2] - 2026-12-24

### Changed

- **Consistent controls:** view mode, fretboard pitch/label toggles, History tabs and metronome subdivisions now share the same sliding segmented control. Toggle buttons such as Song Info and Fretboard share one active style, reserving solid blue for primary actions.
- **Readable History:** History now opens wider (up to 960px) to give tables and charts more room. Dates show "Today", "Yesterday" or "24 Dec" (with the year for older dates), durations show `h m s` (omitting leading zero units), and "This Week (Mon)" is now "This week".
- **Typography, spacing & contrast:** unified text sizes, corner radii and spacing tokens across the interface, and improved colour contrast for buttons, badges and the running timer in both light and dark themes.

## [0.3.1] - 2026-12-24

### Changed

- **Keyboard shortcuts:** `Space`, the arrow keys, `L`, `F` and `T` now work wherever you last clicked, except in text fields, dialogs and open menus. To press a focused button in the main window, use `Enter`. `Space` always starts or stops the metronome.
- **Dialogs:** `Esc` now closes dialogs, except when saving or recovering a practice session, where you choose to save or discard.
- **Custom tunings:** a tuning can't be deleted while songs use it, including archived songs. The app lists the songs to change first.
- **Deleting:** unused tunings and metronome presets now ask for confirmation. "Del Tuning" is now "Delete tuning".

### Fixed

- Pressing `↑` or `↓` after choosing a section changed the section instead of the tempo. With the timer running, this could add a practice record for the wrong section.
- Closing the song editor or History lost unsaved changes without warning. The app now asks first.
- `Tab` could move to controls behind an open dialog, and closing a dialog lost your place. Focus now stays in the dialog, then returns to where you were.
- Songs whose custom tuning had been deleted showed an internal ID. They now show "Missing tuning", and you can choose another in the song editor.

## [0.3.0] - 2026-12-24

> **Before you update:** if you share a library between computers, update all of them before saving a song or metronome preset with more than 16 beats. Versions 0.2.0 and earlier show those songs as damaged. A preset above 16 beats also makes all presets and custom tunings unavailable there until you update.

### Added

- **Up to 24 beats per bar:** for the metronome, presets and songs. The limit was 16.
- **Clickable beat circles:** click a circle in the bottom bar to switch that beat between accent, off and normal.
- **Practice mode tags:** when Muted bars or Speed trainer is on, a tag such as `Mute 2:1` or `88 → 120` appears beside the play button.

### Changed

- **Bottom bar:** the metronome is now in the centre, with a larger tempo, a play button and a stacked time signature. The controls stay in place as the number of beats changes.
- **Gear menu:** History, Switch Library and the theme setting are now in a menu at the bottom left.
- **Metronome settings:** open in a small panel above the bottom bar instead of a full-width drawer. Click outside it or press `Esc` to close it.
- **Subdivisions:** shown in one row with dot patterns. Swing is now called Shuffle.
- **Presets:** save, rename and delete them from the top of the metronome settings.
- **Speed trainer:** turning it on sets Start to the current tempo and counts bars from the beginning.
- **Section picker:** moved from the bottom bar to the reader's toolbar.
- **Practice timer:** the Stop button is now called Finish.

## [0.2.0] - 2026-12-24

### Added

- **Song menu:** edit, archive or delete a song from the library without opening it. Use the ⋯ button or right-click the song.
- **Resizable library:** drag the edge of the library to change its width, or double-click it to reset. Each computer remembers its own width.
- **Automated checks:** every pull request and push to `main` is tested on Windows and Mac, and dependencies are audited weekly.
- **Automated releases:** pushing a version tag tests and builds the app, then creates a draft release. Downloads built this way come with an attestation, so you can verify they came from this repo.
- **Dependency updates:** Dependabot proposes npm and GitHub Actions updates monthly.

### Changed

- **Adding songs:** one + button replaces Import PDF and + Song in the library.
- **Hiding the library:** the button is now an icon at the top left. `L` still works.
- **Selected song:** shown with a darker tint instead of an outline.
- The reader's toolbar buttons wrap onto another line when space is tight.

### Fixed

- Deleting a song during practice could leave a practice record for "Unknown song". You now need to stop the timer and save or discard the session first.
- Active toggle buttons and tabs (fretboard view/label toggles, History/Progress tabs, and bottom bar Fretboard, Timer and metronome settings buttons) now visibly highlight when selected in both themes, with `aria-pressed` set on toggle buttons.
- Scrollbars and native form controls now match the active theme instead of rendering in light colours in dark mode.

## [0.1.0] - 2026-12-23

First release, for Mac (Apple silicon) and Windows (64-bit).

### Added

- **Tabs:** import a PDF or songbook and give each song its own page range. Read in single-page, two-page or fit-width view, and jump between song sections. The app remembers your page and zoom for each song.
- **Song library:** search by title or artist, sort by title, artist or last practised, and archive songs you're not playing. Each song can store its key, tuning, capo, target tempo, time signature, sections and notes.
- **Metronome:** 20–300 BPM with tap tempo, per-beat accents, subdivisions, swing and a count-in of up to 4 bars. Includes a speed trainer, muted bars, a choice of click sounds and saved presets.
- **Practice log:** a timer that records the tempos you play at, plus manual entries. See practice totals, a tempo chart and progress towards each song's target tempo. Unsaved practice can be recovered after a crash.
- **Fretboard:** 17 scales, 9 built-in tunings, custom tunings and capo support, with 12, 15, 22 or 24 frets.
- **Keyboard shortcuts:** `Space` for the metronome, `↑`/`↓` for tempo (hold `Shift` for steps of 5), `←`/`→` to turn pages, `T` for the timer, `F` for the fretboard and `L` for the song list.
- **Your data:** everything stays in a folder you choose, which you can share between computers and edit on one at a time. Songs, settings and practice records are backed up daily, keeping the latest 14 backups. PDFs are not included in these backups.
- **Light and dark themes.**

### Known limitations

- The app is unsigned, so your computer will warn you the first time you open it. See the [install steps](README.md#install).

[Unreleased]: https://github.com/jdxwang/guitar-toolbox/compare/v0.5.3...HEAD
[0.5.3]: https://github.com/jdxwang/guitar-toolbox/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/jdxwang/guitar-toolbox/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/jdxwang/guitar-toolbox/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/jdxwang/guitar-toolbox/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/jdxwang/guitar-toolbox/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/jdxwang/guitar-toolbox/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/jdxwang/guitar-toolbox/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/jdxwang/guitar-toolbox/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/jdxwang/guitar-toolbox/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/jdxwang/guitar-toolbox/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/jdxwang/guitar-toolbox/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/jdxwang/guitar-toolbox/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jdxwang/guitar-toolbox/compare/v0.1.0...v0.2.0
