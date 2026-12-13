import { Fragment, useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  fetchExportSession,
  fetchExportSessions,
  fetchExportStatus,
  fetchPendingExports,
  startExport,
  stopExport,
} from '@data';
import type { ExportSession, PendingExportSong } from '../types';
import { camelotToMusicalKey } from '@cratecaddy-api/musicalKey';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import './BulkExport.scss';

type RowState = 'queued' | 'exporting' | 'exported' | 'failed';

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

function sessionLabel(session: ExportSession): string {
  const parts = [
    `${session.plannedCount} planned`,
    `${session.okCount} exported`,
    ...(session.failedCount > 0 ? [`${session.failedCount} failed`] : []),
  ];
  return parts.join(', ');
}

function rowState(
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

export default function BulkExport() {
  useDocumentTitle('Bulk export to Apple Music');
  const queryClient = useQueryClient();
  const [openSongId, setOpenSongId] = useState<string | null>(null);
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

  const sessionDetailQuery = useQuery({
    queryKey: ['export-session', sessionId],
    queryFn: () => fetchExportSession(sessionId!),
    enabled: !!sessionId,
    refetchInterval: running ? 1500 : false,
  });

  const sessionDetailQueryOpen = useQuery({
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

  const pendingRows = pendingQuery.data?.pages.flatMap((page) => page.data) ?? [];
  const sessions = sessionsQuery.data?.pages.flatMap((page) => page.data) ?? [];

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

  return (
    <div className="BulkExport">
      <Link to="/" className="BulkExport-back">← Home</Link>
      <h1 className="BulkExport-title">Bulk export to Apple Music</h1>

      <section className="BulkExport-status">
        <div className="BulkExport-status-heading">
          <h2>{running ? 'Exporting…' : 'Needs export'}</h2>
          <div className="BulkExport-status-actions">
            {running ? (
              <button
                type="button"
                className="BulkExport-button BulkExport-button--stop"
                disabled={stopMutation.isPending}
                onClick={() => stopMutation.mutate()}
              >
                {stopMutation.isPending ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button
                type="button"
                className="BulkExport-button"
                disabled={startMutation.isPending || (status?.pendingCount ?? 0) === 0}
                onClick={() => startMutation.mutate()}
              >
                {startMutation.isPending ? 'Starting…' : 'Start export'}
              </button>
            )}
          </div>
        </div>

        <dl className="BulkExport-stats">
          <div>
            <dt>Pending</dt>
            <dd>{status?.pendingCount ?? '—'}</dd>
          </div>
          {status?.session && (
            <>
              <div>
                <dt>Progress</dt>
                <dd>{status.session.attemptedCount}/{status.session.plannedCount}</dd>
              </div>
              <div>
                <dt>Exported</dt>
                <dd>{status.session.okCount}</dd>
              </div>
              <div>
                <dt>Failed</dt>
                <dd>{status.session.failedCount}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Last export</dt>
            <dd>{lastCompleted ? formatDate(lastCompleted.finishedAt) : '—'}</dd>
          </div>
        </dl>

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
      </section>

      <section className="BulkExport-section">
        <h2>Pending ({rows.length})</h2>
        {pendingQuery.isLoading && <p>Loading…</p>}
        {!pendingQuery.isLoading && rows.length === 0 && <p>Nothing waiting to be exported.</p>}

        {rows.length > 0 && (
          <table className="BulkExport-table">
            <thead>
              <tr>
                <th>Artist</th>
                <th>Title</th>
                <th>BPM</th>
                <th>Key</th>
                <th>Rating</th>
                <th>Copies</th>
                <th>Edited</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const id = String(row.song._id);
                const state = rowState(row, writtenIds, failedIds, status?.session?.currentSongId, running);
                const expanded = openSongId === id;
                return (
                  <Fragment key={id}>
                    <tr
                      className={`BulkExport-row BulkExport-row--${state}`}
                      onClick={() => setOpenSongId(expanded ? null : id)}
                    >
                      <td>{row.song.artist}</td>
                      <td>{row.song.title}</td>
                      <td>{row.song.bpm != null ? Math.round(row.song.bpm) : '—'}</td>
                      <td>{row.song.keyCamelot != null ? camelotToMusicalKey(row.song.keyCamelot) : '—'}</td>
                      <td>{row.song.rating != null ? row.song.rating : '—'}</td>
                      <td>
                        {[...new Set(row.song.sources.map((source) => source.format).filter(Boolean))].join(', ') || '—'}
                      </td>
                      <td>{formatDate(row.song.lastEditedAt)}</td>
                      <td>
                        <span className={`BulkExport-badge BulkExport-badge--${state}`}>{state}</span>
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="BulkExport-detail-row">
                        <td colSpan={8}>
                          <div className="BulkExport-detail">
                            <h3>Changes since last import/export</h3>
                            {row.delta.length === 0 && !row.baselineAt ? (
                              <p>No baseline yet — run an import or export first.</p>
                            ) : row.delta.length === 0 ? (
                              <p>No field changes since the last import or export.</p>
                            ) : (
                              <dl className="BulkExport-delta">
                                {row.delta.map((change) => (
                                  <div key={change.field}>
                                    <dt>{change.field}</dt>
                                    <dd>
                                      <span className="BulkExport-delta-from">{formatValue(change.field, change.from)}</span>
                                      <span className="BulkExport-delta-arrow"> → </span>
                                      <span className="BulkExport-delta-to">{formatValue(change.field, change.to)}</span>
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            )}
                            <p className="BulkExport-detail-meta">
                              Apple Music IDs: {row.song.appleMusicIds?.join(', ') || '—'}
                            </p>
                            {row.song.lastExportErrorCode && (
                              <p className="BulkExport-error">
                                Last attempt: {row.song.lastExportErrorCode} — {row.song.lastExportErrorMessage}
                              </p>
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
        )}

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
      </section>

      <section className="BulkExport-section">
        <h2>Export history</h2>
        {sessionsQuery.isLoading && <p>Loading…</p>}
        {!sessionsQuery.isLoading && sessions.length === 0 && <p>No exports yet.</p>}
        {sessions.map((session) => {
          const open = openSessionId === session._id;
          return (
            <div key={session._id} className="BulkExport-session">
              <button
                type="button"
                className="BulkExport-session-summary"
                onClick={() => setOpenSessionId(open ? null : session._id)}
              >
                <span className="BulkExport-session-date">{formatDate(session.startedAt)}</span>
                <span className="BulkExport-session-counts">{sessionLabel(session)}</span>
                <span className={`BulkExport-badge BulkExport-badge--${session.failedCount > 0 ? 'failed' : session.status === 'completed' ? 'exported' : 'failed'}`}>
                  {session.status}
                </span>
                <span className="BulkExport-session-chevron">{open ? '▾' : '▸'}</span>
              </button>
              {open && (
                <div className="BulkExport-detail">
                  {sessionDetailQueryOpen.isLoading && <p>Loading…</p>}
                  {sessionDetailQueryOpen.data && (
                    <>
                      {sessionDetailQueryOpen.data.written.length > 0 && (
                        <table className="BulkExport-table BulkExport-table--compact">
                          <thead>
                            <tr>
                              <th>Artist</th>
                              <th>Title</th>
                              <th>Exported</th>
                            </tr>
                          </thead>
                          <tbody>
                            {sessionDetailQueryOpen.data.written.map((entry) => (
                              <tr key={String(entry.songId)}>
                                <td>{entry.snapshot.artist}</td>
                                <td>{entry.snapshot.title}</td>
                                <td>{formatDate(entry.dateEdited)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {sessionDetailQueryOpen.data.failed.length > 0 && (
                        <div className="BulkExport-failures">
                          <h3>Failed</h3>
                          <ul>
                            {sessionDetailQueryOpen.data.failed.map((entry) => (
                              <li key={String(entry.songId)}>
                                {entry.artist} — {entry.title}: {entry.errorCode} {entry.errorMessage}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {sessionDetailQueryOpen.data.written.length === 0
                        && sessionDetailQueryOpen.data.failed.length === 0
                        && <p>This session did not write any songs.</p>}
                    </>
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
