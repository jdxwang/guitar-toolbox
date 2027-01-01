import { describe, expect, it } from 'vitest';
import { formatAppVersion } from '../../src/core/appVersion';
import {
  resolveUniqueFilename,
  sanitizePdfFilename,
  toPosixRelativePath,
} from '../../src/core/filename';
import { filterAndSortSongs } from '../../src/core/songFilter';
import { TempoSegmentInputSchema } from '../../src/core/ipc';
import { SectionSchema, type SongRecord } from '../../src/core/schemas';

describe('filename utilities', () => {
  it('strips Windows-forbidden characters and normalizes Unicode to NFC', () => {
    // NFD decomposed "Cafe\u0301"
    const nfd = 'Cafe\u0301: Live? <Part 1> | "Tab"*.pdf';
    const sanitized = sanitizePdfFilename(nfd);
    expect(sanitized).toBe('Caf\u00e9 Live Part 1 Tab.pdf');
    expect(sanitized).toBe(sanitized.normalize('NFC'));
  });

  it('preserves apostrophes and avoids Windows reserved device names', () => {
    expect(sanitizePdfFilename("Don't Look Back.pdf")).toBe("Don't Look Back.pdf");
    expect(sanitizePdfFilename('CON.pdf')).toBe('CON_file.pdf');
    expect(sanitizePdfFilename('nul.PDF')).toBe('nul_file.pdf');
    expect(sanitizePdfFilename('   ...   .pdf')).toBe('document.pdf');
  });

  it('resolves collisions case-insensitively with numeric suffixes', () => {
    const existing = ['Song.pdf', 'song-2.pdf'];
    expect(resolveUniqueFilename('song.pdf', existing)).toBe('song-3.pdf');
    expect(resolveUniqueFilename('Other.pdf', existing)).toBe('Other.pdf');
  });

  it('joins relative paths with forward slashes', () => {
    expect(toPosixRelativePath('pdfs', 'My Song.pdf')).toBe('pdfs/My Song.pdf');
    expect(toPosixRelativePath('songs\\', '\\abc.json')).toBe('songs/abc.json');
  });
});

describe('filterAndSortSongs', () => {
  const makeSong = (overrides: Partial<SongRecord>): SongRecord => ({
    schemaVersion: 1,
    id: overrides.id ?? 's1',
    title: overrides.title ?? 'Song',
    artist: overrides.artist ?? '',
    attachments: [{ id: 'a1', type: 'pdf', documentId: 'd1', startPage: 1, endPage: 2 }],
    capo: 0,
    sections: [],
    notes: '',
    archived: false,
    updatedAt: '2026-12-23T05:00:00Z',
    ...overrides,
  });

  const songs: SongRecord[] = [
    makeSong({ id: '1', title: 'Blackbird', artist: 'The Beatles' }),
    makeSong({ id: '2', title: 'Autumn Leaves', artist: 'Joseph Kosma' }),
    makeSong({ id: '3', title: 'Classical Gas', artist: 'Mason Williams', archived: true }),
    makeSong({ id: '4', title: 'Untitled Etude', artist: '' }),
  ];

  it('hides archived songs by default and includes them when requested', () => {
    const active = filterAndSortSongs(songs, { query: '', includeArchived: false, sortBy: 'title' });
    expect(active.map((s) => s.title)).toEqual(['Autumn Leaves', 'Blackbird', 'Untitled Etude']);

    const all = filterAndSortSongs(songs, { query: '', includeArchived: true, sortBy: 'title' });
    expect(all.map((s) => s.title)).toEqual([
      'Autumn Leaves',
      'Blackbird',
      'Classical Gas',
      'Untitled Etude',
    ]);
  });

  it('searches by title and artist case-insensitively', () => {
    const byArtist = filterAndSortSongs(songs, {
      query: 'beatles',
      includeArchived: false,
      sortBy: 'title',
    });
    expect(byArtist.map((s) => s.id)).toEqual(['1']);

    const byTitle = filterAndSortSongs(songs, {
      query: 'ETUDE',
      includeArchived: false,
      sortBy: 'title',
    });
    expect(byTitle.map((s) => s.id)).toEqual(['4']);
  });

  it('sorts by artist with blank artists placed last', () => {
    const sorted = filterAndSortSongs(songs, {
      query: '',
      includeArchived: false,
      sortBy: 'artist',
    });
    expect(sorted.map((s) => s.title)).toEqual(['Autumn Leaves', 'Blackbird', 'Untitled Etude']);
  });
});

describe('formatAppVersion', () => {
  it('formats release, local-with-commit, and local-without-git versions', () => {
    expect(formatAppVersion('0.5.0', { isRelease: true, commit: 'ea0b3eb' })).toBe('v0.5.0');
    expect(formatAppVersion('0.5.0', { isRelease: false, commit: 'ea0b3eb' })).toBe(
      'v0.5.0-dev (ea0b3eb)'
    );
    expect(formatAppVersion('0.5.0', { isRelease: false, commit: null })).toBe('v0.5.0-dev');
  });
});

describe('BPM schema bounds', () => {
  it('accepts 20 and 300 BPM and rejects 19 and 301 BPM on library and input schemas', () => {
    expect(SectionSchema.safeParse({ id: 'sec-1', name: 'Intro', targetBpm: 19 }).success).toBe(
      false
    );
    expect(SectionSchema.safeParse({ id: 'sec-1', name: 'Intro', targetBpm: 20 }).success).toBe(
      true
    );
    expect(SectionSchema.safeParse({ id: 'sec-1', name: 'Intro', targetBpm: 300 }).success).toBe(
      true
    );
    expect(SectionSchema.safeParse({ id: 'sec-1', name: 'Intro', targetBpm: 301 }).success).toBe(
      false
    );

    expect(TempoSegmentInputSchema.safeParse({ bpm: 19, seconds: 60 }).success).toBe(false);
    expect(TempoSegmentInputSchema.safeParse({ bpm: 20, seconds: 60 }).success).toBe(true);
    expect(TempoSegmentInputSchema.safeParse({ bpm: 300, seconds: 60 }).success).toBe(true);
    expect(TempoSegmentInputSchema.safeParse({ bpm: 301, seconds: 60 }).success).toBe(false);
  });
});
