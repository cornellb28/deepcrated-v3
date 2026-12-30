import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from './ui/button'
import { SwitchButton } from './SwitchButton'
import { formatBytes } from '../lib/folderTree'

// Settings > Backup. Daily copies of the library, Back up now, the list of
// copies, and restoring one (with undo). Nothing here changes a music file.

const muted: React.CSSProperties = { fontSize: '11px', color: '#9a9ab0', lineHeight: 1.6 }
const warn = '#ba7517'

const panel: React.CSSProperties = {
  padding: '12px 14px',
  background: '#1a1a26',
  border: '0.5px solid #252535',
  borderRadius: '6px'
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  })
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
}

const KIND_LABEL: Record<RestorePreview['kind'], string> = {
  daily: 'Daily',
  manual: 'Manual',
  'pre-restore': 'Before restore',
  file: 'From a file'
}

function describeOutcome(o: BackupOutcome): { text: string; warn: boolean } | null {
  switch (o.status) {
    case 'skipped-low-space':
      return {
        text: `The last backup was skipped because this drive is almost full (${formatBytes(o.freeBytes ?? 0)} free). Free up some space and it will run again.`,
        warn: true
      }
    case 'failed':
      return { text: `The last backup did not finish: ${o.error ?? 'unknown error'}`, warn: true }
    case 'unchanged':
      return o.kind === 'daily'
        ? {
            text: 'Nothing has changed since the last backup, so no new copy was needed.',
            warn: false
          }
        : null
    default:
      return null
  }
}

function RestoreNotice({
  result,
  missingFolders,
  canUndo,
  onUndo,
  onClose
}: {
  result: RestoreResult
  missingFolders: number
  canUndo: boolean
  onUndo: () => void
  onClose: () => void
}): React.JSX.Element {
  const from = result.backupCreatedAt
    ? `the backup from ${formatWhen(result.backupCreatedAt)}`
    : 'a backup'
  return (
    <div style={{ ...panel, borderColor: result.status === 'restored' ? '#1f4a33' : warn }}>
      {result.status === 'restored' ? (
        <>
          <div style={{ fontSize: '12px', color: '#e8e8f0' }}>Library restored from {from}.</div>
          <div style={{ ...muted, marginTop: '4px' }}>
            Your music files were not changed. Check your library before rescanning: a rescan
            re-reads files changed since the backup and can bring those details back.
            {result.keptPreviousAs &&
              ` The library that would not open was kept in DeepCrated's data folder as ${result.keptPreviousAs}.`}
          </div>
          {missingFolders > 0 && (
            <div style={{ ...muted, color: warn, marginTop: '4px' }}>
              {missingFolders === 1
                ? '1 of your music folders is not where the backup expects it.'
                : `${missingFolders} of your music folders are not where the backup expects them.`}{' '}
              Connect the drive they are on, or use Find… in Settings &gt; Library to show
              DeepCrated where they are now.
            </div>
          )}
        </>
      ) : (
        <>
          <div style={{ fontSize: '12px', color: warn }}>
            {result.status === 'rolled-back'
              ? 'The restore did not finish, so your library was put back as it was.'
              : 'The restore was not started. Nothing was changed.'}
          </div>
          {result.error && <div style={{ ...muted, marginTop: '4px' }}>{result.error}</div>}
        </>
      )}
      <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
        {result.status === 'restored' && canUndo && (
          <Button variant="outline" size="sm" onClick={onUndo}>
            Undo restore
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  )
}

function RestoreConfirm({
  preview,
  restoring,
  onRestore,
  onCancel
}: {
  preview: RestorePreview
  restoring: boolean
  onRestore: () => void
  onCancel: () => void
}): React.JSX.Element {
  const cell: React.CSSProperties = {
    fontSize: '11px',
    color: '#c0c0d8',
    padding: '2px 16px 2px 0'
  }
  return (
    <div style={panel} data-testid="restore-confirm">
      <div style={{ fontSize: '12px', color: '#e8e8f0' }}>
        {preview.createdAt
          ? `Restore the backup from ${formatWhen(preview.createdAt)}?`
          : 'Restore this backup?'}
      </div>
      {!preview.ok ? (
        <div style={{ ...muted, color: warn, marginTop: '6px' }}>
          {preview.error ?? 'This backup cannot be restored.'}
        </div>
      ) : (
        <>
          <table style={{ marginTop: '8px', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th />
                <th style={{ ...cell, color: '#9a9ab0', textAlign: 'right' }}>Backup</th>
                <th style={{ ...cell, color: '#9a9ab0', textAlign: 'right' }}>Now</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={cell}>Tracks</td>
                <td style={{ ...cell, textAlign: 'right' }}>{preview.tracks.toLocaleString()}</td>
                <td style={{ ...cell, textAlign: 'right' }}>
                  {preview.current.tracks.toLocaleString()}
                </td>
              </tr>
              <tr>
                <td style={cell}>Crates</td>
                <td style={{ ...cell, textAlign: 'right' }}>{preview.crates.toLocaleString()}</td>
                <td style={{ ...cell, textAlign: 'right' }}>
                  {preview.current.crates.toLocaleString()}
                </td>
              </tr>
            </tbody>
          </table>
          <ul style={{ ...muted, margin: '8px 0 0', paddingLeft: '16px' }}>
            <li>Your whole library is replaced with this backup.</li>
            <li>Your current library is saved first, so you can undo this.</li>
            <li>Your music files are not changed.</li>
            <li>DeepCrated restarts to finish.</li>
          </ul>
        </>
      )}
      <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
        {preview.ok && (
          <Button
            variant="outline"
            size="sm"
            disabled={restoring}
            onClick={onRestore}
            data-testid="restore-go"
          >
            {restoring ? 'Saving your library…' : 'Restore and restart'}
          </Button>
        )}
        <Button variant="outline" size="sm" disabled={restoring} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function describeLocationError(loc: BackupStatus['location']): string | null {
  if (!loc.lastError) return null
  const since = loc.lastErrorAt ? ` since ${formatWhen(loc.lastErrorAt)}` : ''
  if (loc.lastError === 'not-connected') {
    return `This folder has not been reachable${since}. Backups continue on this computer and will be copied when it is connected again.`
  }
  if (loc.lastError === 'low-space') {
    return `That drive has been too full for a copy${since}. Free up some space there and copies will catch up.`
  }
  return `Copying there did not work${since}: ${loc.lastError}`
}

function SecondLocation({
  location,
  onChanged
}: {
  location: BackupStatus['location']
  onChanged: () => void
}): React.JSX.Element {
  async function choose(): Promise<void> {
    const result = await window.api.backup.chooseLocation()
    if (result.ok) toast.success('Backups will also be copied there')
    else if (!result.cancelled)
      toast.error('Could not use that folder', { description: result.error })
    onChanged()
  }

  async function stop(): Promise<void> {
    await window.api.backup.clearLocation()
    toast.success('Stopped copying to the second location', {
      description: 'Backups already there were left in place.'
    })
    onChanged()
  }

  const error = describeLocationError(location)

  if (!location.path) {
    return (
      <div style={panel}>
        <div style={{ fontSize: '12px', color: '#c0c0d8' }}>No second location yet</div>
        <div style={{ ...muted, marginTop: '4px' }}>
          Backups on this computer protect against mistakes, not against losing the computer or its
          drive. Choose a folder on an external drive or in iCloud Drive and DeepCrated will copy
          each backup there, with your cover art.
        </div>
        <div style={{ marginTop: '10px' }}>
          <Button variant="outline" size="sm" onClick={() => void choose()}>
            Choose a folder…
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div style={panel} data-testid="second-location">
      <div style={{ fontSize: '12px', color: '#c0c0d8', wordBreak: 'break-all' }}>
        {location.path}
      </div>
      <div style={{ ...muted, marginTop: '4px' }}>
        {location.copying
          ? 'Copying…'
          : location.lastCopyAt
            ? `Last copied ${formatWhen(location.lastCopyAt)}.`
            : 'Nothing copied yet.'}{' '}
        Each backup is copied here, with your cover art.
      </div>
      {location.sameDrive && (
        <div style={{ ...muted, color: warn, marginTop: '4px' }}>
          This folder is on the same drive as your library, so it will not help if that drive fails.
          A folder on another drive is safer.
        </div>
      )}
      {error && <div style={{ ...muted, color: warn, marginTop: '4px' }}>{error}</div>}
      <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
        <Button
          variant="outline"
          size="sm"
          disabled={location.copying}
          onClick={() => void window.api.backup.copyNow().then(onChanged)}
        >
          Copy now
        </Button>
        <Button variant="outline" size="sm" onClick={() => void choose()}>
          Change folder…
        </Button>
        <Button variant="outline" size="sm" onClick={() => void stop()}>
          Stop copying here
        </Button>
      </div>
    </div>
  )
}

export function BackupSettings(): React.JSX.Element {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [preview, setPreview] = useState<RestorePreview | null>(null)
  const [restoring, setRestoring] = useState(false)

  const [missingFolders, setMissingFolders] = useState(0)

  const refresh = useCallback(() => {
    void window.api.backup.getStatus().then((next) => {
      setStatus(next)
      if (next.lastRestore?.status === 'restored') {
        void window.api.roots.missing().then((list) => setMissingFolders(list.length))
      }
    })
  }, [])

  useEffect(() => {
    refresh()
    window.api.backup.onChanged(refresh)
    return () => window.api.backup.offChanged()
  }, [refresh])

  async function toggleAuto(): Promise<void> {
    if (!status) return
    const result = await window.api.backup.setAuto(!status.autoEnabled)
    if (!result.ok) toast.error('Could not change this setting', { description: result.error })
    refresh()
  }

  async function backUpNow(): Promise<void> {
    setBusy(true)
    try {
      const outcome = await window.api.backup.create()
      if (outcome.status === 'created') toast.success('Library backed up')
      else if (outcome.status === 'skipped-low-space')
        toast.error('Not enough free disk space for a backup')
      else if (outcome.status === 'failed')
        toast.error('The backup did not finish', { description: outcome.error })
    } finally {
      setBusy(false)
      refresh()
    }
  }

  async function remove(id: string): Promise<void> {
    setConfirmDelete(null)
    const result = await window.api.backup.remove(id)
    if (result.ok) toast.success('Backup moved to the Trash')
    else toast.error('Could not delete this backup', { description: result.error })
    refresh()
  }

  async function startRestore(ref: string): Promise<void> {
    setPreview(await window.api.backup.previewRestore(ref))
  }

  async function pickFile(): Promise<void> {
    const picked = await window.api.backup.pickFile()
    if (picked) setPreview(picked)
  }

  async function restore(): Promise<void> {
    if (!preview) return
    setRestoring(true)
    const result = await window.api.backup.restore(preview.ref)
    if (!result.ok) {
      setRestoring(false)
      toast.error('The backup was not restored', { description: result.error })
      refresh()
    }
    // On success the app quits and restarts; keep the button disabled.
  }

  async function dismissNotice(): Promise<void> {
    await window.api.backup.dismissRestore()
    refresh()
  }

  const running = busy || !!status?.running
  const outcome = status?.lastOutcome ? describeOutcome(status.lastOutcome) : null
  const backups = status?.backups ?? []
  const lastRestore = status?.lastRestore ?? null
  const undoId = lastRestore?.undoBackupId ?? null
  const canUndo = !!undoId && backups.some((b) => b.id === undoId)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {lastRestore && !preview && (
        <RestoreNotice
          result={lastRestore}
          missingFolders={missingFolders}
          canUndo={canUndo}
          onUndo={() => undoId && void startRestore(undoId)}
          onClose={() => void dismissNotice()}
        />
      )}

      {preview && (
        <RestoreConfirm
          preview={preview}
          restoring={restoring}
          onRestore={() => void restore()}
          onCancel={() => setPreview(null)}
        />
      )}

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
        <SwitchButton
          checked={status?.autoEnabled ?? true}
          disabled={!status}
          labelledBy="backup-auto-label"
          testId="backup-auto-switch"
          onClick={() => void toggleAuto()}
        />
        <div>
          <div id="backup-auto-label" style={{ fontSize: '12px', color: '#c0c0d8' }}>
            Back up the library every day
          </div>
          <div style={{ ...muted, marginTop: '2px' }}>
            Once a day while DeepCrated is open. Keeps one a day for a week and one a week for four
            weeks.
          </div>
        </div>
      </div>

      {status && <SecondLocation location={status.location} onChanged={refresh} />}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <Button
          onClick={() => void backUpNow()}
          disabled={running || restoring}
          variant="outline"
          size="sm"
          data-testid="backup-now"
        >
          {running ? 'Backing up…' : 'Back up now'}
        </Button>
        <Button onClick={() => void pickFile()} disabled={restoring} variant="outline" size="sm">
          Restore from a file…
        </Button>
        <Button onClick={() => void window.api.backup.reveal()} variant="outline" size="sm">
          Show backups folder
        </Button>
      </div>

      {outcome && (
        <div style={{ ...muted, color: outcome.warn ? warn : '#9a9ab0' }}>{outcome.text}</div>
      )}

      <div>
        {backups.length === 0 ? (
          <div style={muted}>No backups yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {backups.map((b) => (
              <div
                key={b.id}
                data-testid="backup-row"
                style={{
                  ...panel,
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px'
                }}
              >
                <div>
                  <div style={{ fontSize: '12px', color: '#e8e8f0' }}>
                    {formatWhen(b.createdAt)}
                    <span style={{ color: '#9a9ab0', marginLeft: '8px', fontSize: '11px' }}>
                      {KIND_LABEL[b.kind]}
                    </span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#9a9ab0', marginTop: '2px' }}>
                    {plural(b.tracks, 'track')} · {plural(b.crates, 'crate')} ·{' '}
                    {formatBytes(b.bytes)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {confirmDelete === b.id ? (
                    <>
                      <Button variant="outline" size="sm" onClick={() => void remove(b.id)}>
                        Move to Trash
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={restoring}
                        onClick={() => void startRestore(b.id)}
                      >
                        Restore
                      </Button>
                      {b.kind === 'manual' && (
                        <Button variant="outline" size="sm" onClick={() => setConfirmDelete(b.id)}>
                          Delete
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
