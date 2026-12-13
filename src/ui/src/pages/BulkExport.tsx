import { Fragment, useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchExportSession,
  fetchExportSessions,
  fetchExportStatus,
  fetchPendingExports,
  startExport,
  stopExport,
} from '@data';
import type { AppleMusicCopy, ExportSession, PendingExportSong, Song } from '../types';
import FilterBar from '../components/FilterBar';
import BasePageCriteria from '../components/BasePageCriteria';
import { camelotToMusicalKey } from '@cratecaddy-api/musicalKey';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import './BulkExport.scss';

type RowState = 'queued' | 'exporting' | 'exported' | 'failed';

const STATE_LABEL: Record<RowState, string> = {
  queued: 'Queued',
  exporting: 'Exporting',
  exported: 'Exported',
  failed: 'Failed',
};

const SESSION_STATUS_LABEL: Record<ExportSession['status'], string> = {
  running: 'Running',
  completed: 'Completed',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
  failed: 'Failed',
};

const FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  artist: 'Artist',
  genres: 'Genres',
  grouping: 'Grouping',
  bpm: 'BPM',
  keyCamelot: 'Key',
  rating: 'Rating',
  year: 'Year',
};

function formatValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : '—';
  if (field === 'keyCamelot' && typeof value === 'number') return camelotToMusicalKey(value);
  return String(value);
}

function formatDate(value?: string): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function copiesOf(song: Song): AppleMusicCopy[] {
  if (song.copies) return song.copies;
  return (song.appleMusicIds ?? []).map((appleMusicId) => {
    const format = song.sources?.find((source) => source.appleMusicId === appleMusicId)?.format;
    return format ? { appleMusicId, format } : { appleMusicId };
  });
}

function pendingState(
  row: PendingExportSong,
  writtenIds: Set<string>,
  failedIds: Set<string>,
  currentSongId: string | undefined,
  running: boolean,
): RowState {
  const id = String(row.song._id);
  if (running) {
    if (writtenIds.has(id)) return 'exported';
    if (failedIds.has(id)) return 'failed';
    if (currentSongId === id) return 'exporting';
    return 'queued';
  }
  return row.song.lastExportOutcome === 'failed' ? 'failed' : 'queued';
}

function sessionLabel(session: ExportSession): string {
  const songs = `${session.plannedCount} song${session.plannedCount === 1 ? '' : 's'}`;
  return session.failedCount > 0 ? `${songs} · ${session.failedCount} failed` : songs;
}

function DeltaList({ delta }: { delta: PendingExportSong['delta'] }) {
  return (
    <dl className="BulkExport-fields">
      {delta.map((change) => (
        <Fragment key={change.field}>
          <dt>{FIELD_LABEL[change.field] ?? change.field}</dt>
          <dd>
            <span className="BulkExport-from">{formatValue(change.field, change.from)}</span>
            <span className="BulkExport-arrow"> → </span>
            <span className="BulkExport-to">{formatValue(change.field, change.to)}</span>
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

function WrittenFields({ snapshot }: { snapshot: Record<string, unknown> }) {
  const fields = Object.keys(FIELD_LABEL).filter((field) => field in snapshot);
  return (
    <dl className="BulkExport-fields">
      {fields.map((field) => (
        <Fragment key={field}>
          <dt>{FIELD_LABEL[field]}</dt>
          <dd>{formatValue(field, snapshot[field])}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function Copies({ copies }: { copies: AppleMusicCopy[] }) {
  if (copies.length === 0) {
    return <p className="BulkExport-muted">No Apple Music copies recorded.</p>;
  }
  return (
    <ul className="BulkExport-copies">
      {copies.map((copy) => (
        <li key={copy.appleMusicId}>
          {copy.format && <span className="BulkExport-copy-format">{copy.format.toUpperCase()} · </span>}
          <span className="BulkExport-copy-id">{copy.appleMusicId}</span>
        </li>
      ))}
    </ul>
  );
}

interface HistoryRow {
  key: string;
  artist: string;
  title: string;
  date?: string;
  status: 'exported' | 'failed';
  copies: AppleMusicCopy[];
  snapshot?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
}

export default function BulkExport() {
  useDocumentTitle('Bulk export to Apple Music');
  const queryClient = useQueryClient();
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [frozenRows, setFrozenRows] = useState<PendingExportSong[] | null>(null);

  const statusQuery = useQuery({
    queryKey: ['export-status'],
    queryFn: fetchExportStatus,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 1500 : 15000),
  });

  const pendingQuery = useInfiniteQuery({
    queryKey: ['pending-exports'],
    queryFn: ({ pageParam }) => fetchPendingExports(pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
  });

  const sessionsQuery = useInfiniteQuery({
    queryKey: ['export-sessions'],
    queryFn: ({ pageParam }) => fetchExportSessions(pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
  });

  const status = statusQuery.data;
  const running = status?.state === 'running';
  const sessionId = status?.session?._id;
  const pendingRows = pendingQuery.data?.pages.flatMap((page) => page.data) ?? [];
  const sessions = sessionsQuery.data?.pages.flatMap((page) => page.data) ?? [];

  const sessionDetailQuery = useQuery({
    queryKey: ['export-session', sessionId],
    queryFn: () => fetchExportSession(sessionId!),
    enabled: !!sessionId,
    refetchInterval: running ? 1500 : false,
  });

  const openSessionQuery = useQuery({
    queryKey: ['export-session', openSessionId],
    queryFn: () => fetchExportSession(openSessionId!),
    enabled: !!openSessionId,
  });

  const startMutation = useMutation({
    mutationFn: startExport,
    onSuccess: (result) => {
      if (result.started) setFrozenRows(pendingRows);
      queryClient.invalidateQueries({ queryKey: ['export-status'] });
      queryClient.invalidateQueries({ queryKey: ['export-session'] });
    },
  });

  const stopMutation = useMutation({
    mutationFn: stopExport,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['export-status'] }),
  });

  useEffect(() => {
    if (!running) {
      queryClient.invalidateQueries({ queryKey: ['pending-exports'] });
      queryClient.invalidateQueries({ queryKey: ['export-sessions'] });
    }
  }, [running, queryClient]);

  const writtenIds = new Set(
    (sessionDetailQuery.data?.written ?? []).map((entry) => String(entry.songId)),
  );
  const failedIds = new Set(
    (sessionDetailQuery.data?.failed ?? []).map((entry) => String(entry.songId)),
  );

  const rows = running && frozenRows && frozenRows.length > 0 ? frozenRows : pendingRows;
  const currentSong = rows.find((row) => String(row.song._id) === status?.session?.currentSongId)?.song;
  const lastCompleted = status?.lastSessions.find((session) => session.status !== 'running');
  const actionError = startMutation.error ?? stopMutation.error;
  const pendingCount = status?.pendingCount ?? 0;

  const summary = [
    `${pendingCount} ${pendingCount === 1 ? 'song needs' : 'songs need'} export`,
    ...(status?.session
      ? [
        `${status.session.attemptedCount}/${status.session.plannedCount} processed`,
        `${status.session.okCount} exported`,
        `${status.session.failedCount} failed`,
      ]
      : []),
    ...(lastCompleted ? [`last export ${formatDate(lastCompleted.finishedAt)}`] : []),
  ].join(' · ');

  return (
    <div className="BulkExport">
      <FilterBar genreNot={[]} onRemoveExclude={() => {}} readOnly />
      <BasePageCriteria heading="Bulk export to Apple Music" />

      <section className="BulkExport-section">
        <div className="BulkExport-heading-row">
          <h2>{running ? 'Exporting…' : 'Needs export'}</h2>
          {running ? (
            <button
              type="button"
              className="BulkExport-action BulkExport-action--stop"
              disabled={stopMutation.isPending}
              onClick={() => stopMutation.mutate()}
            >
              {stopMutation.isPending ? 'Stopping…' : 'Stop'}
            </button>
          ) : (
            <button
              type="button"
              className="BulkExport-action"
              disabled={startMutation.isPending || pendingCount === 0}
              onClick={() => startMutation.mutate()}
            >
              {startMutation.isPending ? 'Starting…' : 'Start export'}
            </button>
          )}
        </div>

        <p className="BulkExport-summary">{summary}</p>
        {currentSong && (
          <p className="BulkExport-current">
            Exporting <strong>{currentSong.artist}</strong> — {currentSong.title}
          </p>
        )}
        {status?.session?.abortMessage && (
          <p className="BulkExport-error">{status.session.abortMessage}</p>
        )}
        {actionError && <p className="BulkExport-error">{actionError.message}</p>}
        {(status?.unexportableCount ?? 0) > 0 && (
          <p className="BulkExport-note">
            {status?.unexportableCount} edited song{status?.unexportableCount === 1 ? '' : 's'} cannot be exported: no Apple Music ID.
          </p>
        )}

        {pendingQuery.isLoading && <p>Loading…</p>}
        {!pendingQuery.isLoading && rows.length === 0 && (
          <p className="BulkExport-muted">Nothing waiting to be exported.</p>
        )}

        {rows.length > 0 && (
          <>
            <table className="BulkExport-table">
              <thead>
                <tr>
                  <th>Artist</th>
                  <th>Title</th>
                  <th>Edited</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const id = String(row.song._id);
                  const key = `pending:${id}`;
                  const state = pendingState(row, writtenIds, failedIds, status?.session?.currentSongId, running);
                  const expanded = detailKey === key;
                  return (
                    <Fragment key={id}>
                      <tr
                        className="BulkExport-row"
                        onClick={() => setDetailKey(expanded ? null : key)}
                      >
                        <td>{row.song.artist}</td>
                        <td>{row.song.title}</td>
                        <td>{formatDate(row.song.lastEditedAt)}</td>
                        <td>
                          <span className={`BulkExport-state BulkExport-state--${state}`}>
                            {STATE_LABEL[state]}
                          </span>
                        </td>
                      </tr>
                      {expanded && (
                        <tr>
                          <td colSpan={4}>
                            <div className="BulkExport-detail">
                              {!row.baselineAt ? (
                                <p className="BulkExport-muted">No baseline yet — run an import or export first.</p>
                              ) : row.delta.length === 0 ? (
                                <p className="BulkExport-muted">No field changes since the last import or export.</p>
                              ) : (
                                <>
                                  <h3>Changes to export</h3>
                                  <DeltaList delta={row.delta} />
                                </>
                              )}
                              <h3>Apple Music copies</h3>
                              <Copies copies={copiesOf(row.song)} />
                              {row.song.lastExportErrorCode && (
                                <>
                                  <h3>Last attempt</h3>
                                  <p className="BulkExport-error">
                                    {row.song.lastExportErrorCode}: {row.song.lastExportErrorMessage}
                                  </p>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>

            {pendingQuery.hasNextPage && (
              <button
                type="button"
                className="BulkExport-load-more"
                disabled={pendingQuery.isFetchingNextPage}
                onClick={() => pendingQuery.fetchNextPage()}
              >
                {pendingQuery.isFetchingNextPage ? 'Loading…' : 'Load older'}
              </button>
            )}
          </>
        )}
      </section>

      <section className="BulkExport-section">
        <h2>Export history</h2>
        {sessionsQuery.isLoading && <p>Loading…</p>}
        {!sessionsQuery.isLoading && sessions.length === 0 && (
          <p className="BulkExport-muted">No exports yet.</p>
        )}

        {sessions.map((session) => {
          const open = openSessionId === session._id;
          const detail = openSessionQuery.data;
          const historyRows: HistoryRow[] = detail ? [
            ...detail.written.map((entry) => ({
              key: `written:${entry.songId}`,
              artist: entry.snapshot.artist,
              title: entry.snapshot.title,
              date: entry.dateEdited,
              status: 'exported' as const,
              copies: entry.copies ?? [],
              snapshot: entry.snapshot as Record<string, unknown>,
            })),
            ...detail.failed.map((entry) => ({
              key: `failed:${entry.songId}`,
              artist: entry.artist,
              title: entry.title,
              date: entry.attemptedAt,
              status: 'failed' as const,
              copies: entry.copies ?? [],
              errorCode: entry.errorCode,
              errorMessage: entry.errorMessage,
            })),
          ].sort((a, b) => (Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0)) : [];

          return (
            <div className="BulkExport-session" key={session._id}>
              <button
                type="button"
                className="BulkExport-session-summary"
                onClick={() => setOpenSessionId(open ? null : session._id)}
              >
                <span>{formatDate(session.startedAt)}</span>
                <span className="BulkExport-muted">{sessionLabel(session)}</span>
                <span className={`BulkExport-state BulkExport-state--${session.failedCount > 0 ? 'failed' : session.status === 'completed' ? 'exported' : 'queued'}`}>
                  {SESSION_STATUS_LABEL[session.status]}
                </span>
                <span className="BulkExport-chevron">{open ? '▾' : '▸'}</span>
              </button>

              {open && (
                <div className="BulkExport-session-body">
                  {openSessionQuery.isLoading && <p>Loading…</p>}
                  {!openSessionQuery.isLoading && historyRows.length === 0 && (
                    <p className="BulkExport-muted">This export did not write any songs.</p>
                  )}
                  {historyRows.length > 0 && (
                    <table className="BulkExport-table">
                      <thead>
                        <tr>
                          <th>Artist</th>
                          <th>Title</th>
                          <th>Date</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {historyRows.map((row) => {
                          const key = `history:${session._id}:${row.key}`;
                          const expanded = detailKey === key;
                          return (
                            <Fragment key={row.key}>
                              <tr
                                className="BulkExport-row"
                                onClick={() => setDetailKey(expanded ? null : key)}
                              >
                                <td>{row.artist}</td>
                                <td>{row.title}</td>
                                <td>{formatDate(row.date)}</td>
                                <td>
                                  <span className={`BulkExport-state BulkExport-state--${row.status}`}>
                                    {STATE_LABEL[row.status]}
                                  </span>
                                </td>
                              </tr>
                              {expanded && (
                                <tr>
                                  <td colSpan={4}>
                                    <div className="BulkExport-detail">
                                      {row.snapshot ? (
                                        <>
                                          <h3>Written to Apple Music</h3>
                                          <WrittenFields snapshot={row.snapshot} />
                                        </>
                                      ) : (
                                        <>
                                          <h3>Failure</h3>
                                          <p className="BulkExport-error">
                                            {row.errorCode}: {row.errorMessage}
                                          </p>
                                        </>
                                      )}
                                      <h3>Apple Music copies</h3>
                                      <Copies copies={row.copies} />
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {sessionsQuery.hasNextPage && (
          <button
            type="button"
            className="BulkExport-load-more"
            disabled={sessionsQuery.isFetchingNextPage}
            onClick={() => sessionsQuery.fetchNextPage()}
          >
            {sessionsQuery.isFetchingNextPage ? 'Loading…' : 'Load older'}
          </button>
        )}
      </section>
    </div>
  );
}
