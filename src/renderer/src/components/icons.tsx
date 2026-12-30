import { forwardRef } from 'react'
import type { ForwardRefExoticComponent, RefAttributes } from 'react'
import {
  Activity as LActivity,
  AlertTriangle as LAlertTriangle,
  Bell as LBell,
  Check as LCheck,
  CheckIcon as LCheckIcon,
  ChevronDown as LChevronDown,
  ChevronLeft as LChevronLeft,
  ChevronRight as LChevronRight,
  ChevronUp as LChevronUp,
  ChevronsLeft as LChevronsLeft,
  ChevronsRight as LChevronsRight,
  Copy as LCopy,
  CornerDownRight as LCornerDownRight,
  Disc3 as LDisc3,
  EyeOff as LEyeOff,
  FilePen as LFilePen,
  Folder as LFolder,
  FolderInput as LFolderInput,
  FolderMinus as LFolderMinus,
  FolderOpen as LFolderOpen,
  FolderPen as LFolderPen,
  FolderPlus as LFolderPlus,
  FolderSearch as LFolderSearch,
  FolderX as LFolderX,
  GripVertical as LGripVertical,
  HardDrive as LHardDrive,
  History as LHistory,
  Image as LImage,
  LayoutDashboard as LLayoutDashboard,
  LayoutGrid as LLayoutGrid,
  Library as LLibrary,
  LoaderCircle as LLoaderCircle,
  Lock as LLock,
  MoreVertical as LMoreVertical,
  Music as LMusic,
  PanelRightOpen as LPanelRightOpen,
  Pause as LPause,
  Pencil as LPencil,
  Play as LPlay,
  Plus as LPlus,
  RotateCw as LRotateCw,
  Search as LSearch,
  Settings as LSettings,
  Sparkles as LSparkles,
  Tag as LTag,
  Tags as LTags,
  Trash2 as LTrash2,
  UploadCloud as LUploadCloud,
  User as LUser,
  XIcon as LXIcon,
  type LucideIcon as BaseLucideIcon,
  type LucideProps
} from 'lucide-react'

// ── App icons ────────────────────────────────────────────────────────────
// Every renderer icon is imported from here, not from lucide-react, so color
// and weight are decided in one place. Each icon carries a tone by the kind
// of action it stands for; the colors themselves live in assets/main.css
// (.dc-icon--<tone>, built on the existing theme tokens).
//
//   danger   delete / remove          success  create / add / import
//   info     edit / rename / move     warning  warnings, locked, needs attention
//   brand    library / crate / music  neutral  navigation and chrome
//   inherit  takes the parent's color (play disc, checkbox tick, pills with
//            their own states, option cards with their own accent)
//
// A call site can pass `tone` to override, and an explicit `color` prop or
// inline style still wins over the tone. Disabled buttons fall back to the
// button's muted color (see main.css).
//
// Weight: strokeWidth defaults to 2.5 (lucide's default is 2) and icons at
// 12px or smaller grow by 1px so they hold up at small sizes.
// To add an icon: import it above and add one tone(...) line below.

export type IconTone = 'danger' | 'success' | 'info' | 'warning' | 'brand' | 'neutral' | 'inherit'

export type AppIconProps = Omit<LucideProps, 'ref'> & { tone?: IconTone }
export type LucideIcon = ForwardRefExoticComponent<AppIconProps & RefAttributes<SVGSVGElement>>

const STROKE_WIDTH = 2.5
const SMALL_ICON_MAX = 12

function bumpSize(size: LucideProps['size']): LucideProps['size'] {
  return typeof size === 'number' && size <= SMALL_ICON_MAX ? size + 1 : size
}

function tone(Base: BaseLucideIcon, defaultTone: IconTone): LucideIcon {
  const Toned = forwardRef<SVGSVGElement, AppIconProps>(function Toned(
    { tone: toneProp, size, strokeWidth = STROKE_WIDTH, className, ...rest },
    ref
  ) {
    const t = toneProp ?? defaultTone
    const classes = ['dc-icon', t === 'inherit' ? null : `dc-icon--${t}`, className]
      .filter(Boolean)
      .join(' ')
    return (
      <Base
        ref={ref}
        size={bumpSize(size)}
        strokeWidth={strokeWidth}
        className={classes}
        {...rest}
      />
    )
  })
  Toned.displayName = Base.displayName
  return Toned
}

// Destructive
export const Trash2 = tone(LTrash2, 'danger')
export const FolderX = tone(LFolderX, 'danger')
export const FolderMinus = tone(LFolderMinus, 'danger')

// Create / add / import
export const Plus = tone(LPlus, 'success')
export const FolderPlus = tone(LFolderPlus, 'success')
export const UploadCloud = tone(LUploadCloud, 'success')
export const Check = tone(LCheck, 'success')

// Edit / rename / move
export const Pencil = tone(LPencil, 'info')
export const FilePen = tone(LFilePen, 'info')
export const FolderPen = tone(LFolderPen, 'info')
export const FolderInput = tone(LFolderInput, 'info')
export const Image = tone(LImage, 'info')
export const RotateCw = tone(LRotateCw, 'info')
export const PanelRightOpen = tone(LPanelRightOpen, 'info')

// Warning / locked / needs attention
export const AlertTriangle = tone(LAlertTriangle, 'warning')
export const Lock = tone(LLock, 'warning')
export const Sparkles = tone(LSparkles, 'warning')

// Library / crate / music / tag
export const Library = tone(LLibrary, 'brand')
export const Disc3 = tone(LDisc3, 'brand')
export const Music = tone(LMusic, 'brand')
export const Tag = tone(LTag, 'brand')
export const User = tone(LUser, 'brand')
export const Folder = tone(LFolder, 'brand')
export const FolderOpen = tone(LFolderOpen, 'brand')
export const HardDrive = tone(LHardDrive, 'brand')

// Navigation / chrome
export const ChevronDown = tone(LChevronDown, 'neutral')
export const ChevronUp = tone(LChevronUp, 'neutral')
export const ChevronLeft = tone(LChevronLeft, 'neutral')
export const ChevronRight = tone(LChevronRight, 'neutral')
export const Search = tone(LSearch, 'neutral')
export const MoreVertical = tone(LMoreVertical, 'neutral')
export const GripVertical = tone(LGripVertical, 'neutral')
export const Bell = tone(LBell, 'neutral')
export const EyeOff = tone(LEyeOff, 'neutral')
export const XIcon = tone(LXIcon, 'neutral')
export const History = tone(LHistory, 'neutral')
export const CornerDownRight = tone(LCornerDownRight, 'neutral')
export const ChevronsLeft = tone(LChevronsLeft, 'neutral')
export const ChevronsRight = tone(LChevronsRight, 'neutral')
export const FolderSearch = tone(LFolderSearch, 'neutral')
export const Copy = tone(LCopy, 'neutral')

// Sidebar sections: colored per section by the rail (see Sidebar.tsx), so
// they take the parent's color.
export const LayoutDashboard = tone(LLayoutDashboard, 'inherit')
export const LayoutGrid = tone(LLayoutGrid, 'inherit')
export const Tags = tone(LTags, 'inherit')
export const Settings = tone(LSettings, 'inherit')

// Take the parent's color
export const Play = tone(LPlay, 'inherit')
export const Pause = tone(LPause, 'inherit')
export const Activity = tone(LActivity, 'inherit')
export const CheckIcon = tone(LCheckIcon, 'inherit')
export const LoaderCircle = tone(LLoaderCircle, 'inherit')
