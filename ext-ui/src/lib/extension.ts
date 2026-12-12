export type ExtensionSettings = {
  enabled: boolean
  autoDeleteHistory: boolean
  blurEnabled: boolean
  blurIntensity: number
  nsfwThreshold: number
  excludedSites: string[]
  customDomains: string[]
  lastBlocklistUpdate: number
  lastCleanRange: "today" | "week" | "month" | "all"
  blurDisabledSites: string[]
  disguiseTabs: boolean
  showBadge: boolean
  showStats: boolean
  siteDataOnClose: "off" | "cache" | "all"
  cleanDownloads: boolean
  showContextMenu: boolean
  blurUntilChecked: boolean
  disguiseTitle: string
  disguiseIcon: "blank" | "document" | "search"
  pausedUntil: number
  pauseEndsOnRestart: boolean
  alwaysBlurSites: string[]
  panicSafeUrl: string
  panicSafeBuiltin: boolean
  panicCloseFlagged: boolean
  panicMute: boolean
  panicShowSafe: boolean
  lockMinutes: number
  cleanSearches: boolean
  searchKeywords: string[]
  extraBlocklists: string[]
}

export const SETTINGS_KEY = "settings"

export type SiteStatus = ExtensionSettings & {
  listed?: boolean
  filterActive?: boolean
  inBlocklist?: boolean
  inIncluded?: boolean
  inExcluded?: boolean
  captchaFrame?: boolean
  blurDisabled?: boolean
  alwaysBlur?: boolean
  aiBlur?: boolean
  hostname?: string
  tabHostname?: string
  error?: string
}

export type CleanRange = ExtensionSettings["lastCleanRange"]

function sendMessage<T>(message: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError
      if (err) reject(new Error(err.message))
      else resolve(response as T)
    })
  })
}

export function getSettings() {
  return sendMessage<ExtensionSettings & { error?: string; locked?: boolean }>({
    action: "GET_SETTINGS",
  })
}

export function getSiteStatus(hostname: string) {
  return sendMessage<SiteStatus>({ action: "GET_SITE_STATUS", hostname })
}

export function updateSettings(settings: Partial<ExtensionSettings>) {
  return sendMessage<ExtensionSettings & { error?: string; locked?: boolean }>({
    action: "UPDATE_SETTINGS",
    settings,
  })
}

export function clearHistory(range: CleanRange) {
  return sendMessage<{ ok: boolean; deleted?: number; error?: string }>({
    action: "CLEAR_HISTORY",
    range,
  })
}

export function setSiteFilter(hostname: string, enabled: boolean) {
  return sendMessage<SiteStatus & { deleted?: number; locked?: boolean }>({
    action: "SET_SITE_FILTER",
    hostname,
    enabled,
  })
}

export type BlurMode = "never" | "auto" | "always"

export function setSiteBlurMode(hostname: string, mode: BlurMode) {
  return sendMessage<SiteStatus & { locked?: boolean }>({
    action: "SET_SITE_BLUR_MODE",
    hostname,
    mode,
  })
}

export type LockState = {
  enabled: boolean
  locked: boolean
  until: number
  recovered?: boolean
  recoveryCode?: string
  error?: string
}

export function getLockState() {
  return sendMessage<LockState>({ action: "GET_LOCK_STATE" })
}

export function unlock(passcode: string, recovery = false) {
  return sendMessage<LockState>({ action: "UNLOCK", passcode, recovery })
}

export type SiteExplanation = {
  host: string
  filtered?: boolean
  listEntry?: string
  customEntry?: string
  exceptionEntry?: string
  neverEntry?: string
  allEntry?: string
  history?: boolean
  enabled?: boolean
  pausedUntil?: number
  blur?: "off" | "all" | "detected"
  blurReason?: string
  error?: string
}

export function explainSite(hostname: string) {
  return sendMessage<SiteExplanation>({ action: "EXPLAIN_SITE", hostname })
}

export function previewSearchCleanup(keywords: string[]) {
  return sendMessage<{ count: number; queries: string[]; days: number; error?: string }>({
    action: "PREVIEW_SEARCH_CLEANUP",
    keywords,
  })
}

export function testBlocklistUrl(url: string) {
  return sendMessage<{ ok: boolean; count?: number; sample?: string[]; error?: string }>({
    action: "TEST_BLOCKLIST_URL",
    url,
  })
}

export function lockNow() {
  return sendMessage<LockState>({ action: "LOCK" })
}

// An empty passcode removes the lock.
export function setPasscode(passcode: string) {
  return sendMessage<LockState>({ action: "SET_PASSCODE", passcode })
}

export function panic() {
  return sendMessage<{
    ok: boolean
    closed?: number
    deleted?: number
    error?: string
  }>({
    action: "PANIC",
  })
}

export type PanicPreview = {
  ok: boolean
  tabs?: number
  pages?: number
  safePage?: "blank" | "builtin" | "custom"
  // false where the browser has no history API (Firefox for Android).
  history?: boolean
  // Counts are hidden while settings are locked or removal counts are switched off.
  hidden?: boolean
  error?: string
}

// What panic would do right now, as counts only.
export function previewPanic() {
  return sendMessage<PanicPreview>({ action: "PANIC_PREVIEW" })
}

export function getReportUrl(hostname: string) {
  return sendMessage<{ url?: string; error?: string }>({
    action: "REPORT_URL",
    hostname,
  })
}

export type Capabilities = {
  aiBlur: boolean
  incognitoAllowed: boolean | null
  shortcuts: boolean
  contextMenus: boolean
  history?: boolean
  downloadsApi?: boolean
  pageScripts: boolean
  siteDataCache?: boolean
  hostAccess?: boolean
  browser?: "chromium" | "firefox"
  permissions: { downloads: boolean; browsingData: boolean }
  error?: string
}

// minutes, or "restart" for until the browser restarts (at most a day).
export function snooze(minutes: number | "restart" = 15) {
  return sendMessage<ExtensionSettings & { error?: string; locked?: boolean }>({
    action: "SNOOZE",
    minutes,
  })
}

export function resume() {
  return sendMessage<ExtensionSettings & { error?: string; locked?: boolean }>({ action: "RESUME" })
}

export function getCapabilities() {
  return sendMessage<Capabilities>({ action: "GET_CAPABILITIES" })
}

// Optional permissions must be requested from a click in an extension page.
export function requestPermission(permission: "downloads" | "browsingData"): Promise<boolean> {
  return new Promise((resolve) => {
    if (!chrome.permissions?.request) {
      resolve(false)
      return
    }
    try {
      chrome.permissions.request({ permissions: [permission] }, (granted) => {
        void chrome.runtime.lastError
        resolve(Boolean(granted))
      })
    } catch {
      resolve(false)
    }
  })
}

// Firefox lets you take back an add-on's access to websites; this asks for it again.
export function requestHostAccess(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.permissions.request({ origins: ["<all_urls>"] }, (granted) => {
        void chrome.runtime.lastError
        resolve(Boolean(granted))
      })
    } catch {
      resolve(false)
    }
  })
}

export function isMobileBrowser() {
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData
  if (uaData && typeof uaData.mobile === "boolean") return uaData.mobile
  return /Android|Mobi/i.test(navigator.userAgent)
}

export function onSettingsChanged(callback: () => void) {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && changes[SETTINGS_KEY]) callback()
  }
  chrome.storage.onChanged.addListener(listener)
  return () => chrome.storage.onChanged.removeListener(listener)
}

export type Stats = {
  removedTotal: number
  removedToday: number
  since: number
  error?: string
}

export function getStats() {
  return sendMessage<Stats>({ action: "GET_STATS" })
}

export function exportSettings() {
  return sendMessage<{ ok: boolean; backup?: unknown; error?: string; locked?: boolean }>({
    action: "EXPORT_SETTINGS",
  })
}

export function importSettings(backup: string) {
  return sendMessage<{
    ok: boolean
    settings?: ExtensionSettings
    error?: string
    locked?: boolean
  }>({ action: "IMPORT_SETTINGS", backup })
}

export type Shortcut = { name: string; description: string; shortcut: string }

export function getShortcuts(): Promise<Shortcut[]> {
  return new Promise((resolve) => {
    if (!chrome.commands?.getAll) {
      resolve([])
      return
    }
    chrome.commands.getAll((commands) => {
      resolve(
        commands
          .filter((command) => command.name && command.name !== "_execute_action")
          .map((command) => ({
            name: command.name || "",
            description: command.description || "",
            shortcut: command.shortcut || "",
          })),
      )
    })
  })
}

export type SourceStatus = { at: number; count?: number; error?: string; kept?: number }
export type BlocklistStatus = { main: SourceStatus; extras: Record<string, SourceStatus> }

export function updateBlocklist() {
  return sendMessage<{
    ok: boolean
    count?: number
    accepted?: boolean
    status?: BlocklistStatus
    error?: string
  }>({
    action: "UPDATE_BLOCKLIST",
  })
}

export function getBlocklistStatus() {
  return sendMessage<{ count: number; status: BlocklistStatus | null; error?: string }>({
    action: "GET_BLOCKLIST_STATUS",
  })
}

export type ActivePage = {
  hostname: string
  supported: boolean
}

function isFilterableUrl(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

export function getActivePage(): Promise<ActivePage> {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0]
      if (!tab?.url || !isFilterableUrl(tab.url)) {
        resolve({ hostname: "", supported: false })
        return
      }
      try {
        resolve({ hostname: new URL(tab.url).hostname, supported: true })
      } catch {
        resolve({ hostname: "", supported: false })
      }
    })
  })
}

export function cleanSearchesNow(keywords: string[]) {
  return sendMessage<{ count: number; deleted: number; days: number; error?: string }>({
    action: "CLEAN_SEARCHES_NOW",
    keywords,
  })
}

export type StoredEntry = { key: string; size: number | null }

export type SelfCheck = {
  ok: boolean
  version?: string
  migration?: {
    at: number
    outcome: "" | "copied" | "nothing" | "unreadable"
    waiting: boolean
    failures: number
    clearAfter: number
    syncKeys: number | null
  }
  stored?: { local: StoredEntry[]; session: StoredEntry[]; lists: string[] }
  list?: {
    count: number
    status: (BlocklistStatus & { main: SourceStatus & { fresh?: boolean } }) | null
    lastUpdate: number
  }
  pageScript?: { needed: boolean; registered: boolean | null }
  capabilities?: Capabilities
  model?: { ok: boolean; ms?: number; error?: string }
  error?: string
}

export function selfCheck(model = false) {
  return sendMessage<SelfCheck>({ action: "SELF_CHECK", model })
}

// Removes the settings 2.1 kept in your browser account (otherwise done two weeks after the copy).
export function clearOldSync() {
  return sendMessage<{ ok: boolean; error?: string }>({ action: "CLEAR_OLD_SYNC" })
}

// Drops every page address held for open tabs (sweeping filtered ones from history first).
export function forgetNow() {
  return sendMessage<{ ok: boolean; swept?: number; error?: string }>({ action: "FORGET_NOW" })
}

export type Welcome = {
  reason: "install" | "update"
  from: string
  migration?: "" | "copied" | "nothing" | "unreadable"
}

export async function getWelcome(): Promise<Welcome | null> {
  try {
    const stored = await chrome.storage.local.get(["welcome", "syncMigration"])
    if (!stored.welcome) return null
    return {
      ...(stored.welcome as Welcome),
      migration: (stored.syncMigration as Welcome["migration"]) || "",
    }
  } catch {
    return null
  }
}

export async function dismissWelcome() {
  try {
    await chrome.storage.local.remove("welcome")
  } catch {
    // ignore
  }
}
