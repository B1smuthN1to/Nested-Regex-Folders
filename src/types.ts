export type MutationMode = 'auto' | 'virtual' | 'script_folder'

export interface NestedFolderSettings {
  enabled: boolean
  delimiters: string[]
  customDelimiter: string
  trimLeafPrefix: boolean
  showGuideLines: boolean
  showSubtreeCounts: boolean
  startCollapsed: boolean
  rememberExpandedState: boolean
  indentPx: number
  sortTreeAlphabetically: boolean
  mutationMode: MutationMode
  customParents: Record<string, string>
  virtualFolders: string[]
  expandedPaths: string[]
}

export interface RegexScriptSummary {
  id: string
  name: string
  folder: string
  disabled: boolean
  scope: 'global' | 'character' | 'chat'
  scope_id: string | null
  target: string
  sort_order: number
  can_mutate: boolean
  preset_id: string | null
  folder_version: string | null
}

export interface PermissionStatus {
  uiPanels: boolean
  regexRead: boolean
  regexUnrestricted: boolean
}

export interface RegexTabInfo {
  id: string
  tabName: string
  shortName: string
}

export interface BackendStateSnapshot {
  type: 'state_snapshot'
  settings: NestedFolderSettings
  permissions: PermissionStatus
  regexTab: RegexTabInfo | null
  scripts: RegexScriptSummary[]
}

export type FrontendToBackendMessage =
  | { type: 'init' }
  | { type: 'refresh' }
  | { type: 'update_settings'; patch: Partial<NestedFolderSettings> }
  | { type: 'create_subfolder'; folderPath: string }
  | { type: 'delete_virtual_folder'; folderPath: string }
  | {
      type: 'move_folders'
      rawFolders: string[]
      targetParentPath: string
      mode?: 'virtual' | 'script_folder'
    }
  | {
      type: 'rename_subtree'
      oldPathSegments: string[]
      newPathSegments: string[]
      rawFolders: string[]
      mode?: 'virtual' | 'script_folder'
    }
  | {
      type: 'batch_set_disabled'
      rawFolders: string[]
      disabled: boolean
    }
  | {
      type: 'move_scripts'
      scriptIds: string[]
      targetFolder: string
    }

export type BackendToFrontendMessage =
  | BackendStateSnapshot
  | { type: 'settings_updated'; settings: NestedFolderSettings }
  | { type: 'command_action'; action: 'toggle_nesting' | 'open_organizer' | 'open_settings' }
  | { type: 'operation_error'; message: string }
