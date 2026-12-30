import React, { useState } from 'react'
import { toast } from 'sonner'
import {
  ChevronRight,
  Plus,
  MoreVertical,
  Pencil,
  Trash2,
  UploadCloud,
  EyeOff,
  Folder,
  FolderOpen,
  ChevronLeft,
  HardDrive,
  LayoutDashboard,
  LayoutGrid,
  Music,
  Settings,
  Tags,
  type LucideIcon
} from '@renderer/components/icons'
import { useLibraryStore } from '../store/useLibraryStore'
import { DeleteCrateConfirmDialog } from './DeleteCrateConfirmDialog'
import { SeratoRunningConfirmDialog } from './SeratoRunningConfirmDialog'
import { displayColor } from '../lib/legacyColor'

// The kanban board view is gone — the status columns it showed are now
// tabs in the track tab bar (see lib/tabs.ts), built from the same boards
// rows. Boards remain the status system; only the view was removed.
type View = 'dashboard' | 'library' | 'browse' | 'tags' | 'folders' | 'crates' | 'settings'

// Collapsed-rail colors, one per section. Each passes 4.5:1 as text on the
// pill (#0e0e12) and 3:1 as an icon on its tinted square at rest.
const RAIL = {
  dashboard: '#ffd400',
  library: '#5d9fd8',
  browse: '#f2994a',
  tags: '#e46a92',
  folders: '#4cc3d9',
  crates: '#4ed58a',
  settings: '#4ed58a'
} as const

// One section in the collapsed sidebar. At rest a tinted square holding the
// icon in its section color; on hover/focus it grows into a pill in that
// color with the section name (styles: .dc-rail-item in main.css).
function RailItem({
  icon: Icon,
  label,
  color,
  active,
  onClick
}: {
  icon: LucideIcon
  label: string
  color: string
  active: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <div className="dc-rail-item" style={{ ['--rail' as string]: color }}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
      >
        <Icon size={18} strokeWidth={2.75} />
        <span className="dc-rail-label">{label}</span>
      </button>
    </div>
  )
}

interface SidebarProps {
  activeView: View
  onViewChange: (view: View) => void
  collapsed: boolean
  onToggleCollapsed: () => void
  onOpenSettings: () => void
  selectedCrateId: number | null
  onSelectCrate: (id: number | null) => void
}

interface CrateNode extends Crate {
  children: CrateNode[]
}

function buildCrateTree(crates: Crate[]): CrateNode[] {
  const byId = new Map<number, CrateNode>(crates.map((c) => [c.id, { ...c, children: [] }]))
  const roots: CrateNode[] = []
  for (const node of byId.values()) {
    const parent = node.parent_crate_id !== null ? byId.get(node.parent_crate_id) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const sortByName = (nodes: CrateNode[]): void => {
    nodes.sort((a, b) => a.name.localeCompare(b.name))
    nodes.forEach((n) => sortByName(n.children))
  }
  sortByName(roots)
  return roots
}

export function Sidebar({
  activeView,
  onViewChange,
  collapsed,
  onToggleCollapsed,
  onOpenSettings,
  selectedCrateId,
  onSelectCrate
}: SidebarProps): React.JSX.Element {
  const { tracks } = useLibraryStore()

  const navItem = (
    view: Exclude<View, 'crates' | 'settings'>,
    label: string,
    icon: LucideIcon,
    count?: number
  ): React.JSX.Element => {
    const isActive = activeView === view
    if (collapsed) {
      return (
        <RailItem
          icon={icon}
          label={label}
          color={RAIL[view]}
          active={isActive}
          onClick={() => onViewChange(view)}
        />
      )
    }
    // Expanded: the same solid pill the collapsed rail shows on hover, in
    // the section's color with its name (styles: .dc-nav-pill in main.css).
    const Icon = icon
    return (
      <button
        type="button"
        className="dc-nav-pill"
        style={{ ['--rail' as string]: RAIL[view] }}
        onClick={() => onViewChange(view)}
        aria-label={count !== undefined ? `${label}, ${count}` : label}
        aria-current={isActive ? 'page' : undefined}
      >
        <Icon size={16} strokeWidth={2.75} />
        <span className="dc-nav-pill-label">{label}</span>
        {count !== undefined && <span className="dc-nav-pill-count">{count}</span>}
      </button>
    )
  }

  const sectionLabel = (label: string): React.JSX.Element | null =>
    collapsed ? null : (
      <p
        style={{
          fontSize: '10px',
          fontWeight: 500,
          letterSpacing: '1px',
          textTransform: 'uppercase',
          color: '#808096',
          margin: '0',
          padding: '6px 12px 4px'
        }}
      >
        {label}
      </p>
    )

  return (
    <div
      style={{
        width: collapsed ? '48px' : '200px',
        flexShrink: 0,
        background: '#12121a',
        borderRight: '0.5px solid #1e1e2a',
        padding: '12px 8px',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        transition: 'width 0.15s ease',
        // Collapsed: the rail's hover pills grow past the 48px edge, so the
        // sidebar must not clip them (its content is short when collapsed).
        overflow: collapsed ? 'visible' : undefined,
        overflowY: collapsed ? 'visible' : 'auto',
        position: 'relative',
        zIndex: collapsed ? 20 : undefined
      }}
    >
      {/* Collapse toggle */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'space-between',
          padding: '4px 4px 8px'
        }}
      >
        {!collapsed && (
          <p
            style={{
              fontSize: '10px',
              fontWeight: 500,
              letterSpacing: '1px',
              textTransform: 'uppercase',
              color: '#808096',
              margin: 0
            }}
          >
            DeepCrated
          </p>
        )}
        <button
          onClick={onToggleCollapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: '2px',
            lineHeight: 1,
            display: 'flex'
          }}
        >
          {collapsed ? (
            <ChevronRight size={20} strokeWidth={3} tone="brand" />
          ) : (
            <ChevronLeft size={20} strokeWidth={3} tone="brand" />
          )}
        </button>
      </div>

      {/* ── Browse section ───────────────────────── */}
      {sectionLabel('Browse')}

      {navItem('dashboard', 'Overview', LayoutDashboard)}
      {navItem('library', 'All tracks', Music, tracks.length)}
      {navItem('browse', 'Browse all', LayoutGrid)}
      {navItem('tags', 'Tags Cloud', Tags)}
      {navItem('folders', 'Folders', HardDrive)}

      <CratesSection
        collapsed={collapsed}
        active={activeView === 'crates'}
        selectedCrateId={selectedCrateId}
        onOpen={() => onViewChange('crates')}
        onSelectCrate={(id) => {
          onViewChange('crates')
          onSelectCrate(id)
        }}
      />

      {/* Push settings to bottom */}
      <div style={{ flex: 1 }} />

      {/* Settings: the gear is green like the collapse chevron, and larger. */}
      {collapsed ? (
        <RailItem
          icon={Settings}
          label="Settings"
          color={RAIL.settings}
          active={activeView === 'settings'}
          onClick={onOpenSettings}
        />
      ) : (
        <button
          onClick={onOpenSettings}
          aria-label="Settings"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
            gap: '9px',
            width: '100%',
            padding: '7px 10px',
            background: activeView === 'settings' ? '#1a1a26' : 'none',
            border: 'none',
            borderRadius: '6px',
            color: activeView === 'settings' ? '#7fe3ab' : '#8a8aa0',
            fontSize: '13px',
            cursor: 'pointer',
            textAlign: 'left'
          }}
        >
          <Settings size={20} strokeWidth={2.5} style={{ color: RAIL.settings, flexShrink: 0 }} />
          <span>Settings</span>
        </button>
      )}
    </div>
  )
}

// ── Crates section ────────────────────────────────────────────────────────
// Nesting is via drag-and-drop only (dropping a crate row onto another one)
// — the spec allows drag OR a "move into" picker, and drag alone keeps this
// self-contained. Reuses the native-HTML5-DnD approach the old BoardView used
// for its cross-column card drag (draggable + onDragStart/onDragOver/onDrop
// state), just applied to nesting instead of board reassignment — there's
// no shared drag-and-drop library to reuse here.
function CratesSection({
  collapsed,
  active,
  selectedCrateId,
  onOpen,
  onSelectCrate
}: {
  collapsed: boolean
  active: boolean
  selectedCrateId: number | null
  onOpen: () => void
  onSelectCrate: (id: number | null) => void
}): React.JSX.Element {
  const { crates, upsertCrateLocally, patchCrateLocally, removeCrateLocally } = useLibraryStore()
  const [expanded, setExpanded] = useState(true)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [openMenuId, setOpenMenuId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Crate | null>(null)
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dropTargetId, setDropTargetId] = useState<number | null>(null)
  const [seratoConfirmOpen, setSeratoConfirmOpen] = useState(false)
  const [exportingAll, setExportingAll] = useState(false)

  const tree = buildCrateTree(crates)

  async function runExportAll(): Promise<void> {
    setExportingAll(true)
    await window.api.crates.export(crates.map((c) => c.id))
    setExportingAll(false)
    toast.info('Exporting all crates — see the jobs panel for progress')
  }

  async function handleExportAllClick(): Promise<void> {
    if (crates.length === 0) return
    const running = await window.api.crates.isSeratoRunning()
    if (running) setSeratoConfirmOpen(true)
    else void runExportAll()
  }

  async function handleCreate(): Promise<void> {
    const trimmed = newName.trim()
    setNewName('')
    setCreating(false)
    if (!trimmed) return
    const result = await window.api.crates.insert(trimmed, null, '#4ed58a')
    if (result.ok && result.id !== undefined) {
      const now = Math.floor(Date.now() / 1000)
      upsertCrateLocally({
        id: result.id,
        name: trimmed,
        color: '#4ed58a',
        parent_crate_id: null,
        created_at: now,
        updated_at: now,
        last_exported_at: null,
        track_count: 0
      })
      onSelectCrate(result.id)
    } else {
      toast.error('Could not create crate', { description: result.error })
    }
  }

  // Marking a crate private also covers every crate nested under it.
  async function handleTogglePrivate(crate: Crate): Promise<void> {
    const next = crate.stats_private !== 1
    const result = await window.api.privacy.setCratePrivate(crate.id, next)
    if (result.ok) {
      patchCrateLocally(crate.id, { stats_private: next ? 1 : 0 })
      toast.success(
        next
          ? `"${crate.name}" and its sub-crates are excluded from anonymous stats`
          : `"${crate.name}" is no longer kept private`
      )
    } else {
      toast.error('Could not change privacy', { description: result.error })
    }
  }

  async function commitRename(id: number): Promise<void> {
    const trimmed = renameValue.trim()
    setRenamingId(null)
    if (!trimmed) return
    const result = await window.api.crates.rename(id, trimmed)
    if (result.ok) patchCrateLocally(id, { name: trimmed })
    else toast.error('Could not rename crate', { description: result.error })
  }

  async function handleDelete(): Promise<void> {
    if (!deleteTarget) return
    const result = await window.api.crates.delete(deleteTarget.id)
    if (result.ok) {
      removeCrateLocally(deleteTarget.id)
      if (selectedCrateId === deleteTarget.id) onSelectCrate(null)
      toast.success(`Deleted "${deleteTarget.name}"`)
    } else {
      toast.error('Could not delete crate', { description: result.error })
    }
    setDeleteTarget(null)
  }

  async function handleDropOnto(targetId: number): Promise<void> {
    const sourceId = draggingId
    setDraggingId(null)
    setDropTargetId(null)
    if (sourceId === null || sourceId === targetId) return
    const result = await window.api.crates.moveParent(sourceId, targetId)
    if (result.ok) patchCrateLocally(sourceId, { parent_crate_id: targetId })
    else toast.error(result.error ?? 'Could not nest crate')
  }

  // Dropping onto the "Crates" header itself un-nests back to top level.
  async function handleDropToRoot(): Promise<void> {
    const sourceId = draggingId
    setDraggingId(null)
    setDropTargetId(null)
    if (sourceId === null) return
    const crate = crates.find((c) => c.id === sourceId)
    if (!crate || crate.parent_crate_id === null) return
    const result = await window.api.crates.moveParent(sourceId, null)
    if (result.ok) patchCrateLocally(sourceId, { parent_crate_id: null })
    else toast.error(result.error ?? 'Could not move crate')
  }

  function renderNode(node: CrateNode, depth: number): React.ReactNode {
    const isSelected = active && selectedCrateId === node.id
    const isRenaming = renamingId === node.id
    const isDropTarget = dropTargetId === node.id && draggingId !== node.id

    return (
      <div key={node.id}>
        <div
          draggable={!isRenaming}
          onDragStart={(e) => {
            e.stopPropagation()
            setDraggingId(node.id)
          }}
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (draggingId !== null && draggingId !== node.id) setDropTargetId(node.id)
          }}
          onDragLeave={() => setDropTargetId((id) => (id === node.id ? null : id))}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void handleDropOnto(node.id)
          }}
          onDragEnd={() => {
            setDraggingId(null)
            setDropTargetId(null)
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            width: '100%',
            padding: `5px 8px 5px ${12 + depth * 14}px`,
            background: isSelected ? '#1a1a26' : isDropTarget ? '#13291d' : 'none',
            border: isDropTarget ? '1px dashed #4ed58a' : '1px solid transparent',
            borderRadius: '6px',
            color: isSelected ? '#7fe3ab' : '#9a9ab0',
            fontSize: '12px',
            cursor: 'pointer',
            opacity: draggingId === node.id ? 0.4 : 1
          }}
          onClick={() => !isRenaming && onSelectCrate(node.id)}
          onMouseEnter={(e) => {
            if (!isSelected) e.currentTarget.style.color = '#999'
          }}
          onMouseLeave={(e) => {
            if (!isSelected) e.currentTarget.style.color = '#9a9ab0'
          }}
        >
          {/* Crate icon: an open folder when it has sub-crates (they always
              show beneath it), a closed one otherwise. Takes the crate's own
              color (brand purple by default) with a light fill so it reads
              as a solid shape at sidebar size. */}
          {node.children.length > 0 ? (
            <FolderOpen
              size={14}
              color={displayColor(node.color)}
              fill={displayColor(node.color)}
              fillOpacity={0.25}
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            />
          ) : (
            <Folder
              size={14}
              color={displayColor(node.color)}
              fill={displayColor(node.color)}
              fillOpacity={0.25}
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            />
          )}
          {isRenaming ? (
            <input
              autoFocus
              value={renameValue}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void commitRename(node.id)
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setRenamingId(null)
                }
              }}
              onBlur={() => void commitRename(node.id)}
              style={{
                flex: 1,
                minWidth: 0,
                background: '#14141c',
                border: '0.5px solid #4ed58a',
                borderRadius: '4px',
                color: '#e8e8f0',
                fontSize: '12px',
                padding: '2px 5px',
                fontFamily: 'inherit',
                outline: 'none'
              }}
            />
          ) : (
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {node.name}
            </span>
          )}
          {!isRenaming && (
            <>
              <span style={{ fontSize: '10px', color: '#808096', flexShrink: 0 }}>
                {node.track_count ?? 0}
              </span>
              <div style={{ position: 'relative', flexShrink: 0 }}>
                <button
                  data-testid={`crate-menu-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOpenMenuId((id) => (id === node.id ? null : node.id))
                  }}
                  title={`More options for ${node.name}`}
                  aria-label={`More options for ${node.name}`}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#808096',
                    cursor: 'pointer',
                    padding: '2px',
                    display: 'flex'
                  }}
                >
                  <MoreVertical size={12} />
                </button>
                {openMenuId === node.id && (
                  <CrateRowMenu
                    onRename={() => {
                      setOpenMenuId(null)
                      setRenamingId(node.id)
                      setRenameValue(node.name)
                    }}
                    onDelete={() => {
                      setOpenMenuId(null)
                      setDeleteTarget(node)
                    }}
                    isPrivate={node.stats_private === 1}
                    onTogglePrivate={() => {
                      setOpenMenuId(null)
                      void handleTogglePrivate(node)
                    }}
                    onClose={() => setOpenMenuId(null)}
                  />
                )}
              </div>
            </>
          )}
        </div>
        {node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    )
  }

  if (collapsed) {
    return (
      <RailItem icon={Folder} label="Crates" color={RAIL.crates} active={active} onClick={onOpen} />
    )
  }

  return (
    <div>
      <div
        onDragOver={(e) => {
          if (draggingId !== null) e.preventDefault()
        }}
        onDrop={(e) => {
          e.preventDefault()
          void handleDropToRoot()
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 8px 4px 12px'
        }}
      >
        <button
          onClick={() => setExpanded((v) => !v)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            background: 'none',
            border: 'none',
            color: '#808096',
            fontSize: '10px',
            fontWeight: 500,
            letterSpacing: '1px',
            textTransform: 'uppercase',
            cursor: 'pointer',
            padding: 0
          }}
        >
          <ChevronRight
            size={11}
            style={{ transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.1s' }}
          />
          Crates
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            onClick={() => void handleExportAllClick()}
            disabled={exportingAll || crates.length === 0}
            title="Export all crates to Serato"
            aria-label="Export all crates to Serato"
            style={{
              background: 'none',
              border: 'none',
              color: '#808096',
              cursor: exportingAll || crates.length === 0 ? 'default' : 'pointer',
              display: 'flex',
              opacity: exportingAll || crates.length === 0 ? 0.4 : 1
            }}
          >
            <UploadCloud size={13} />
          </button>
          <button
            onClick={() => setCreating(true)}
            title="New crate"
            aria-label="New crate"
            style={{
              background: 'none',
              border: 'none',
              color: '#808096',
              cursor: 'pointer',
              display: 'flex'
            }}
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      {expanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
          {tree.map((node) => renderNode(node, 0))}

          {creating && (
            <input
              autoFocus
              value={newName}
              placeholder="Crate name"
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleCreate()
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setCreating(false)
                  setNewName('')
                }
              }}
              onBlur={() => void handleCreate()}
              style={{
                margin: '2px 8px 2px 12px',
                background: '#14141c',
                border: '0.5px solid #4ed58a',
                borderRadius: '4px',
                color: '#e8e8f0',
                fontSize: '12px',
                padding: '4px 6px',
                fontFamily: 'inherit',
                outline: 'none'
              }}
            />
          )}
        </div>
      )}

      {deleteTarget && (
        <DeleteCrateConfirmDialog
          open
          crateName={deleteTarget.name}
          hasChildren={crates.some((c) => c.parent_crate_id === deleteTarget.id)}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      <SeratoRunningConfirmDialog
        open={seratoConfirmOpen}
        onCancel={() => setSeratoConfirmOpen(false)}
        onConfirm={() => {
          setSeratoConfirmOpen(false)
          void runExportAll()
        }}
      />
    </div>
  )
}

function CrateRowMenu({
  onRename,
  onDelete,
  isPrivate,
  onTogglePrivate,
  onClose
}: {
  onRename: () => void
  onDelete: () => void
  isPrivate: boolean
  onTogglePrivate: () => void
  onClose: () => void
}): React.JSX.Element {
  const ref = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    function handle(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', handle)
    return () => document.removeEventListener('mousedown', handle)
  }, [onClose])

  const itemStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    width: '100%',
    padding: '7px 10px',
    border: 'none',
    background: 'transparent',
    color: '#c0c0d8',
    fontSize: '11px',
    fontFamily: 'inherit',
    textAlign: 'left',
    cursor: 'pointer'
  }

  return (
    <div
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        top: '100%',
        right: 0,
        minWidth: '150px',
        background: '#1a1a26',
        border: '0.5px solid #252535',
        borderRadius: '7px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        zIndex: 300,
        overflow: 'hidden'
      }}
    >
      <button
        data-testid="crate-menu-rename"
        onClick={onRename}
        style={itemStyle}
        onMouseEnter={(e) => (e.currentTarget.style.background = '#252535')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        <Pencil size={12} />
        Rename
      </button>
      <button
        data-testid="crate-menu-private"
        onClick={onTogglePrivate}
        style={itemStyle}
        onMouseEnter={(e) => (e.currentTarget.style.background = '#252535')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        <EyeOff size={12} />
        {isPrivate ? 'Keep private ✓' : 'Keep private'}
      </button>
      <button
        data-testid="crate-menu-delete"
        onClick={onDelete}
        style={{ ...itemStyle, color: '#e08a80' }}
        onMouseEnter={(e) => (e.currentTarget.style.background = '#252535')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        <Trash2 size={12} />
        Delete
      </button>
    </div>
  )
}

export type { View }
