import React, { useRef } from 'react'
import { useLibraryStore } from '../store/useLibraryStore'
import { usePlayerStore } from '../store/usePlayerStore'
import { Badge } from '@renderer/components/ui/badge'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { useArtworkUrl } from '../hooks/useArtworkUrl'
import { TrackRowMenu } from './TrackRowMenu'
import { StagePill } from './StagePill'
import { TagBadge } from './TagBadge'
import type { SelectModifiers } from '../lib/selection'
import { DefaultArtwork } from './DefaultArtwork'
import { solidPill } from '../lib/pill'

interface TrackRowProps {
  track: Track
  isSelected?: boolean
  // `modifiers` is optional on purpose: views that do not implement range
  // selection (crates, folders, tags) keep passing a one-argument handler
  // and are unaffected.
  onSelected?: (id: number, modifiers?: SelectModifiers) => void
  // Set when this row is rendered inside that crate's own track list — adds
  // a "Remove from crate" action to the row's "…" menu.
  crateId?: number
}

export function TrackRow({
  track,
  isSelected,
  onSelected,
  crateId
}: TrackRowProps): React.JSX.Element {
  const { activeTrackId, setActiveTrack, trackTags } = useLibraryStore()
  const { currentTrack, isPlaying, playTrack, togglePlayPause } = usePlayerStore()

  const isActive = activeTrackId === track.id
  const appliedTags = trackTags.get(track.id) ?? []
  const artworkUrl = useArtworkUrl(track.artwork_hash, 'thumb')

  const isCurrentTrack = currentTrack?.id === track.id
  const isMissing = !!track.missing


  // Radix turns a click on the checkbox into onCheckedChange, which carries
  // no mouse event — so the modifier keys are read in the capture phase on
  // the way down, before that happens. By the time the click bubbles back
  // out to the wrapper below, the selection has already been made.
  const modifiersRef = useRef<SelectModifiers>({ shift: false })

  function handlePlayToggle(e: React.MouseEvent): void {
    e.stopPropagation()
    if (isMissing || !track.filepath) return
    if (isCurrentTrack) togglePlayPause()
    else playTrack(track)
  }

  function handleRowClick(): void {
    setActiveTrack(track.id)
  }

  function handlePlayTrack(): void {
    if (isMissing || !track.filepath) return
    if (isCurrentTrack) {
      if (!isPlaying) togglePlayPause()
    } else {
      playTrack(track)
    }
  }

  function handleRowDoubleClick(e: React.MouseEvent<HTMLDivElement>): void {
    const target = e.target as HTMLElement
    if (target.closest('button, input, [role="checkbox"]')) return
    handlePlayTrack()
  }

  function handleRowKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== ' ' || e.target !== e.currentTarget) return
    e.preventDefault()
    handlePlayTrack()
  }

  // Active and selected rows keep their own border; otherwise the border is
  // transparent and turns "All tracks" blue on hover (.dc-track-row).
  const borderColor = isActive ? '#4ed58a' : isSelected ? '#1f4a33' : undefined
  const bgColor = isActive ? '#122319' : isSelected ? '#13291d' : '#1a1a26'

  return (
    <div
      data-testid={`track-row-${track.id}`}
      className="dc-track-row focus-visible:outline-2 focus-visible:outline-[#4ed58a] focus-visible:outline-offset-2"
      onClick={handleRowClick}
      onDoubleClick={handleRowDoubleClick}
      onKeyDown={handleRowKeyDown}
      role="group"
      tabIndex={0}
      aria-label={`${track.title ?? track.filename ?? 'Untitled'} by ${track.artist ?? 'Unknown artist'}; press Space or double-click to play`}
      style={{
        position: 'relative',
        padding: '6px 10px 6px 6px',
        marginBottom: '2px',
        background: bgColor,
        borderRadius: '6px',
        cursor: 'pointer',
        borderColor,
        transition: 'all 0.1s',
        display: 'flex',
        opacity: isMissing ? 0.6 : 1,
        gap: '10px',
        alignItems: 'center'
      }}
    >
      {/* Checkbox — the wrapper only stops the click reaching the row (which
          would open the inspector). It must NOT also call onSelected: the
          click bubbles up from the Checkbox, so doing both toggled the
          selection twice and left it exactly as it was. */}
      <div
        onClickCapture={(e) => {
          modifiersRef.current = { shift: e.shiftKey }
        }}
        onClick={(e) => e.stopPropagation()}
        style={{ flexShrink: 0 }}
      >
        <Checkbox
          checked={isSelected}
          onCheckedChange={() => onSelected?.(track.id, modifiersRef.current)}
          className="border-[#333] data-[state=checked]:bg-[#4ed58a] data-[state=checked]:border-[#4ed58a]"
        />
      </div>
      {/* Artwork + play overlay */}
      <div
        style={{
          width: '40px',
          height: '40px',
          borderRadius: '4px',
          flexShrink: 0,
          overflow: 'hidden',
          background: '#1e1e2a',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative'
        }}
      >
        {artworkUrl ? (
          <img
            src={artworkUrl}
            loading="lazy"
            decoding="async"
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <DefaultArtwork />
        )}

        {!isMissing && track.filepath && (
          <button
            data-testid={`track-play-${track.id}`}
            onClick={handlePlayToggle}
            title={isCurrentTrack && isPlaying ? 'Pause' : 'Play'}
            aria-label={isCurrentTrack && isPlaying ? 'Pause track' : 'Play track'}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 2,
              border: 'none',
              background: isCurrentTrack ? 'rgba(78, 213, 138, 0.9)' : 'rgba(0,0,0,0.35)',
              color: isCurrentTrack ? '#0e0e12' : '#fff',
              fontSize: '12px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              opacity: isCurrentTrack ? 1 : 0,
              transition: 'opacity 0.1s'
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
            onMouseLeave={(e) => {
              if (!isCurrentTrack) e.currentTarget.style.opacity = '0'
            }}
          >
            {isCurrentTrack && isPlaying ? '⏸' : '▶'}
          </button>
        )}
      </div>
      {/* Title + artist */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          fontSize: '13px',
          fontWeight: 500,
          color: '#e0e0f0',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          marginBottom: '2px',
        }}>
          {track.title ?? track.filename ?? 'Untitled'}
          {isMissing && (
            <span style={{
              marginLeft: '6px',
              fontSize: '9px',
              background: '#e08a8022',
              color: '#e08a80',
              border: '0.5px solid #e08a8044',
              borderRadius: '3px',
              padding: '1px 5px',
              fontWeight: 500,
            }}>
              ⚠ Missing
            </span>
          )}
        </div>
        <div style={{
          fontSize: '11px',
          color: '#9a9ab0',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}>
          {track.artist ?? 'Unknown'}
        </div>
      </div>
      {/* Badges — BPM, key, energy, genre, tags */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        flexWrap: 'nowrap',
        flexShrink: 0,
      }}>
        {track.bpm && (
          <Badge variant="outline" className="text-[10px] h-5 px-2.5 font-mono font-bold" style={solidPill('#5d9fd8')}>
            {track.bpm}
          </Badge>
        )}
        {track.key_camelot && (
          <Badge variant="outline" className="text-[10px] h-5 px-2.5 font-mono font-bold" style={solidPill('#3db88a')}>
            {track.key_camelot}
          </Badge>
        )}
        {track.energy && (
          <Badge variant="outline" style={{
            fontSize: '10px', height: '20px', padding: '0 10px',
            ...solidPill('#d4537e'), fontWeight: 700,
          }}>
            E{track.energy}
          </Badge>
        )}
        {appliedTags.slice(0, 3).map(tag => (
          <TagBadge key={tag.id} tag={tag} />
        ))}
      </div>

        {/* Stage pill — click cycles Untagged → Tagged → Crate ready → Gig
          ready and wraps. It stops the click itself, so it does not open the
          Inspector; clicking the rest of the row does. */}
      <StagePill track={track} variant="pill" />

      {/* Duration + format */}
      <div style={{
        flexShrink: 0,
        textAlign: 'right',
        minWidth: '60px',
      }}>
        {track.duration_str && (
          <div style={{ fontSize: '11px', color: '#9a9ab0', fontVariantNumeric: 'tabular-nums' }}>
            {track.duration_str}
          </div>
        )}
        {track.format && (
          <div style={{ fontSize: '9px', color: '#808096', textTransform: 'uppercase', marginTop: '1px' }}>
            {track.format}
          </div>
        )}
      </div>

      {/* ⋯ Menu */}
      <div onClick={e => e.stopPropagation()} style={{ flexShrink: 0 }}>
        <TrackRowMenu track={track} crateId={crateId} />
      </div>

    </div>
  )
}
