import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from './ui/button'
import { SwitchButton } from './SwitchButton'
import { formatBytes } from '../lib/folderTree'

// Settings > Backup. Daily copies of the library, Back up now, and the list
// of copies on this computer. Restoring one is a later step; nothing here
// changes the library or any music file.

const muted: React.CSSProperties = { fontSize: '11px', color: '#555', lineHeight: 1.6 }

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  })
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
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
      return o.kind === 'manual'
        ? null
        : {
            text: 'Nothing has changed since the last backup, so no new copy was needed.',
            warn: false
          }
    default:
      return null
  }
}

export function BackupSettings(): React.JSX.Element {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const refresh = useCallback(() => {
    void window.api.backup.getStatus().then(setStatus)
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

  const running = busy || !!status?.running
  const outcome = status?.lastOutcome ? describeOutcome(status.lastOutcome) : null
  const backups = status?.backups ?? []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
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
            Once a day while DeepCrated is open, if anything changed. Keeps one a day for a week and
            one a week for four weeks.
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <Button
          onClick={() => void backUpNow()}
          disabled={running}
          variant="outline"
          size="sm"
          data-testid="backup-now"
        >
          {running ? 'Backing up…' : 'Back up now'}
        </Button>
        <Button onClick={() => void window.api.backup.reveal()} variant="outline" size="sm">
          Show backups folder
        </Button>
      </div>

      {outcome && (
        <div style={{ ...muted, color: outcome.warn ? '#ba7517' : '#555' }}>{outcome.text}</div>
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
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  padding: '10px 14px',
                  background: '#1a1a26',
                  border: '0.5px solid #252535',
                  borderRadius: '6px'
                }}
              >
                <div>
                  <div style={{ fontSize: '12px', color: '#e8e8f0' }}>
                    {formatWhen(b.createdAt)}
                    <span style={{ color: '#555', marginLeft: '8px', fontSize: '11px' }}>
                      {b.kind === 'manual' ? 'Manual' : 'Daily'}
                    </span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#555', marginTop: '2px' }}>
                    {plural(b.tracks, 'track')} · {plural(b.crates, 'crate')} ·{' '}
                    {formatBytes(b.bytes)}
                  </div>
                </div>
                {b.kind === 'manual' &&
                  (confirmDelete === b.id ? (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <Button variant="outline" size="sm" onClick={() => void remove(b.id)}>
                        Move to Trash
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => setConfirmDelete(b.id)}>
                      Delete
                    </Button>
                  ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
