# guitar-toolbox

Tabs, metronome, practice log and fretboard in one window. Offline, for Mac and Windows.

## Human Comment

This is the only section in this entire repo written by a human. I, or rather Claude and Gemini, created this app for my personal use for practising guitar. I know there are probably a few hundred similar apps made by the very same coding agents freely available online, but since Anthropic kindly provided double usage for a week, why not build something that's precisely designed for my needs?

## Features

- **Tabs:** import a PDF or songbook, see only your song's pages
- **Metronome:** tap tempo, accents, count-in, speed trainer
- **Practice log:** tracks your time and best tempos
- **Fretboard:** 17 scales, custom tunings, capo

## Install

Download from [Releases](https://github.com/jdxwang/guitar-toolbox/releases/latest):

- **Mac (Apple silicon):** open the `.dmg` and drag the app to Applications.
- **Windows (64-bit):** unzip the `.zip` and open `guitar-toolbox.exe`.

The app is unsigned, so your computer will warn you the first time:

- **Mac:** try opening it, then System Settings > Privacy & Security > Open Anyway
- **Windows:** More info > Run anyway

## Build from source

Needs [Node.js 22.13+](https://nodejs.org) and Git.

```bash
git clone https://github.com/jdxwang/guitar-toolbox.git
cd guitar-toolbox
npm ci
npm start
```

To package an app into `release/`, run `npm run package:mac` or `npm run package:win`.

## License

[MIT](LICENSE)
