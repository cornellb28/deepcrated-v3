import React from 'react'

// Stop-sign red circle with a white "M": the track's file is not on disk.
// The full text is in the native tooltip (the title line and card meta line
// clip overflow, so a CSS tooltip would be cut off) and in aria-label, so a
// screen reader says more than "M". The track's ⋮ menu has "Locate file…".
// A missing row/card fades everything except this badge (.dc-missing in
// main.css), so the red stays at full strength.
const STOP_RED = '#d0021b' // white on it: about 5.5:1

export function MissingBadge({ size = 16 }: { size?: number }): React.JSX.Element {
  const label = 'Missing: file not found on disk. Use Locate file… in the track menu to find it.'
  return (
    <span
      role="img"
      className="dc-missing-badge"
      title={label}
      aria-label={label}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '50%',
        background: STOP_RED,
        color: '#ffffff',
        fontSize: `${Math.round(size * 0.6)}px`,
        fontWeight: 800,
        lineHeight: 1,
        fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif"
        // No cursor: 'help'. When the badge disappears under the pointer
        // (track relinked or removed), macOS can keep showing the "?"
        // pointer and drag it around until something sets a new cursor.
      }}
    >
      M
    </span>
  )
}
