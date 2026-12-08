import type { NestedFolderSettings } from './types'

export const PATH_KEY_SEP = '\u001f'
export const VIRTUAL_FULL_PATH_PREFIX = '='

export const DEFAULT_SETTINGS: NestedFolderSettings = {
  enabled: true,
  delimiters: ['/', '\\'],
  customDelimiter: '',
  trimLeafPrefix: true,
  showGuideLines: true,
  showSubtreeCounts: true,
  startCollapsed: true,
  rememberExpandedState: true,
  indentPx: 16,
  sortTreeAlphabetically: false,
  mutationMode: 'auto',
  customParents: {},
  virtualFolders: [],
  expandedPaths: [],
}

export const BUILTIN_DELIMITERS: Array<{ id: string; label: string; example: string }> = [
  { id: '/', label: 'Forward slash ( / )', example: 'Pack / HUD / Bars' },
  { id: '\\', label: 'Backslash ( \\ )', example: 'Pack \\ HUD \\ Bars' },
  { id: '>', label: 'Chevron ( > or › )', example: 'Pack > HUD > Bars' },
  { id: '::', label: 'Double colon ( :: )', example: 'Pack :: HUD :: Bars' },
  { id: ' - ', label: 'Spaced dash ( - )', example: 'Pack - 01. Section' },
  { id: ' · ', label: 'Middle dot ( · )', example: 'Section · Author' },
  { id: ' | ', label: 'Spaced pipe ( | )', example: 'Pack | HUD' },
]

export function sanitizeSettings(raw: Partial<NestedFolderSettings> | null | undefined): NestedFolderSettings {
  const src = raw && typeof raw === 'object' ? raw : {}
  const delimiters = Array.isArray(src.delimiters)
    ? Array.from(new Set(src.delimiters.filter((d): d is string => typeof d === 'string' && d.length > 0 && d.length <= 16)))
    : [...DEFAULT_SETTINGS.delimiters]

  const customParents: Record<string, string> = {}
  if (src.customParents && typeof src.customParents === 'object') {
    for (const [k, v] of Object.entries(src.customParents)) {
      const key = k.trim()
      const val = typeof v === 'string' ? v.trim() : ''
      if (key && val && key.length <= 300 && val.length <= 320) {
        customParents[key] = val
      }
    }
  }

  const virtualFolders = Array.isArray(src.virtualFolders)
    ? Array.from(
        new Set(
          src.virtualFolders
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter((v) => v.length > 0 && v.length <= 300),
        ),
      )
    : []

  const expandedPaths = Array.isArray(src.expandedPaths)
    ? Array.from(
        new Set(
          src.expandedPaths
            .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 500),
        ),
      )
    : []

  const indentNum = typeof src.indentPx === 'number' && Number.isFinite(src.indentPx) ? Math.round(src.indentPx) : DEFAULT_SETTINGS.indentPx
  const mutationMode =
    src.mutationMode === 'virtual' || src.mutationMode === 'script_folder' || src.mutationMode === 'auto'
      ? src.mutationMode
      : 'auto'

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
    delimiters,
    customDelimiter: typeof src.customDelimiter === 'string' ? src.customDelimiter.slice(0, 16) : '',
    trimLeafPrefix: typeof src.trimLeafPrefix === 'boolean' ? src.trimLeafPrefix : DEFAULT_SETTINGS.trimLeafPrefix,
    showGuideLines: typeof src.showGuideLines === 'boolean' ? src.showGuideLines : DEFAULT_SETTINGS.showGuideLines,
    showSubtreeCounts: typeof src.showSubtreeCounts === 'boolean' ? src.showSubtreeCounts : DEFAULT_SETTINGS.showSubtreeCounts,
    startCollapsed: typeof src.startCollapsed === 'boolean' ? src.startCollapsed : DEFAULT_SETTINGS.startCollapsed,
    rememberExpandedState:
      typeof src.rememberExpandedState === 'boolean' ? src.rememberExpandedState : DEFAULT_SETTINGS.rememberExpandedState,
    indentPx: Math.max(10, Math.min(28, indentNum)),
    sortTreeAlphabetically:
      typeof src.sortTreeAlphabetically === 'boolean' ? src.sortTreeAlphabetically : DEFAULT_SETTINGS.sortTreeAlphabetically,
    mutationMode,
    customParents,
    virtualFolders,
    expandedPaths,
  }
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildSplitterRegex(settings: Pick<NestedFolderSettings, 'delimiters' | 'customDelimiter'>): RegExp | null {
  const weightedParts: Array<{ weight: number; pattern: string }> = []
  const active = new Set(settings.delimiters)

  const custom = settings.customDelimiter.trim()
  if (custom) {
    weightedParts.push({ weight: custom.length + 100, pattern: `\\s*${escapeRegex(custom)}\\s*` })
  }
  if (active.has('::')) {
    weightedParts.push({ weight: 20, pattern: '\\s*::\\s*' })
  }
  if (active.has(' - ')) {
    weightedParts.push({ weight: 30, pattern: '\\s+-\\s+' })
  }
  if (active.has(' | ')) {
    weightedParts.push({ weight: 30, pattern: '\\s+\\|\\s+' })
  }
  if (active.has(' · ')) {
    weightedParts.push({ weight: 15, pattern: '\\s*·\\s*' })
  }
  if (active.has('>')) {
    weightedParts.push({ weight: 10, pattern: '\\s*[>›→]\\s*' })
  }
  if (active.has('/')) {
    weightedParts.push({ weight: 10, pattern: '\\s*\\/\\s*' })
  }
  if (active.has('\\')) {
    weightedParts.push({ weight: 10, pattern: '\\s*\\\\\\s*' })
  }

  for (const d of active) {
    if (!['/', '\\', '>', '::', ' - ', ' · ', ' | '].includes(d)) {
      const trimmed = d.trim()
      if (trimmed) {
        weightedParts.push({ weight: trimmed.length + 40, pattern: `\\s*${escapeRegex(trimmed)}\\s*` })
      }
    }
  }

  if (weightedParts.length === 0) {
    return null
  }
  weightedParts.sort((a, b) => b.weight - a.weight)
  return new RegExp(`(?:${weightedParts.map((p) => p.pattern).join('|')})`, 'g')
}

export function splitRawPath(raw: string, splitter: RegExp | null): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (!splitter) return [trimmed]
  const segments = trimmed
    .split(splitter)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return segments.length > 0 ? segments : [trimmed]
}

export function splitSlashOrActivePath(raw: string, settings: NestedFolderSettings): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const splitter = buildSplitterRegex({
    delimiters: Array.from(new Set(['/', '\\', ...settings.delimiters])),
    customDelimiter: settings.customDelimiter,
  })
  return splitRawPath(trimmed, splitter)
}

export function resolveFolderSegments(rawFolder: string, settings: NestedFolderSettings): string[] {
  const trimmed = rawFolder.trim()
  if (!trimmed) return []

  const splitter = buildSplitterRegex(settings)
  const ownSegments = splitRawPath(trimmed, splitter)

  const virtualEntry = settings.customParents[trimmed]
  if (!virtualEntry) {
    return ownSegments
  }

  if (virtualEntry === '__ROOT__') {
    const leaf = ownSegments[ownSegments.length - 1] || trimmed
    return [leaf]
  }

  if (virtualEntry.startsWith(VIRTUAL_FULL_PATH_PREFIX)) {
    const explicitPath = virtualEntry.slice(VIRTUAL_FULL_PATH_PREFIX.length).trim()
    const explicitSegs = splitSlashOrActivePath(explicitPath, settings)
    return explicitSegs.length > 0 ? explicitSegs : ownSegments
  }

  const parentSegments = splitSlashOrActivePath(virtualEntry, settings)
  if (parentSegments.length === 0) {
    return ownSegments
  }

  let alreadyPrefixed = parentSegments.length <= ownSegments.length
  if (alreadyPrefixed) {
    for (let i = 0; i < parentSegments.length; i++) {
      if (parentSegments[i].toLowerCase() !== ownSegments[i].toLowerCase()) {
        alreadyPrefixed = false
        break
      }
    }
  }

  return alreadyPrefixed ? ownSegments : [...parentSegments, ...ownSegments]
}

export function toPathKey(segments: string[], depthInclusive?: number): string {
  const slice = typeof depthInclusive === 'number' ? segments.slice(0, depthInclusive + 1) : segments
  return slice.join(PATH_KEY_SEP)
}

export function fromPathKey(pathKey: string): string[] {
  if (!pathKey) return []
  return pathKey.split(PATH_KEY_SEP).filter((s) => s.length > 0)
}

export function getPrimaryJoinDelimiter(settings: NestedFolderSettings): string {
  if (settings.delimiters.includes('/')) return '/'
  if (settings.delimiters.includes('\\')) return '\\'
  if (settings.delimiters.includes('>')) return ' > '
  if (settings.delimiters.includes('::')) return '::'
  if (settings.delimiters.includes(' - ')) return ' - '
  if (settings.delimiters.includes(' · ')) return ' · '
  if (settings.delimiters.includes(' | ')) return ' | '
  if (settings.customDelimiter.trim()) return settings.customDelimiter
  return '/'
}

export function joinSegmentsForScript(segments: string[], settings: NestedFolderSettings): string {
  const clean = segments.map((s) => s.trim()).filter(Boolean)
  return clean.join(getPrimaryJoinDelimiter(settings))
}

export function segmentsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].toLowerCase() !== b[i].toLowerCase()) return false
  }
  return true
}

export function segmentsStartWith(full: string[], prefix: string[]): boolean {
  if (prefix.length === 0 || prefix.length > full.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (full[i].toLowerCase() !== prefix[i].toLowerCase()) return false
  }
  return true
}

const defaultCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function compareSegmentPaths(
  a: string[],
  b: string[],
  collator: Intl.Collator = defaultCollator,
): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const cmp = collator.compare(a[i], b[i])
    if (cmp !== 0) return cmp
  }
  return a.length - b.length
}
