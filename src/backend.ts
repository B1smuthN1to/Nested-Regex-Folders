import {
  DEFAULT_SETTINGS,
  VIRTUAL_FULL_PATH_PREFIX,
  buildSplitterRegex,
  fromPathKey,
  joinSegmentsForScript,
  resolveFolderSegments,
  sanitizeSettings,
  segmentsEqual,
  segmentsStartWith,
  splitRawPath,
  splitSlashOrActivePath,
  toPathKey,
} from './tree'
import type {
  BackendToFrontendMessage,
  FrontendToBackendMessage,
  NestedFolderSettings,
  PermissionStatus,
  RegexScriptSummary,
  RegexTabInfo,
} from './types'

declare const spindle: import('lumiverse-spindle-types').SpindleAPI

const SETTINGS_FILE = 'settings.json'
const activeUsers = new Set<string>()
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const userMutationQueues = new Map<string, Promise<void>>()

function enqueueUserMutation<T>(userId: string | undefined, task: () => Promise<T>): Promise<T> {
  const key = userId ?? '__default__'
  const prev = userMutationQueues.get(key) ?? Promise.resolve()
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const nextChain = prev.then(() => gate)
  userMutationQueues.set(key, nextChain)

  return prev.then(task).finally(() => {
    release()
    if (userMutationQueues.get(key) === nextChain) {
      userMutationQueues.delete(key)
    }
  })
}

let isOperatorScoped = false
let regexEventsUnsub: Array<() => void> = []

type UpdateUserIdMode = 'unknown' | 'arg3_string' | 'arg3_options' | 'input_field' | 'unsupported'
let detectedUpdateMode: UpdateUserIdMode = 'unknown'

class OperatorUpdateUnsupportedError extends Error {
  constructor() {
    super('Host regex_scripts.update does not forward userId for operator-scoped extensions')
    this.name = 'OperatorUpdateUnsupportedError'
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message
  }
  return String(err ?? '')
}

function isUserIdRequiredError(err: unknown): boolean {
  return /userId is required/i.test(formatErrorMessage(err))
}

function normalizeUserId(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const id = raw.trim()
    activeUsers.add(id)
    isOperatorScoped = true
    return id
  }
  if (raw && typeof raw === 'object' && 'userId' in raw && typeof raw.userId === 'string') {
    const id = raw.userId.trim()
    if (id.length > 0) {
      activeUsers.add(id)
      isOperatorScoped = true
      return id
    }
  }
  return undefined
}

function normalizeSessionId(rawSecondArg: unknown, rawThirdArg: unknown): string | undefined {
  if (typeof rawThirdArg === 'string' && rawThirdArg.trim().length > 0) {
    return rawThirdArg.trim()
  }
  if (
    rawThirdArg &&
    typeof rawThirdArg === 'object' &&
    'frontendSessionId' in rawThirdArg &&
    typeof rawThirdArg.frontendSessionId === 'string'
  ) {
    const s = rawThirdArg.frontendSessionId.trim()
    if (s.length > 0) return s
  }
  if (
    rawSecondArg &&
    typeof rawSecondArg === 'object' &&
    'frontendSessionId' in rawSecondArg &&
    typeof rawSecondArg.frontendSessionId === 'string'
  ) {
    const s = rawSecondArg.frontendSessionId.trim()
    if (s.length > 0) return s
  }
  return undefined
}

function resolveEffectiveUserId(raw?: unknown): string | undefined {
  const direct = normalizeUserId(raw)
  if (direct) return direct
  if (activeUsers.size === 1) {
    return Array.from(activeUsers)[0]
  }
  return undefined
}

function getPermissions(): PermissionStatus {
  const regexRead = Boolean(spindle.permissions.has('regex_scripts'))
  const regexUnrestricted = regexRead && Boolean(spindle.permissions.has('regex_scripts_unrestricted'))
  const uiPanels = Boolean(spindle.permissions.has('ui_panels'))
  return { uiPanels, regexRead, regexUnrestricted }
}

type SessionAwareSendFn = (
  payload: unknown,
  userId?: string,
  options?: { frontendSessionId?: string },
) => void

function readHostCapability(name: string): number {
  const spindleRecord = spindle as unknown as {
    host?: { capabilities?: Record<string, number | undefined> }
  }
  return Number(spindleRecord.host?.capabilities?.[name] ?? 0)
}

function sendToClient(
  message: BackendToFrontendMessage,
  rawUserId?: string,
  frontendSessionId?: string,
) {
  const userId = resolveEffectiveUserId(rawUserId)
  if (isOperatorScoped && !userId) {
    return
  }

  const supportsSessionRouting =
    Boolean(frontendSessionId) && readHostCapability('frontend-session-routing-v1') >= 1

  // Session-targeted 3rd parameter is feature-detected via frontend-session-routing-v1.
  const sendFn = spindle.sendToFrontend as unknown as SessionAwareSendFn

  try {
    if (supportsSessionRouting && frontendSessionId && userId) {
      sendFn(message, userId, { frontendSessionId })
      return
    }
  } catch {}

  try {
    if (userId) {
      spindle.sendToFrontend(message, userId)
    } else {
      spindle.sendToFrontend(message)
    }
  } catch (err: unknown) {
    if (isUserIdRequiredError(err)) {
      isOperatorScoped = true
    }
  }
}

type ToastDispatchFn = (message: string, options?: Record<string, unknown>) => void

function showToast(
  level: 'success' | 'info' | 'warning' | 'error',
  message: string,
  rawUserId?: string,
  title?: string,
) {
  const userId = resolveEffectiveUserId(rawUserId)
  if (isOperatorScoped && !userId) {
    return
  }
  const opts: Record<string, unknown> = {}
  if (title) opts.title = title
  if (userId) opts.userId = userId
  try {
    // Forward optional userId for operator-scoped hosts alongside standard ToastOptions.
    const toastFn = spindle.toast[level] as unknown as ToastDispatchFn
    toastFn(message, Object.keys(opts).length > 0 ? opts : undefined)
  } catch {}
}

async function loadSettings(rawUserId?: string): Promise<NestedFolderSettings> {
  const userId = resolveEffectiveUserId(rawUserId)
  if (!isOperatorScoped || userId) {
    try {
      const raw = await spindle.userStorage.getJson<Partial<NestedFolderSettings>>(
        SETTINGS_FILE,
        userId ? { fallback: DEFAULT_SETTINGS, userId } : { fallback: DEFAULT_SETTINGS },
      )
      return sanitizeSettings(raw)
    } catch (err) {
      if (isUserIdRequiredError(err)) {
        isOperatorScoped = true
      }
    }
  }

  try {
    const key = userId ? `users/${userId}/${SETTINGS_FILE}` : SETTINGS_FILE
    const raw = await spindle.storage.getJson<Partial<NestedFolderSettings>>(key, {
      fallback: DEFAULT_SETTINGS,
    })
    return sanitizeSettings(raw)
  } catch {
    return sanitizeSettings(DEFAULT_SETTINGS)
  }
}

async function saveSettings(
  settings: NestedFolderSettings,
  rawUserId?: string,
): Promise<NestedFolderSettings> {
  const userId = resolveEffectiveUserId(rawUserId)
  const clean = sanitizeSettings(settings)

  let savedToUserStorage = false
  if (!isOperatorScoped || userId) {
    try {
      await spindle.userStorage.setJson(
        SETTINGS_FILE,
        clean,
        userId ? { indent: 2, userId } : { indent: 2 },
      )
      savedToUserStorage = true
    } catch (err) {
      if (isUserIdRequiredError(err)) {
        isOperatorScoped = true
      }
    }
  }

  if (!savedToUserStorage) {
    const key = userId ? `users/${userId}/${SETTINGS_FILE}` : SETTINGS_FILE
    await spindle.storage.setJson(key, clean, { indent: 2 })
  }

  return clean
}

async function discoverRegexTab(rawUserId?: string): Promise<RegexTabInfo | null> {
  const userId = resolveEffectiveUserId(rawUserId)
  try {
    const tabs = await spindle.ui.getDrawerTabs(userId ? { userId } : undefined)
    interface DrawerTabEntry {
      id: string
      tabName: string
      shortName: string
      source?: string
    }
    const tabList = tabs as DrawerTabEntry[]
    const match =
      tabList.find(
        (t: DrawerTabEntry) =>
          t.source === 'builtin' &&
          (/\bregex\b/i.test(t.id) || /\bregex\b/i.test(t.tabName) || /\bregex\b/i.test(t.shortName)),
      ) ??
      tabList.find((t: DrawerTabEntry) => /^regex[-_]?scripts?$|^regex$/i.test(t.id))
    if (!match) return null
    return {
      id: match.id,
      tabName: match.tabName,
      shortName: match.shortName,
    }
  } catch {
    return null
  }
}

async function loadAllScripts(rawUserId?: string): Promise<RegexScriptSummary[]> {
  if (!spindle.permissions.has('regex_scripts')) {
    return []
  }

  const userId = resolveEffectiveUserId(rawUserId)
  if (isOperatorScoped && !userId) {
    return []
  }

  const summaries: RegexScriptSummary[] = []
  let offset = 0
  const limit = 200
  const maxRows = 10000

  interface RawRegexScriptRow {
    id: string
    name?: string
    folder?: unknown
    disabled?: unknown
    scope: 'global' | 'character' | 'chat'
    scope_id?: string | null
    target?: unknown
    sort_order?: unknown
    can_mutate?: unknown
    preset_id?: string | null
    folder_version?: string | null
  }
  type LegacyOperatorListFn = (
    options: { limit: number; offset: number },
    userId: string,
  ) => Promise<{ data: RawRegexScriptRow[]; total: number }>

  while (offset < maxRows) {
    let page: { data: RawRegexScriptRow[]; total: number }
    try {
      page = (await spindle.regex_scripts.list({
        limit,
        offset,
        ...(userId ? { userId } : {}),
      })) as { data: RawRegexScriptRow[]; total: number }
    } catch (err: unknown) {
      if (isUserIdRequiredError(err)) {
        isOperatorScoped = true
        if (userId) {
          // Fallback for older operator-scoped host builds taking userId as arg 2.
          const legacyList = spindle.regex_scripts.list as unknown as LegacyOperatorListFn
          page = await legacyList({ limit, offset }, userId)
        } else {
          return []
        }
      } else {
        throw err
      }
    }

    const rows = Array.isArray(page?.data) ? page.data : []
    for (const row of rows) {
      summaries.push({
        id: row.id,
        name: row.name || 'Untitled Script',
        folder: typeof row.folder === 'string' ? row.folder : '',
        disabled: Boolean(row.disabled),
        scope: row.scope,
        scope_id: row.scope_id ?? null,
        target: Array.isArray(row.target) ? row.target.join(', ') : String(row.target || ''),
        sort_order: typeof row.sort_order === 'number' ? row.sort_order : 0,
        can_mutate: Boolean(row.can_mutate),
        preset_id: row.preset_id ?? null,
        folder_version: row.folder_version ?? null,
      })
    }
    const total = typeof page?.total === 'number' ? page.total : summaries.length
    offset += rows.length
    if (rows.length === 0 || offset >= total) {
      break
    }
  }
  return summaries
}

async function updateRegexScript(
  scriptId: string,
  patch: Record<string, unknown>,
  rawUserId?: string,
): Promise<void> {
  const userId = resolveEffectiveUserId(rawUserId)
  const updateFn = spindle.regex_scripts.update as unknown as (...args: unknown[]) => Promise<unknown>

  if (!userId) {
    if (isOperatorScoped) {
      throw new OperatorUpdateUnsupportedError()
    }
    try {
      await updateFn(scriptId, patch)
      return
    } catch (err) {
      if (isUserIdRequiredError(err)) {
        isOperatorScoped = true
        throw new OperatorUpdateUnsupportedError()
      }
      throw err
    }
  }

  if (detectedUpdateMode === 'arg3_string') {
    await updateFn(scriptId, patch, userId)
    return
  }
  if (detectedUpdateMode === 'arg3_options') {
    await updateFn(scriptId, patch, { userId })
    return
  }
  if (detectedUpdateMode === 'input_field') {
    await updateFn(scriptId, { ...patch, userId })
    return
  }
  if (detectedUpdateMode === 'unsupported') {
    throw new OperatorUpdateUnsupportedError()
  }

  try {
    await updateFn(scriptId, patch, userId)
    detectedUpdateMode = 'arg3_string'
    return
  } catch (err1) {
    if (!isUserIdRequiredError(err1)) throw err1
  }

  try {
    await updateFn(scriptId, patch, { userId })
    detectedUpdateMode = 'arg3_options'
    return
  } catch (err2) {
    if (!isUserIdRequiredError(err2)) throw err2
  }

  try {
    await updateFn(scriptId, { ...patch, userId })
    detectedUpdateMode = 'input_field'
    return
  } catch (err3: unknown) {
    const msg3 = formatErrorMessage(err3)
    if (
      !isUserIdRequiredError(err3) &&
      !/unknown|invalid|unrecognized|unexpected.*userId/i.test(msg3)
    ) {
      throw err3
    }
  }

  detectedUpdateMode = 'unsupported'
  throw new OperatorUpdateUnsupportedError()
}

async function sendSnapshot(rawUserId?: string, frontendSessionId?: string) {
  const userId = resolveEffectiveUserId(rawUserId)
  if (isOperatorScoped && !userId) {
    return
  }

  const [settings, regexTab, scripts] = await Promise.all([
    loadSettings(userId),
    discoverRegexTab(userId),
    loadAllScripts(userId).catch((err: unknown) => {
      spindle.log.warn(`Failed to read regex scripts: ${formatErrorMessage(err)}`)
      return [] as RegexScriptSummary[]
    }),
  ])

  sendToClient(
    {
      type: 'state_snapshot',
      settings,
      permissions: getPermissions(),
      regexTab,
      scripts,
    },
    userId,
    frontendSessionId,
  )
}

function scheduleBroadcastRefresh(specificUserId?: string) {
  const targets: Array<string | undefined> = specificUserId
    ? [specificUserId]
    : activeUsers.size > 0
      ? Array.from(activeUsers)
      : isOperatorScoped
        ? []
        : [undefined]

  for (const userId of targets) {
    const timerKey = userId ?? '__default__'
    clearTimeout(refreshTimers.get(timerKey))
    refreshTimers.set(
      timerKey,
      setTimeout(() => {
        refreshTimers.delete(timerKey)
        void sendSnapshot(userId)
      }, 140),
    )
  }
}

function syncRegexSubscriptions() {
  for (const unsub of regexEventsUnsub) {
    try {
      unsub()
    } catch {}
  }
  regexEventsUnsub = []

  if (!spindle.permissions.has('regex_scripts')) {
    return
  }

  type ScopedEventSubscribeFn = (
    event: string,
    handler: (payload: unknown, rawEventUserId?: unknown) => void,
  ) => () => void
  // Operator-scoped runtime passes optional event userId as the 2nd callback argument.
  const subscribeEvent = spindle.on as unknown as ScopedEventSubscribeFn

  regexEventsUnsub.push(
    subscribeEvent('REGEX_SCRIPT_CHANGED', (_payload: unknown, rawEventUserId?: unknown) => {
      const eventUserId = normalizeUserId(rawEventUserId)
      scheduleBroadcastRefresh(eventUserId)
    }),
  )
  regexEventsUnsub.push(
    subscribeEvent('REGEX_SCRIPT_DELETED', (_payload: unknown, rawEventUserId?: unknown) => {
      const eventUserId = normalizeUserId(rawEventUserId)
      scheduleBroadcastRefresh(eventUserId)
    }),
  )
}


function expandAncestorsInSettings(settings: NestedFolderSettings, segments: string[]) {
  if (segments.length <= 1) return
  const expanded = new Set(settings.expandedPaths)
  for (let i = 0; i < segments.length - 1; i++) {
    expanded.add(toPathKey(segments, i))
  }
  settings.expandedPaths = Array.from(expanded)
}

function deduplicateVirtualFolders(settings: NestedFolderSettings) {
  const unique: string[] = []
  const seenSegs: string[][] = []
  for (const vf of settings.virtualFolders) {
    const segs = splitSlashOrActivePath(vf, settings)
    if (segs.length === 0) continue
    if (seenSegs.some((existing) => segmentsEqual(existing, segs))) continue
    seenSegs.push(segs)
    unique.push(joinSegmentsForScript(segs, settings))
  }
  settings.virtualFolders = unique
}

function moveVirtualFolderEntries(
  settings: NestedFolderSettings,
  virtualRawTargets: string[],
  targetSegs: string[],
): number {
  if (virtualRawTargets.length === 0) return 0
  let moved = 0
  for (const rawTarget of virtualRawTargets) {
    const oldSegs = splitSlashOrActivePath(rawTarget, settings)
    if (oldSegs.length === 0) continue
    const leafName = oldSegs[oldSegs.length - 1]
    const nextSegs = [...targetSegs, leafName]

    let matchedAny = false
    settings.virtualFolders = settings.virtualFolders.map((vf) => {
      const vfSegs = splitSlashOrActivePath(vf, settings)
      if (segmentsStartWith(vfSegs, oldSegs)) {
        matchedAny = true
        return joinSegmentsForScript([...nextSegs, ...vfSegs.slice(oldSegs.length)], settings)
      }
      return vf
    })

    if (matchedAny) {
      moved++
      delete settings.customParents[rawTarget]
      settings.expandedPaths = Array.from(
        new Set(
          settings.expandedPaths.map((ek) => {
            const ekSegs = fromPathKey(ek)
            if (segmentsStartWith(ekSegs, oldSegs)) {
              return toPathKey([...nextSegs, ...ekSegs.slice(oldSegs.length)])
            }
            return ek
          }),
        ),
      )
    }
  }
  deduplicateVirtualFolders(settings)
  if (targetSegs.length > 0) {
    const expanded = new Set(settings.expandedPaths)
    for (let i = 0; i < targetSegs.length; i++) {
      expanded.add(toPathKey(targetSegs, i))
    }
    settings.expandedPaths = Array.from(expanded)
  }
  return moved
}

function applyVirtualMoveToFolderMap(
  settings: NestedFolderSettings,
  rawFolders: string[],
  targetSegs: string[],
) {
  const splitter = buildSplitterRegex(settings)
  for (const rawFolder of rawFolders) {
    const ownSegs = splitRawPath(rawFolder, splitter)
    const currentResolved = resolveFolderSegments(rawFolder, settings)
    const leafName = currentResolved[currentResolved.length - 1] || ownSegs[ownSegs.length - 1] || rawFolder

    if (targetSegs.length === 0) {
      if (ownSegs.length > 1) {
        if (leafName === (ownSegs[ownSegs.length - 1] || rawFolder)) {
          settings.customParents[rawFolder] = '__ROOT__'
        } else {
          settings.customParents[rawFolder] = `${VIRTUAL_FULL_PATH_PREFIX}${leafName}`
        }
      } else if (leafName === rawFolder) {
        delete settings.customParents[rawFolder]
      } else {
        settings.customParents[rawFolder] = `${VIRTUAL_FULL_PATH_PREFIX}${leafName}`
      }
    } else {
      const desiredSegs = [...targetSegs, leafName]
      if (segmentsEqual(ownSegs, desiredSegs)) {
        delete settings.customParents[rawFolder]
      } else if (ownSegs.length <= 1 && leafName === (ownSegs[0] || rawFolder)) {
        settings.customParents[rawFolder] = joinSegmentsForScript(targetSegs, settings)
      } else {
        settings.customParents[rawFolder] = `${VIRTUAL_FULL_PATH_PREFIX}${joinSegmentsForScript(
          desiredSegs,
          settings,
        )}`
      }
    }
  }

  if (targetSegs.length > 0) {
    const expanded = new Set(settings.expandedPaths)
    for (let i = 0; i < targetSegs.length; i++) {
      expanded.add(toPathKey(targetSegs, i))
    }
    settings.expandedPaths = Array.from(expanded)
  }
}

type FrontendMessageSubscribeFn = (
  handler: (
    payload: FrontendToBackendMessage,
    rawUserId?: unknown,
    rawSessionId?: unknown,
  ) => Promise<void>,
) => () => void
// Hosts with frontend-session-routing-v1 pass frontendSessionId as the 3rd callback argument.
const subscribeFrontendMessages = spindle.onFrontendMessage as unknown as FrontendMessageSubscribeFn

subscribeFrontendMessages(
  async (payload: FrontendToBackendMessage, rawUserId?: unknown, rawSessionId?: unknown) => {
    const userId = resolveEffectiveUserId(rawUserId)
    const frontendSessionId = normalizeSessionId(rawUserId, rawSessionId)
    if (!payload || typeof payload !== 'object') return

    try {
      switch (payload.type) {
        case 'init':
        case 'refresh': {
          await sendSnapshot(userId, frontendSessionId)
          return
        }

        case 'update_settings': {
          await enqueueUserMutation(userId, async () => {
            const current = await loadSettings(userId)
            const merged = sanitizeSettings({ ...current, ...(payload.patch || {}) })
            const saved = await saveSettings(merged, userId)
            sendToClient({ type: 'settings_updated', settings: saved }, userId, frontendSessionId)
          })
          return
        }

        case 'create_subfolder': {
          await enqueueUserMutation(userId, async () => {
            const settings = await loadSettings(userId)
            const segs = splitSlashOrActivePath(payload.folderPath || '', settings)
            if (segs.length === 0) return
            const alreadyExists = settings.virtualFolders.some((vf) =>
              segmentsEqual(splitSlashOrActivePath(vf, settings), segs),
            )
            if (!alreadyExists) {
              settings.virtualFolders.push(joinSegmentsForScript(segs, settings))
            }
            deduplicateVirtualFolders(settings)
            const expanded = new Set(settings.expandedPaths)
            for (let i = 0; i < segs.length; i++) {
              expanded.add(toPathKey(segs, i))
            }
            settings.expandedPaths = Array.from(expanded)
            await saveSettings(settings, userId)
            showToast('success', `Created folder "${segs.join(' / ')}"`, userId)
            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }

        case 'delete_virtual_folder': {
          await enqueueUserMutation(userId, async () => {
            const settings = await loadSettings(userId)
            const targetSegs = splitSlashOrActivePath(payload.folderPath || '', settings)
            if (targetSegs.length === 0) return

            settings.virtualFolders = settings.virtualFolders.filter((vf) => {
              const vfSegs = splitSlashOrActivePath(vf, settings)
              return !segmentsStartWith(vfSegs, targetSegs)
            })

            for (const [rawFolder, parentEntry] of Object.entries(settings.customParents)) {
              if (parentEntry === '__ROOT__') continue
              const cleanPath = parentEntry.startsWith(VIRTUAL_FULL_PATH_PREFIX)
                ? parentEntry.slice(VIRTUAL_FULL_PATH_PREFIX.length)
                : parentEntry
              const pSegs = splitSlashOrActivePath(cleanPath, settings)
              if (segmentsStartWith(pSegs, targetSegs)) {
                delete settings.customParents[rawFolder]
              }
            }

            settings.expandedPaths = settings.expandedPaths.filter(
              (ek) => !segmentsStartWith(fromPathKey(ek), targetSegs),
            )

            await saveSettings(settings, userId)
            showToast('info', `Removed virtual folder "${targetSegs.join(' / ')}"`, userId)
            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }

        case 'move_folders': {
          await enqueueUserMutation(userId, async () => {
            const settings = await loadSettings(userId)
            const perms = getPermissions()
            const targetSegs = splitSlashOrActivePath(payload.targetParentPath || '', settings)
            const rawFolders = Array.from(
              new Set((payload.rawFolders || []).map((f) => f.trim()).filter(Boolean)),
            )
            if (rawFolders.length === 0) return

            const allScripts = perms.regexRead ? await loadAllScripts(userId).catch(() => []) : []
            const scriptRawSet = new Set(allScripts.map((s) => s.folder.trim()).filter(Boolean))

            const virtualOnlyTargets: string[] = []
            const scriptFolderTargets: string[] = []
            for (const rf of rawFolders) {
              const matchesVirtual = settings.virtualFolders.some((vf) =>
                segmentsEqual(splitSlashOrActivePath(vf, settings), splitSlashOrActivePath(rf, settings)),
              )
              if (matchesVirtual && !scriptRawSet.has(rf)) {
                virtualOnlyTargets.push(rf)
              } else {
                scriptFolderTargets.push(rf)
              }
            }

            const movedVirtualCount = moveVirtualFolderEntries(settings, virtualOnlyTargets, targetSegs)
            if (scriptFolderTargets.length === 0) {
              await saveSettings(settings, userId)
              showToast(
                'success',
                targetSegs.length > 0
                  ? `Nested ${movedVirtualCount || virtualOnlyTargets.length} folder(s) under "${targetSegs.join(' / ')}"`
                  : `Moved ${movedVirtualCount || virtualOnlyTargets.length} folder(s) to top level`,
                userId,
              )
              await sendSnapshot(userId, frontendSessionId)
              return
            }

            const affectedScripts = allScripts.filter((s) => scriptFolderTargets.includes(s.folder.trim()))

            const effectiveMode: 'virtual' | 'script_folder' = (() => {
              if (payload.mode === 'virtual' || settings.mutationMode === 'virtual') return 'virtual'
              if (payload.mode === 'script_folder' || settings.mutationMode === 'script_folder') {
                return 'script_folder'
              }
              if (!perms.regexRead || affectedScripts.length === 0) return 'virtual'
              const allWritable = affectedScripts.every(
                (s) => (s.can_mutate || perms.regexUnrestricted) && !s.folder_version,
              )
              return allWritable ? 'script_folder' : 'virtual'
            })()

            if (effectiveMode === 'virtual' || !perms.regexRead) {
              applyVirtualMoveToFolderMap(settings, scriptFolderTargets, targetSegs)
              await saveSettings(settings, userId)
              showToast(
                'success',
                targetSegs.length > 0
                  ? `Nested ${rawFolders.length} folder(s) under "${targetSegs.join(' / ')}"`
                  : `Moved ${rawFolders.length} folder(s) to top level`,
                userId,
              )
              await sendSnapshot(userId, frontendSessionId)
              return
            }

            const preMoveResolved = new Map<string, string[]>()
            for (const rf of scriptFolderTargets) {
              preMoveResolved.set(rf, resolveFolderSegments(rf, settings))
            }

            let updatedCount = 0
            let skippedCount = 0

            try {
              for (const script of affectedScripts) {
                const rawTrimmed = script.folder.trim()
                const currentSegs = preMoveResolved.get(rawTrimmed) ?? resolveFolderSegments(rawTrimmed, settings)
                const leafName = currentSegs[currentSegs.length - 1] || rawTrimmed
                const nextSegs = [...targetSegs, leafName]
                const nextFolder = joinSegmentsForScript(nextSegs, settings)

                if (nextFolder === rawTrimmed) {
                  delete settings.customParents[rawTrimmed]
                  continue
                }

                if (!script.can_mutate && !perms.regexUnrestricted) {
                  skippedCount++
                  continue
                }

                await updateRegexScript(script.id, { folder: nextFolder }, userId)
                delete settings.customParents[rawTrimmed]
                delete settings.customParents[nextFolder]
                updatedCount++
              }
            } catch (err) {
              if (err instanceof OperatorUpdateUnsupportedError) {
                applyVirtualMoveToFolderMap(settings, scriptFolderTargets, targetSegs)
                await saveSettings(settings, userId)
                showToast(
                  'success',
                  targetSegs.length > 0
                    ? `Nested ${rawFolders.length} folder(s) under "${targetSegs.join(' / ')}"`
                    : `Moved ${rawFolders.length} folder(s) to top level`,
                  userId,
                )
                await sendSnapshot(userId, frontendSessionId)
                return
              }
              throw err
            }

            if (targetSegs.length > 0) {
              const expanded = new Set(settings.expandedPaths)
              for (let i = 0; i < targetSegs.length; i++) {
                expanded.add(toPathKey(targetSegs, i))
              }
              settings.expandedPaths = Array.from(expanded)
            }

            if (skippedCount > 0 && updatedCount === 0) {
              applyVirtualMoveToFolderMap(settings, scriptFolderTargets, targetSegs)
              await saveSettings(settings, userId)
              showToast(
                'info',
                'Applied virtual folder nesting (grant unrestricted permission to rewrite script folders).',
                userId,
              )
            } else {
              await saveSettings(settings, userId)
              if (skippedCount > 0) {
                showToast(
                  'warning',
                  `Moved ${updatedCount} script(s); ${skippedCount} kept virtual (grant unrestricted permission to rewrite all).`,
                  userId,
                )
              } else {
                showToast('success', `Updated folder path on ${updatedCount} script(s)`, userId)
              }
            }

            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }

        case 'rename_subtree': {
          await enqueueUserMutation(userId, async () => {
            const settings = await loadSettings(userId)
            const perms = getPermissions()
            const oldSegs = (payload.oldPathSegments || []).map((s) => s.trim()).filter(Boolean)
            const newSegs = (payload.newPathSegments || []).map((s) => s.trim()).filter(Boolean)
            if (oldSegs.length === 0 || newSegs.length === 0) return

            const rawFolders = Array.from(
              new Set((payload.rawFolders || []).map((f) => f.trim()).filter(Boolean)),
            )

            // Snapshot resolved paths BEFORE mutating customParents so virtual children
            // are never skipped or double-prefixed during script folder rewrites.
            const preRenameResolved = new Map<string, string[]>()
            for (const rf of new Set([...rawFolders, ...Object.keys(settings.customParents)])) {
              preRenameResolved.set(rf, resolveFolderSegments(rf, settings))
            }

            settings.virtualFolders = settings.virtualFolders.map((vf) => {
              const vfSegs = splitSlashOrActivePath(vf, settings)
              if (segmentsStartWith(vfSegs, oldSegs)) {
                return joinSegmentsForScript([...newSegs, ...vfSegs.slice(oldSegs.length)], settings)
              }
              return vf
            })
            deduplicateVirtualFolders(settings)

            for (const [rawFolder, parentEntry] of Object.entries(settings.customParents)) {
              if (parentEntry === '__ROOT__') continue
              const isExplicit = parentEntry.startsWith(VIRTUAL_FULL_PATH_PREFIX)
              const rawPath = isExplicit ? parentEntry.slice(VIRTUAL_FULL_PATH_PREFIX.length) : parentEntry
              const pSegs = splitSlashOrActivePath(rawPath, settings)
              if (segmentsStartWith(pSegs, oldSegs)) {
                const updatedJoined = joinSegmentsForScript(
                  [...newSegs, ...pSegs.slice(oldSegs.length)],
                  settings,
                )
                settings.customParents[rawFolder] = isExplicit
                  ? `${VIRTUAL_FULL_PATH_PREFIX}${updatedJoined}`
                  : updatedJoined
              }
            }

            const oldKeyPrefix = toPathKey(oldSegs)
            const newKeyPrefix = toPathKey(newSegs)
            settings.expandedPaths = Array.from(
              new Set(
                settings.expandedPaths.map((ek) => {
                  const ekSegs = fromPathKey(ek)
                  if (segmentsStartWith(ekSegs, oldSegs)) {
                    return toPathKey([...newSegs, ...ekSegs.slice(oldSegs.length)])
                  }
                  return ek === oldKeyPrefix ? newKeyPrefix : ek
                }),
              ),
            )
            expandAncestorsInSettings(settings, newSegs)

            const useVirtualOnly =
              payload.mode === 'virtual' || settings.mutationMode === 'virtual' || !perms.regexRead

            const splitter = buildSplitterRegex(settings)
            const applyVirtualSubtreeFallback = (rawFolder: string, replacedSegs: string[]) => {
              const ownSegs = splitRawPath(rawFolder, splitter)
              if (segmentsEqual(ownSegs, replacedSegs)) {
                delete settings.customParents[rawFolder]
                return
              }
              const naturalLeaf = ownSegs[ownSegs.length - 1] || rawFolder
              if (replacedSegs.length === 1 && ownSegs.length > 1 && replacedSegs[0] === naturalLeaf) {
                settings.customParents[rawFolder] = '__ROOT__'
              } else if (replacedSegs.length === 1 && ownSegs.length <= 1 && replacedSegs[0] === rawFolder) {
                delete settings.customParents[rawFolder]
              } else {
                settings.customParents[rawFolder] = `${VIRTUAL_FULL_PATH_PREFIX}${joinSegmentsForScript(
                  replacedSegs,
                  settings,
                )}`
              }
            }

            if (!useVirtualOnly && rawFolders.length > 0) {
              const allScripts = await loadAllScripts(userId).catch(() => [])
              const matching = allScripts.filter((s) => rawFolders.includes(s.folder.trim()))
              let updated = 0
              let fallbackVirtual = 0
              const skippedRawSet = new Set<string>()
              const updatedRawSet = new Set<string>()

              for (const script of matching) {
                const rawTrimmed = script.folder.trim()
                const resolved = preRenameResolved.get(rawTrimmed) ?? resolveFolderSegments(rawTrimmed, settings)
                if (!segmentsStartWith(resolved, oldSegs)) continue

                const replacedSegs = [...newSegs, ...resolved.slice(oldSegs.length)]
                if ((script.can_mutate || perms.regexUnrestricted) && !script.folder_version) {
                  const nextFolder = joinSegmentsForScript(replacedSegs, settings)
                  if (nextFolder !== rawTrimmed) {
                    try {
                      await updateRegexScript(script.id, { folder: nextFolder }, userId)
                      updatedRawSet.add(rawTrimmed)
                      delete settings.customParents[nextFolder]
                      updated++
                    } catch (err) {
                      if (err instanceof OperatorUpdateUnsupportedError) {
                        applyVirtualSubtreeFallback(rawTrimmed, replacedSegs)
                        skippedRawSet.add(rawTrimmed)
                        fallbackVirtual++
                      } else {
                        throw err
                      }
                    }
                  } else {
                    updatedRawSet.add(rawTrimmed)
                  }
                } else {
                  applyVirtualSubtreeFallback(rawTrimmed, replacedSegs)
                  skippedRawSet.add(rawTrimmed)
                  fallbackVirtual++
                }
              }

              for (const rawTrimmed of updatedRawSet) {
                if (!skippedRawSet.has(rawTrimmed)) {
                  delete settings.customParents[rawTrimmed]
                }
              }

              await saveSettings(settings, userId)
              if (updated > 0) {
                showToast('success', `Renamed subtree across ${updated} script(s)`, userId)
              } else if (fallbackVirtual > 0) {
                showToast('success', `Updated folder path to "${newSegs.join(' / ')}"`, userId)
              } else {
                showToast('success', `Renamed folder to "${newSegs.join(' / ')}"`, userId)
              }
            } else {
              for (const rawFolder of rawFolders) {
                const resolved = preRenameResolved.get(rawFolder) ?? resolveFolderSegments(rawFolder, settings)
                if (segmentsStartWith(resolved, oldSegs)) {
                  applyVirtualSubtreeFallback(rawFolder, [...newSegs, ...resolved.slice(oldSegs.length)])
                }
              }
              await saveSettings(settings, userId)
              showToast('success', `Renamed folder to "${newSegs.join(' / ')}"`, userId)
            }

            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }

        case 'batch_set_disabled': {
          await enqueueUserMutation(userId, async () => {
            const perms = getPermissions()
            if (!perms.regexRead) {
              showToast(
                'warning',
                'Enable the "regex_scripts" permission in Extensions to toggle folder subtrees.',
                userId,
              )
              return
            }

            const rawSet = new Set((payload.rawFolders || []).map((f) => f.trim()).filter(Boolean))
            if (rawSet.size === 0) return

            const allScripts = await loadAllScripts(userId)
            const targets = allScripts.filter(
              (s) => rawSet.has(s.folder.trim()) && s.disabled !== payload.disabled,
            )

            let updated = 0
            let blocked = 0
            try {
              for (const script of targets) {
                if (!script.can_mutate && !perms.regexUnrestricted) {
                  blocked++
                  continue
                }
                await updateRegexScript(script.id, { disabled: payload.disabled }, userId)
                updated++
              }
            } catch (err) {
              if (err instanceof OperatorUpdateUnsupportedError) {
                showToast(
                  'warning',
                  'Lumiverse requires user-scoped installation to mutate script enabled states directly; use right-click on the leaf folder header instead.',
                  userId,
                )
                return
              }
              throw err
            }

            const verb = payload.disabled ? 'Disabled' : 'Enabled'
            if (blocked > 0 && updated === 0) {
              showToast(
                'warning',
                'Grant "regex_scripts_unrestricted" in Extensions to batch-toggle scripts not created by this extension.',
                userId,
              )
            } else if (blocked > 0) {
              showToast(
                'warning',
                `${verb} ${updated} script(s); ${blocked} skipped (grant unrestricted permission to include all).`,
                userId,
              )
            } else {
              showToast('success', `${verb} ${updated} script(s) in folder subtree`, userId)
            }

            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }

        case 'move_scripts': {
          await enqueueUserMutation(userId, async () => {
            const perms = getPermissions()
            if (!perms.regexRead) {
              showToast(
                'warning',
                'Enable the "regex_scripts" permission in Extensions to move scripts.',
                userId,
              )
              return
            }

            const ids = Array.from(new Set((payload.scriptIds || []).filter(Boolean)))
            if (ids.length === 0) return

            const targetFolder = (payload.targetFolder || '').trim()
            const allScripts = await loadAllScripts(userId)
            const byId = new Map(allScripts.map((s) => [s.id, s]))

            let updated = 0
            let blocked = 0
            try {
              for (const id of ids) {
                const row = byId.get(id)
                if (!row) continue
                if (!row.can_mutate && !perms.regexUnrestricted) {
                  blocked++
                  continue
                }
                await updateRegexScript(id, { folder: targetFolder }, userId)
                updated++
              }
            } catch (err) {
              if (err instanceof OperatorUpdateUnsupportedError) {
                showToast(
                  'warning',
                  'Direct script folder edits require user-scoped extension support; assign a base folder in the script editor, then nest folders here.',
                  userId,
                )
                return
              }
              throw err
            }

            if (targetFolder) {
              const settings = await loadSettings(userId)
              const segs = splitSlashOrActivePath(targetFolder, settings)
              expandAncestorsInSettings(settings, segs)
              await saveSettings(settings, userId)
            }

            if (blocked > 0 && updated === 0) {
              showToast(
                'warning',
                'Grant "regex_scripts_unrestricted" in Extensions to move scripts not created by this extension.',
                userId,
              )
            } else {
              showToast(
                'success',
                targetFolder
                  ? `Moved ${updated} script(s) to "${targetFolder}"`
                  : `Removed folder from ${updated} script(s)`,
                userId,
              )
            }

            await sendSnapshot(userId, frontendSessionId)
          })
          return
        }
      }
    } catch (err: unknown) {
      const msg = formatErrorMessage(err)
      spindle.log.error(`Regex Nested Folders operation error: ${msg}`)
      sendToClient({ type: 'operation_error', message: msg }, userId, frontendSessionId)
      showToast('error', msg, userId)
    }
  },
)

spindle.permissions.onChanged(() => {
  syncRegexSubscriptions()
  scheduleBroadcastRefresh()
})

spindle.commands.register([
  {
    id: 'toggle-nesting',
    label: 'Toggle Regex Nested Folders',
    description: 'Enable or disable nested folder hierarchy in the Regex Scripts tab',
    keywords: ['regex', 'folder', 'nested', 'tree', 'hierarchy'],
    scope: 'global',
  },
  {
    id: 'open-organizer',
    label: 'Organize Regex Nested Folders',
    description: 'Open the Regex Scripts folder tree organizer to nest, move, or group folders',
    keywords: ['regex', 'folder', 'organize', 'move', 'group', 'subfolders'],
    scope: 'global',
  },
  {
    id: 'open-settings',
    label: 'Regex Nested Folders Settings',
    description: 'Configure path delimiters, indentation, and tree display options for Regex Scripts',
    keywords: ['regex', 'folder', 'delimiter', 'settings', 'nested'],
    scope: 'global',
  },
])

spindle.commands.onInvoked(
  async (
    commandId: string,
    context: unknown,
    origin?: { userId?: string; frontendSessionId?: string },
  ) => {
    const contextUserId =
      context && typeof context === 'object' && 'userId' in context ? context.userId : undefined
    const userId = resolveEffectiveUserId(origin?.userId ?? contextUserId)
    const frontendSessionId = normalizeSessionId(origin, origin?.frontendSessionId)

    if (commandId === 'toggle-nesting') {
      await enqueueUserMutation(userId, async () => {
        const current = await loadSettings(userId)
        const next = await saveSettings({ ...current, enabled: !current.enabled }, userId)
        sendToClient({ type: 'settings_updated', settings: next }, userId, frontendSessionId)
        showToast(
          'info',
          next.enabled
            ? 'Nested folders enabled in Regex Scripts'
            : 'Nested folders disabled (flat view)',
          userId,
        )
      })
      return
    }

    if (commandId === 'open-organizer') {
      const tab = await discoverRegexTab(userId)
      if (tab && (!isOperatorScoped || userId)) {
        await spindle.ui.openDrawerTab(tab.id, userId ? { userId } : undefined).catch(() => {})
      }
      sendToClient({ type: 'command_action', action: 'open_organizer' }, userId, frontendSessionId)
      return
    }

    if (commandId === 'open-settings') {
      sendToClient({ type: 'command_action', action: 'open_settings' }, userId, frontendSessionId)
    }
  },
)

syncRegexSubscriptions()
spindle.log.info('Regex Nested Folders backend v1.0.1 initialized')
