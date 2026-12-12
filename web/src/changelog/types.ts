export interface ChangelogItem {
  icon: string;
  title: string;
  body: string;
}

export interface ChangelogEntry {
  /** Matches CHANGELOG_VERSION when it was released. Newest first in every file. */
  version: number;
  /** Shown as written, in that language (e.g. "December 12th, 2026"). */
  date: string;
  title: string;
  items: ChangelogItem[];
}
