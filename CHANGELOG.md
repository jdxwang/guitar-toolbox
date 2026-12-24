# Changelog

Notable changes to guitar-toolbox. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **24-beat time signatures:** metronome bars, presets and songs now support up to 24 beats per bar (raised from 16).
- **Bottom bar status tags:** active Muted bars (`Mute 2:1`) and Speed trainer (`88 → 120`) modes appear as tags beside the Play button without shifting controls.

### Changed

- **Metronome popover:** replaced the full-width bottom settings drawer with a 400 px popover anchored to a sliders button in the bottom bar. Beat accents use a responsive grid with Accent, Normal and Off states, subdivisions use a single row with dot patterns (with Swing labelled Shuffle), Speed trainer and Muted bars use toggle switches, and sound/count-in controls tuck into a collapsible section.
- **Bottom bar time signature and beat circles:** displays a stacked time signature beside a fixed-width beat circle area that scales across 1–24 beats without shifting the bottom bar.
- **Speed trainer start tempo:** switching the speed trainer on fills Start from the current tempo without changing playback speed, and restarts the bar count cleanly.
- **Presets header:** presets live in the popover header with a ⋯ menu for Rename and Delete, and inline Save… naming.

> **Compatibility note:** Update every computer that shares a library before saving songs or metronome presets with more than 16 beats. Earlier versions (v0.2.0 and below) reject `settings.json` if it contains a preset above 16 beats (making presets and custom tunings unavailable until updated) and show songs with more than 16 beats as damaged.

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

[Unreleased]: https://github.com/jdxwang/guitar-toolbox/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/jdxwang/guitar-toolbox/compare/v0.1.0...v0.2.0
