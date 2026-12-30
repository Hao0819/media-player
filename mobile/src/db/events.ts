import { getDatabase } from './database';
import type { DB } from '@op-engineering/op-sqlite';
import type { HistoryEvent } from './types';

/**
 * The history: every file that came in, moved, or went.
 *
 * Written beside the change it describes rather than by whoever made it, so
 * that there is no way to do one of those three things to a file and leave
 * no trace. The three writers below run inside the same calls that do the
 * work, in db/assets.ts.
 *
 * Two of them have to run BEFORE their change, not after: a move overwrites
 * where the file was, and a delete takes the row away entirely, so by the
 * time either has happened the thing worth recording is gone. Each is
 * therefore written as one INSERT ... SELECT reading the assets it is about
 * -- one statement for a whole batch rather than a query per file, which a
 * five hundred file import would feel.
 */

/**
 * Whether a folder makes what passes through it private.
 *
 * Written as a scalar subquery so it can sit inside the statements below.
 * COALESCE because a null folder is Uncategorised, which is not private.
 */
const FOLDER_IS_PRIVATE = (column: string) =>
  `COALESCE((SELECT f.is_private FROM folders f WHERE f.id = ${column}), 0)`;

/** Its name, or null for Uncategorised. */
const FOLDER_NAME = (column: string) =>
  `(SELECT f.name FROM folders f WHERE f.id = ${column})`;

const COLUMNS =
  'kind, at, asset_id, file_name, asset_type, from_folder, to_folder, private';

/** One file, just added. Call after the asset row exists. */
export async function recordImport(
  db: DB,
  input: {
    assetId: string;
    fileName: string;
    assetType: 'video' | 'photo';
    folderId: string | null;
    at: number;
  },
): Promise<void> {
  await db.execute(
    `INSERT INTO events (${COLUMNS})
     VALUES ('import', ?, ?, ?, ?, NULL, ${FOLDER_NAME('?')}, ${FOLDER_IS_PRIVATE(
       '?',
     )})`,
    [
      input.at,
      input.assetId,
      input.fileName,
      input.assetType,
      input.folderId,
      input.folderId,
    ],
  );
}

/** Where these are about to go. Call BEFORE the move. */
export async function recordMoves(
  db: DB,
  assetIds: readonly string[],
  toFolderId: string | null,
  at: number,
): Promise<void> {
  if (assetIds.length === 0) return;
  const placeholders = assetIds.map(() => '?').join(', ');
  await db.execute(
    `INSERT INTO events (${COLUMNS})
     SELECT 'move', ?, a.id, a.file_name, a.type,
            ${FOLDER_NAME('a.folder_id')},
            ${FOLDER_NAME('?')},
            -- Either end being private hides the record. Reporting a file
            -- out of a locked folder would name the folder it came from,
            -- and say that something had just left it.
            MAX(${FOLDER_IS_PRIVATE('a.folder_id')}, ${FOLDER_IS_PRIVATE('?')})
       FROM assets a
      WHERE a.id IN (${placeholders})`,
    [at, toFolderId, toFolderId, ...assetIds],
  );
}

/** What is about to go, and where it was. Call BEFORE the delete. */
export async function recordDeletes(
  db: DB,
  assetIds: readonly string[],
  at: number,
): Promise<void> {
  if (assetIds.length === 0) return;
  const placeholders = assetIds.map(() => '?').join(', ');
  await db.execute(
    `INSERT INTO events (${COLUMNS})
     SELECT 'delete', ?, a.id, a.file_name, a.type,
            ${FOLDER_NAME('a.folder_id')},
            NULL,
            ${FOLDER_IS_PRIVATE('a.folder_id')}
       FROM assets a
      WHERE a.id IN (${placeholders})`,
    [at, ...assetIds],
  );
}

/**
 * The history, newest first.
 *
 * Hidden twice over: an event marked private when it happened never shows,
 * and neither does one whose file has since been moved somewhere kept out of
 * the way -- a locked folder, or a folder put on the favourites shelf.
 * The first covers what was locked at the time, including deletions, whose
 * file is not there to be asked; the second covers a file locked away after
 * the fact, whose earlier life would otherwise still be on display.
 *
 * Paged by id rather than by time. Ids rise with every insert, so they order
 * events the way they happened, which a stamp does not: a whole import
 * shares one, and nothing would break the tie.
 */
export async function listEvents(options?: {
  limit?: number;
  /** Continue below this id, from the last row of the page before. */
  before?: number;
}): Promise<readonly HistoryEvent[]> {
  const db = await getDatabase();
  const limit = options?.limit ?? 100;
  const before = options?.before;

  const result = await db.execute(
    `WITH RECURSIVE hidden(id) AS (
       SELECT id FROM folders WHERE is_private = 1 OR is_favourite = 1
       UNION
       SELECT f.id FROM folders f JOIN hidden h ON f.parent_id = h.id
     )
     SELECT e.* FROM events e
       LEFT JOIN assets a ON a.id = e.asset_id
      WHERE e.private = 0
        AND (a.id IS NULL
             OR a.folder_id IS NULL
             OR a.folder_id NOT IN (SELECT id FROM hidden))
        ${before === undefined ? '' : 'AND e.id < ?'}
      ORDER BY e.id DESC
      LIMIT ?`,
    before === undefined ? [limit] : [before, limit],
  );

  return result.rows.map(row => ({
    id: Number(row.id),
    kind: String(row.kind) as HistoryEvent['kind'],
    at: Number(row.at),
    assetId: row.asset_id == null ? undefined : String(row.asset_id),
    fileName: String(row.file_name),
    assetType: String(row.asset_type) as HistoryEvent['assetType'],
    fromFolder: row.from_folder == null ? undefined : String(row.from_folder),
    toFolder: row.to_folder == null ? undefined : String(row.to_folder),
  }));
}
