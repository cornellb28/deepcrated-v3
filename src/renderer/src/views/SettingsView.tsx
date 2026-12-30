import React, { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AccountProfile } from '@renderer/components/AccountProfile'
import { Button } from '@renderer/components/ui/button'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@renderer/components/ui/tabs'
import { ReconciliationModal } from '@renderer/components/ReconciliationModal'
import { SeratoImportConfirmDialog } from '@renderer/components/SeratoImportConfirmDialog'
import { StatsConsentSwitch } from '../components/StatsConsentSwitch'
import { IdentityLookupSwitch } from '../components/IdentityLookupSwitch'
import { FingerprintStatus } from '../components/FingerprintStatus'
import { FileTagSync } from '../components/FileTagSync'
import { OpenSourceNotices } from '../components/OpenSourceNotices'
import { ArtistCleanSettings } from '../components/ArtistCleanSettings'
import { useLibraryStore } from '../store/useLibraryStore'
import { FilenameTemplateEditor } from '../components/FilenameTemplateEditor'
import { describePlan } from '../lib/plan'
import { SeePlans } from '../components/SeePlans'
import { BackupSettings } from '../components/BackupSettings'
import { ChevronLeft } from '@renderer/components/icons'

// Settings as a full page rather than a modal. A modal was wrong for this:
// it capped the content at 440px with everything stacked in one scroll, and
// several of these actions (a library rescan, a Serato import) start
// long-running jobs the DJ then wants to watch — which a dialog sitting over
// the app actively gets in the way of.

interface SettingsViewProps {
  libraryRoots: LibraryRoot[]
  onRootsChanged: () => void
  // Passed down rather than fetched here so there is one source of auth truth
  // in the app (App.tsx's auth:changed subscription) instead of two that can
  // disagree. Nullable: there is no auth gate, so this page renders before
  // the stored session has finished restoring, and while signed out.
  auth: AuthState | null
  onAuthChanged: (state: AuthState) => void
  // Set when something outside (the account chip's Profile entry) wants a
  // specific tab. Wins over the remembered tab.
  requestedTab?: { tab: TabId; nonce: number } | null
  onBack: () => void
}

const SERATO_OVERRIDE_KEY = 'serato_library_override'
const SERATO_OVERWRITE_KEY = 'serato_overwrite_existing'
// Which tab was last open. Same app_settings mechanism useViewMode uses, so
// it survives a reload the same way the list/grid choice does. Exported
// because the Dashboard and empty-state "Sign in" controls write it before
// navigating here, which is how they land on Account rather than on
// whichever tab was open last.
export const SETTINGS_TAB_KEY = 'settings_tab'

type TabId = 'account' | 'plan' | 'library' | 'backup' | 'serato' | 'privacy' | 'about'
const TABS: { id: TabId; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'plan', label: 'Plan' },
  { id: 'library', label: 'Library' },
  { id: 'backup', label: 'Backup' },
  { id: 'serato', label: 'Serato' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'about', label: 'About' }
]

function isTabId(value: string | null): value is TabId {
  return (
    value === 'account' ||
    value === 'plan' ||
    value === 'library' ||
    value === 'backup' ||
    value === 'serato' ||
    value === 'privacy' ||
    value === 'about'
  )
}

const UPGRADE_URL = import.meta.env.RENDERER_VITE_UPGRADE_URL

// One spacing scale for the whole page. Every gap below is one of these
// rather than a number picked per-element, which is what keeps three tabs of
// unrelated content reading as one page.
const SPACE = {
  page: '24px 32px', // matches DashboardView, so views line up as you switch
  afterHeader: '24px',
  betweenSections: '28px',
  betweenBlocks: '16px',
  betweenItems: '8px'
} as const

// Text stops being readable long before it stops fitting, so panels are
// measured rather than full-bleed — and a settings form that stretched to a
// 2000px window would be unusable.
const MEASURE = '620px'

const sectionLabel: React.CSSProperties = {
  fontSize: '10px',
  fontWeight: 500,
  letterSpacing: '0.8px',
  textTransform: 'uppercase',
  color: '#808096',
  marginBottom: '4px'
}

// A titled block with optional supporting text. Every section on every tab
// uses one, so the vertical rhythm is the component's job rather than
// something each tab has to remember.
function Section({
  title,
  description,
  children,
  last = false
}: {
  title: string
  description?: string
  children: React.ReactNode
  last?: boolean
}): React.JSX.Element {
  return (
    <section style={{ marginBottom: last ? 0 : SPACE.betweenSections }}>
      <div style={sectionLabel}>{title}</div>
      {description && (
        <div
          style={{
            fontSize: '11px',
            color: '#9a9ab0',
            lineHeight: 1.6,
            marginBottom: SPACE.betweenBlocks,
            maxWidth: '48ch'
          }}
        >
          {description}
        </div>
      )}
      {!description && <div style={{ height: '10px' }} />}
      {children}
    </section>
  )
}

// A bordered card — used for a library root row and the signed-in account
// block, which were previously styled separately despite being the same
// thing on screen.
function Card({
  children,
  style
}: {
  children: React.ReactNode
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '12px 14px',
        background: '#1a1a26',
        border: '0.5px solid #252535',
        borderRadius: '6px',
        ...style
      }}
    >
      {children}
    </div>
  )
}

export function SettingsView({
  libraryRoots,
  onRootsChanged,
  auth,
  onAuthChanged,
  requestedTab,
  onBack
}: SettingsViewProps): React.JSX.Element {
  const [tab, setTab] = useState<TabId>(requestedTab?.tab ?? 'account')
  // Read inside the mount effect below, which must not clobber a requested tab.
  const hadRequestedTab = useRef(requestedTab != null)
  const [adding, setAdding] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const analysisProgress = useLibraryStore((s) => s.analysisProgress)
  const [refreshingPlan, setRefreshingPlan] = useState(false)
  const [reconcileOpen, setReconcileOpen] = useState(false)
  const [seratoImportPrompt, setSeratoImportPrompt] = useState<{
    folderPath: string
    seratoDir: string
  } | null>(null)
  const [seratoOverride, setSeratoOverride] = useState<string | null>(null)
  const [overwriteExisting, setOverwriteExisting] = useState(true)
  // Library folders whose path is not on this computer (moved, renamed, or
  // on a drive that is not connected).
  const [missingRoots, setMissingRoots] = useState<Set<number>>(new Set())

  useEffect(() => {
    let cancelled = false
    void window.api.roots.missing().then((list) => {
      if (!cancelled) setMissingRoots(new Set(list.map((r) => r.id)))
    })
    return () => {
      cancelled = true
    }
  }, [libraryRoots])

  async function handleFindMoved(id: number): Promise<void> {
    const result = await window.api.roots.findMoved(id)
    if (result.ok) {
      toast.success('Folder found', {
        description: `${result.found ?? 0} of ${result.tracksUpdated ?? 0} tracks are there. Your music files were not changed.`
      })
      onRootsChanged()
    } else if (!result.cancelled) {
      toast.error('Could not use that folder', { description: result.error })
    }
  }

  // On mount now, not on an `open` prop — this is a page, and it only
  // mounts when the DJ navigates to it.
  useEffect(() => {
    let cancelled = false
    Promise.all([
      window.api.settings.get(SERATO_OVERRIDE_KEY),
      window.api.settings.get(SERATO_OVERWRITE_KEY),
      window.api.settings.get(SETTINGS_TAB_KEY)
    ]).then(([override, overwrite, storedTab]) => {
      if (cancelled) return
      setSeratoOverride(override || null)
      setOverwriteExisting(overwrite !== 'false')
      if (isTabId(storedTab) && !hadRequestedTab.current) setTab(storedTab)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!requestedTab) return
    setTab(requestedTab.tab)
    void window.api.settings.set(SETTINGS_TAB_KEY, requestedTab.tab)
  }, [requestedTab])

  function selectTab(next: string): void {
    if (!isTabId(next)) return
    setTab(next)
    void window.api.settings.set(SETTINGS_TAB_KEY, next)
  }

  async function handleChooseSeratoFolder(): Promise<void> {
    const folderPath = await window.api.openFolder()
    if (!folderPath) return
    await window.api.settings.set(SERATO_OVERRIDE_KEY, folderPath)
    setSeratoOverride(folderPath)
  }

  async function handleClearSeratoFolder(): Promise<void> {
    await window.api.settings.set(SERATO_OVERRIDE_KEY, '')
    setSeratoOverride(null)
  }

  async function handleToggleOverwrite(): Promise<void> {
    const next = !overwriteExisting
    setOverwriteExisting(next)
    await window.api.settings.set(SERATO_OVERWRITE_KEY, String(next))
  }

  async function addRoot(folderPath: string, importSeratoData: boolean): Promise<void> {
    setAdding(true)
    await window.api.roots.add(folderPath, importSeratoData)
    setAdding(false)
    onRootsChanged()
  }

  async function handleAddFolder(): Promise<void> {
    const folderPath = await window.api.openFolder()
    if (!folderPath) return

    const detection = await window.api.detectSeratoForFolder(folderPath)
    if (detection.found && detection.seratoDir) {
      setSeratoImportPrompt({ folderPath, seratoDir: detection.seratoDir })
      return
    }
    await addRoot(folderPath, false)
  }

  async function handleRefreshPlan(): Promise<void> {
    setRefreshingPlan(true)
    try {
      const result = await window.api.auth.refresh()
      if (!result.ok) {
        toast.error('Could not refresh account state', { description: result.error ?? 'Try again when online.' })
        return
      }
      onAuthChanged(result.state)
      toast.success(result.state.offline ? 'Still offline' : 'Account and plan refreshed')
    } finally {
      setRefreshingPlan(false)
    }
  }

  async function handleRescan(): Promise<void> {
    if (!(await window.api.backup.confirmRescan())) return
    setRescanning(true)
    try {
      const result = await window.api.rescanLibrary()
      if (!result.ok) {
        toast.error('Rescan failed', { description: result.error })
        return
      }
      const parts: string[] = []
      if (result.imported) parts.push(`${result.imported} checked`)
      if (result.relinked) parts.push(`${result.relinked} relinked`)
      if (result.needsReview) parts.push(`${result.needsReview} to review`)
      // Deliberately worded "missing", not "removed" — nothing was deleted.
      if (result.swept) parts.push(`${result.swept} now missing`)
      if (result.skippedRoots?.length) {
        parts.push(`${result.skippedRoots.join(', ')} offline — skipped`)
      }
      toast.success(`Rescanned ${result.roots} folder${result.roots === 1 ? '' : 's'}`, {
        description: parts.length > 0 ? parts.join(' · ') : 'Nothing changed.'
      })
      onRootsChanged()
    } finally {
      setRescanning(false)
    }
  }

  async function handleRemove(id: number): Promise<void> {
    await window.api.roots.remove(id)
    onRootsChanged()
  }

  return (
    <div
      style={{
        flex: 1,
        overflowY: 'auto',
        padding: SPACE.page,
        color: '#e8e8f0',
        fontFamily: 'inherit'
      }}
    >
      {/* Header: title left, the way out on the right. No rule under it —
          the tab strip's own border sits just below and two horizontal lines
          that close together read as clutter. */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '24px',
          marginBottom: SPACE.afterHeader
        }}
      >
        <div>
          <h1 style={{ fontSize: '20px', fontWeight: 500, margin: 0 }}>Settings</h1>
          <div style={{ fontSize: '11px', color: '#9a9ab0', marginTop: '4px' }}>
            Account, library folders and Serato
          </div>
        </div>

        <Button
          onClick={onBack}
          variant="outline"
          style={{
            fontSize: '13px',
            padding: '11px 20px',
            height: 'auto',
            flexShrink: 0,
            whiteSpace: 'nowrap'
          }}
        >
          <ChevronLeft size={14} />
          Back to Dashboard
        </Button>
      </div>

      <Tabs value={tab} onValueChange={selectTab}>
        {/* The border spans the full width and the active tab sits on it,
            so the strip reads as attached to its panel rather than floating
            above it. */}
        <TabsList
          style={{
            width: '100%',
            borderBottom: '0.5px solid #1e1e2a',
            paddingBottom: '6px',
            gap: '2px'
          }}
        >
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div style={{ paddingTop: SPACE.afterHeader, maxWidth: MEASURE }}>
          {/* ── Account ─────────────────────────────────────────────── */}
          <TabsContent value="account">
            <Section
              title="Account"
              description="Sign-in is optional. The desktop library remains fully available without an account."
              last
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'flex-start' }}>
                {!auth?.configured && (
                  <div style={{ fontSize: '11px', color: '#ba7517', lineHeight: 1.5 }}>
                    Supabase is not configured. Fill in the MAIN_VITE_SUPABASE_URL and anon key settings to enable account sign-in.
                  </div>
                )}
                {auth?.offline && (
                  <div style={{ fontSize: '11px', color: '#ba7517' }}>
                    Offline — your encrypted session is kept. Plan information is not cached.
                  </div>
                )}
                {/* Account controls live only in the top bar chip; these point to it.
                    No sign-in line when the chip has no Sign in button to point at. */}
                {auth?.configured && auth.links.signIn && auth.status === 'signedOut' && (
                  <div style={{ fontSize: '11px', color: '#9a9ab0', lineHeight: 1.5 }}>
                    Not signed in. Use Sign in in the top bar to connect an account.
                  </div>
                )}
                {auth?.configured && auth.links.signIn && auth.status === 'expired' && (
                  <div style={{ fontSize: '11px', color: '#ba7517', lineHeight: 1.5 }}>
                    Your session expired. Use Sign in in the top bar to sign in again.
                  </div>
                )}
                {auth?.status === 'awaitingBrowser' && (
                  <div style={{ fontSize: '11px', color: '#9a9ab0', lineHeight: 1.5 }}>
                    Finishing sign-in in your browser. You can reopen or cancel it from the top bar.
                  </div>
                )}
                {auth?.status === 'signedIn' && auth.user && (
                  <AccountProfile
                    user={auth.user}
                    entitlement={auth.entitlement}
                    onRefreshed={onAuthChanged}
                  />
                )}
              </div>
            </Section>
          </TabsContent>

          {/* ── Plan ────────────────────────────────────────────────── */}
          <TabsContent value="plan">
            <Section
              title="Plan"
              description="Your plan is read from your own account. No desktop feature is gated by plan or sign-in — only cloud sync and mobile."
            >
              <Card>
                <div>
                  <div style={{ fontSize: '13px', color: '#e8e8f0' }}>
                    {auth?.user && auth.entitlement
                      ? describePlan(auth.entitlement).name
                      : 'Plan unavailable'}
                  </div>
                  <div style={{ fontSize: '10px', color: '#9a9ab0', marginTop: '3px' }}>
                    {auth?.user && auth.entitlement
                      ? auth.entitlement.status
                      : auth?.user
                        ? 'Sign in online to read plan'
                        : 'Sign in to view your plan'}
                  </div>
                </div>
                <Button onClick={() => void handleRefreshPlan()} disabled={refreshingPlan} variant="outline" size="sm">
                  {refreshingPlan ? 'Refreshing…' : "I've signed in / paid, refresh"}
                </Button>
              </Card>
              {!auth?.configured && (
                <div style={{ fontSize: '10px', color: '#ba7517', marginTop: '8px' }}>
                  TODO: Configure the Supabase project to read account entitlements.
                </div>
              )}
              {/* TODO: Persist an entitlement cache only after its storage and offline trust policy are approved. */}
              <SeePlans
                signedIn={auth?.status === 'signedIn'}
                onSeePlans={
                  UPGRADE_URL ? () => void window.api.openExternal(UPGRADE_URL) : undefined
                }
              />
            </Section>
          </TabsContent>

          {/* ── Library ─────────────────────────────────────────────── */}
          <TabsContent value="library">
            <Section
              title="Library folders"
              description="The folders DeepCrated watches. Each is scanned on import and kept current by the live watcher."
            >
              {libraryRoots.length === 0 ? (
                <div style={{ fontSize: '12px', color: '#808096' }}>No folders registered yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.betweenItems }}>
                  {libraryRoots.map((root) => (
                    <Card key={root.id}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '12px', color: '#c0c0d8' }}>{root.name}</div>
                        {missingRoots.has(root.id) && (
                          <div
                            data-testid="root-missing"
                            style={{ fontSize: '11px', color: '#ba7517', marginTop: '2px' }}
                          >
                            Can&apos;t find this folder. If it is on a drive, connect it. If it
                            moved, show DeepCrated where it is now.
                          </div>
                        )}
                        <div
                          style={{
                            fontSize: '10px',
                            color: '#808096',
                            marginTop: '2px',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                        >
                          {root.path}
                        </div>
                      </div>
                      {missingRoots.has(root.id) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleFindMoved(root.id)}
                        >
                          Find…
                        </Button>
                      )}
                      <button
                        onClick={() => handleRemove(root.id)}
                        title="Remove folder"
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#9a9ab0',
                          cursor: 'pointer',
                          fontSize: '13px',
                          flexShrink: 0,
                          padding: '4px'
                        }}
                      >
                        ✕
                      </button>
                    </Card>
                  ))}
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  gap: SPACE.betweenItems,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  marginTop: SPACE.betweenBlocks
                }}
              >
                <Button onClick={handleAddFolder} disabled={adding} variant="outline" size="sm">
                  {adding ? 'Adding...' : '+ Add library folder'}
                </Button>

                <Button
                  onClick={() => void handleRescan()}
                  disabled={rescanning || libraryRoots.length === 0}
                  variant="outline"
                  size="sm"
                  title="Check every library folder against what is on disk. Nothing is deleted — files that have gone are marked missing."
                >
                  {rescanning ? 'Rescanning...' : '↺ Rescan Library'}
                </Button>
              </div>

              {/* The same run the toolbar bar is showing, with the same Stop.
                  A rescan is usually started from here, so this is where a DJ
                  looks when they want it to stop — expecting them to go find
                  the toolbar is the wrong way round. */}
              {analysisProgress !== null && analysisProgress.total > 0 && (
                <div
                  style={{
                    marginTop: '12px',
                    padding: '10px 12px',
                    background: '#16161f',
                    border: '0.5px solid #252535',
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px'
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '12px', color: '#c0c0d8' }}>
                      Analyzing BPM + key — {analysisProgress.done} / {analysisProgress.total}
                    </div>
                    <div
                      style={{
                        marginTop: '6px',
                        background: '#1e1e2a',
                        borderRadius: '4px',
                        height: '3px',
                        overflow: 'hidden'
                      }}
                    >
                      <div
                        style={{
                          background: '#1d9e75',
                          height: '100%',
                          width: `${Math.round(
                            (analysisProgress.done / analysisProgress.total) * 100
                          )}%`,
                          transition: 'width 0.3s ease',
                          borderRadius: '4px'
                        }}
                      />
                    </div>
                  </div>
                  <Button
                    onClick={() => void window.api.stopAnalysis()}
                    variant="outline"
                    size="sm"
                    title="Stop analyzing — tracks already done are kept, the rest stay queued"
                    style={{ flexShrink: 0 }}
                  >
                    Stop
                  </Button>
                </div>
              )}
            </Section>

            <Section
              title="Filename template"
              description="What a renamed file is called. Used by the rename actions in the Folders view — nothing is renamed until you ask for it."
            >
              <FilenameTemplateEditor />
            </Section>

            <Section
              title="Artist names"
              description="Tidy artist names as tracks are imported, so one artist is spelled one way. Your original spelling is always kept."
            >
              <ArtistCleanSettings />
            </Section>

            <Section
              title="Pending changes"
              description="Files the watcher saw appear, move or vanish while the app was running, waiting on your review."
              last
            >
              <Button variant="outline" size="sm" onClick={() => setReconcileOpen(true)}>
                Review pending changes
              </Button>
            </Section>
          </TabsContent>

          {/* ── Serato ──────────────────────────────────────────────── */}
          <TabsContent value="serato">
            <Section
              title="Tags in your files"
              description="Serato shows only what is in the audio file. Check lists the files whose tags differ from DeepCrated, read the way Serato reads them, and writes the ones you approve. Vibe, venue and custom tags — and label and remixer on M4A and WAV, which Serato does not read — go into Grouping."
            >
              <FileTagSync />
            </Section>

            <Section
              title="Serato library"
              description="Where .crate files are written. Leave it on the default unless your Serato library lives somewhere unusual."
            >
              <div style={{ fontSize: '11px', color: '#c0c0d8', marginBottom: '4px' }}>
                {seratoOverride ?? 'Default'}
              </div>
              {!seratoOverride && (
                <div style={{ fontSize: '10px', color: '#808096', marginBottom: SPACE.betweenBlocks }}>
                  ~/Music/_Serato_, or the volume root for tracks on another drive
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  gap: SPACE.betweenItems,
                  marginTop: seratoOverride ? SPACE.betweenBlocks : 0
                }}
              >
                <Button onClick={() => void handleChooseSeratoFolder()} variant="outline" size="sm">
                  Choose folder…
                </Button>
                {seratoOverride && (
                  <Button
                    onClick={() => void handleClearSeratoFolder()}
                    variant="ghost"
                    size="sm"
                    style={{ color: '#9a9ab0' }}
                  >
                    Reset to default
                  </Button>
                )}
              </div>
            </Section>

            <Section
              title="Export"
              description="What happens when a crate you export already exists in Serato."
              last
            >
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  fontSize: '12px',
                  color: '#c0c0d8',
                  cursor: 'pointer'
                }}
              >
                <div
                  onClick={() => void handleToggleOverwrite()}
                  style={{
                    width: '30px',
                    height: '17px',
                    borderRadius: '10px',
                    background: overwriteExisting ? '#4ed58a' : '#252535',
                    position: 'relative',
                    flexShrink: 0,
                    transition: 'background 0.15s'
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      top: '2px',
                      left: overwriteExisting ? '15px' : '2px',
                      width: '13px',
                      height: '13px',
                      borderRadius: '50%',
                      background: '#fff',
                      transition: 'left 0.15s'
                    }}
                  />
                </div>
                Overwrite existing crate of the same name
              </label>
            </Section>
          </TabsContent>

          {/* ── Backup ──────────────────────────────────────────────── */}
          <TabsContent value="backup">
            <Section
              title="Backups"
              description="Copies of your library: tags, crates, energy ratings, play history and library settings. Your music files are not included, so keep your own copy of those. Backups list your track names and folder paths, so keep them somewhere private."
              last
            >
              <BackupSettings />
            </Section>
          </TabsContent>

          {/* ── Privacy ─────────────────────────────────────────────── */}
          <TabsContent value="privacy">
            <Section
              title="Anonymous stats"
              description="Off unless you turn it on. Separate from your account: nothing shared is tied to who you are. You can also mark any track or crate Keep private."
            >
              <StatsConsentSwitch />
            </Section>

            <Section
              title="Track identification"
              description="DeepCrated reads ID tags and makes an audio fingerprint on your computer to recognize the same song across files. Nothing leaves your device unless you turn on the option below."
              last
            >
              <FingerprintStatus />
              <IdentityLookupSwitch />
            </Section>
          </TabsContent>

          {/* ── About ───────────────────────────────────────────────── */}
          <TabsContent value="about">
            <Section
              title="Open-source notices"
              description="DeepCrated ships these components with the app, under their own licences."
              last
            >
              <OpenSourceNotices />
            </Section>
          </TabsContent>
        </div>
      </Tabs>

      <ReconciliationModal open={reconcileOpen} onClose={() => setReconcileOpen(false)} />
      <SeratoImportConfirmDialog
        open={seratoImportPrompt !== null}
        seratoDir={seratoImportPrompt?.seratoDir ?? ''}
        onCancel={() => setSeratoImportPrompt(null)}
        onConfirm={(importSeratoData) => {
          const folderPath = seratoImportPrompt?.folderPath
          setSeratoImportPrompt(null)
          if (folderPath) void addRoot(folderPath, importSeratoData)
        }}
      />
    </div>
  )
}
