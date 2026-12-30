import React, { useMemo } from 'react'
import { Music, Tag as TagIcon, User, type LucideIcon } from '@renderer/components/icons'
import { useLibraryStore } from '../store/useLibraryStore'
import { useBrowseStore } from '../store/useBrowseStore'
import { BROWSE_DIMENSIONS, distinctValueCount } from '../lib/browse/registry'
import type { BrowseIcon } from '../lib/browse/types'

// ── Browse all ───────────────────────────────────────────────────────────
// One card per registered dimension. Adding a dimension to lib/browse/
// registry.ts adds its card here with no change to this file (an icon, if it
// needs a new one, is one line in ICONS).

const ICONS: Record<BrowseIcon, LucideIcon> = {
  music: Music,
  tag: TagIcon,
  user: User
}

export function BrowseHubView(): React.JSX.Element {
  const tracks = useLibraryStore((s) => s.tracks)
  const trackTags = useLibraryStore((s) => s.trackTags)
  const dispatch = useBrowseStore((s) => s.dispatch)

  // Recomputed from the store, so a tag edit or an import changes the counts
  // on these cards without a refetch.
  const counts = useMemo(
    () =>
      BROWSE_DIMENSIONS.map((d) => ({
        dimension: d,
        distinct: distinctValueCount(d.values({ tracks, trackTags }))
      })),
    [tracks, trackTags]
  )

  if (tracks.length === 0) {
    return (
      <div style={centered}>
        <span style={{ fontSize: '14px', color: '#8a8a9a' }}>Your library is empty</span>
        <span style={{ fontSize: '12px', color: '#9a9ab0' }}>
          Import some music, then browse it by genre, tag or artist.
        </span>
      </div>
    )
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '24px 32px' }}>
      <h1 style={{ fontSize: '20px', fontWeight: 500, color: '#e8e8f0', margin: '0 0 6px' }}>
        Browse all
      </h1>
      <p style={{ fontSize: '12px', color: '#9a9ab0', margin: '0 0 20px' }}>
        Pick a way to explore your library.
      </p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
          gap: '12px'
        }}
      >
        {counts.map(({ dimension, distinct }, index) => {
          const Icon = ICONS[dimension.icon]
          const fill = CARD_COLORS[index % CARD_COLORS.length]
          return (
            <button
              key={dimension.id}
              type="button"
              onClick={() =>
                dispatch({
                  type: 'open',
                  location: { kind: 'dimension', dimensionId: dimension.id }
                })
              }
              aria-label={`Browse by ${dimension.label.toLowerCase()}, ${distinct} ${dimension.noun}`}
              style={{
                position: 'relative',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                alignItems: 'flex-start',
                textAlign: 'left',
                minHeight: '150px',
                padding: '18px',
                background: fill,
                border: 'none',
                borderRadius: '14px',
                color: '#0e0e12',
                fontFamily: 'inherit',
                cursor: 'pointer',
                transition: 'transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'translateY(-3px)'
                e.currentTarget.style.boxShadow = `0 10px 26px ${fill}40`
                e.currentTarget.style.filter = 'brightness(1.05)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'none'
                e.currentTarget.style.boxShadow = 'none'
                e.currentTarget.style.filter = 'none'
              }}
            >
              {/* Oversized, faded icon in the corner: decoration only. */}
              <Icon
                size={110}
                strokeWidth={2}
                aria-hidden
                style={{
                  position: 'absolute',
                  right: '-18px',
                  bottom: '-22px',
                  color: '#0e0e12',
                  opacity: 0.12,
                  transform: 'rotate(-12deg)',
                  pointerEvents: 'none'
                }}
              />
              <Icon size={22} strokeWidth={2.75} aria-hidden style={{ color: '#0e0e12' }} />
              <span style={{ fontSize: '16px', fontWeight: 700 }}>Browse by {dimension.label}</span>
              <span
                style={{
                  fontSize: '12px',
                  color: 'rgba(14, 14, 18, 0.78)',
                  lineHeight: 1.4,
                  maxWidth: '85%'
                }}
              >
                {dimension.description}
              </span>
              <span
                style={{
                  marginTop: 'auto',
                  fontSize: '11px',
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: '999px',
                  background: 'rgba(14, 14, 18, 0.14)'
                }}
              >
                {distinct.toLocaleString()}{' '}
                {distinct === 1 ? singular(dimension.noun) : dimension.noun}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

// Solid card fills, in order. Dark text on each passes 4.5:1.
const CARD_COLORS = ['#ffd400', '#4ed58a', '#5d9fd8', '#f2994a', '#e46a92', '#4cc3d9'] as const

// "genres" -> "genre". The nouns are all regular plurals; a dimension that
// needs an irregular one can add a field instead of making this cleverer.
function singular(noun: string): string {
  return noun.endsWith('s') ? noun.slice(0, -1) : noun
}

const centered: React.CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px'
}
