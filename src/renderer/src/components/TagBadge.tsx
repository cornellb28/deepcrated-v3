// ── Clickable tag badge ───────────────────────────────────────────────────
// Every tag a DJ sees on a track is a way into the Tags page. Clicking one
// opens it as a filter; from there more tags stack on top to narrow further.
//
// The navigation goes through the store's pendingTagNav signal rather than a
// prop, because TrackRow and TrackCard are rendered by six different views
// and none of them has any business knowing about the Tags page. Same shape
// as pendingFolderNav, which exists for exactly this reason.

import React from 'react'
import { useLibraryStore } from '../store/useLibraryStore'
import { displayColor } from '../lib/legacyColor'
import { solidPill } from '../lib/pill'

type TagBadgeSize = 'xs' | 'sm'

export function TagBadge({
  tag,
  size = 'sm',
  title
}: {
  tag: Tag
  size?: TagBadgeSize
  title?: string
}): React.JSX.Element {
  const setPendingTagNav = useLibraryStore((s) => s.setPendingTagNav)

  const xs = size === 'xs'

  return (
    <button
      type="button"
      title={title ?? `Show every track tagged "${tag.value}"`}
      onClick={(e) => {
        // The row plays the track and opens the Inspector on click; the card
        // does the same. Neither should fire because someone followed a tag.
        e.stopPropagation()
        e.preventDefault()
        setPendingTagNav(tag)
      }}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        // Pill shape shared by every badge: fully rounded, roomy sides.
        fontSize: xs ? '9.5px' : '10.5px',
        fontWeight: 700,
        lineHeight: xs ? '15px' : '20px',
        height: xs ? '17px' : '22px',
        padding: xs ? '0 8px' : '0 10px',
        borderRadius: '999px',
        ...solidPill(displayColor(tag.color)),
        borderWidth: '1px',
        borderStyle: 'solid',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        maxWidth: xs ? '90px' : '140px',
        cursor: 'pointer',
        fontFamily: 'inherit',
        flexShrink: 0,
        transition: 'filter 0.12s ease'
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.filter = 'brightness(1.12)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.filter = 'none'
      }}
    >
      {tag.value}
    </button>
  )
}
