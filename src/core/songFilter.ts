import type { SongRecord } from './schemas';

export type SongSortBy = 'title' | 'artist';

export interface SongFilterOptions {
  query: string;
  includeArchived: boolean;
  sortBy: SongSortBy;
}

export function filterAndSortSongs(
  songs: readonly SongRecord[],
  options: SongFilterOptions
): SongRecord[] {
  const normalizedQuery = options.query.trim().normalize('NFC').toLowerCase();

  const filtered = songs.filter((song) => {
    if (!options.includeArchived && song.archived) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const title = song.title.normalize('NFC').toLowerCase();
    const artist = song.artist.normalize('NFC').toLowerCase();
    return title.includes(normalizedQuery) || artist.includes(normalizedQuery);
  });

  return filtered.sort((a, b) => {
    if (options.sortBy === 'artist') {
      const aHasArtist = a.artist.trim().length > 0;
      const bHasArtist = b.artist.trim().length > 0;
      if (aHasArtist !== bHasArtist) {
        return aHasArtist ? -1 : 1;
      }
      const artistCmp = a.artist.localeCompare(b.artist, undefined, { sensitivity: 'base' });
      if (artistCmp !== 0) {
        return artistCmp;
      }
    }
    const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (titleCmp !== 0) {
      return titleCmp;
    }
    return a.id.localeCompare(b.id);
  });
}
