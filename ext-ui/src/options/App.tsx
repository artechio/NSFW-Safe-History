import { useEffect, useMemo, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Download01Icon,
  KeyboardIcon,
  LockIcon,
  Loading03Icon,
  RefreshIcon,
  Upload01Icon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"

import { FooterLinks } from "@/components/footer-links"
import { SelfCheckCard } from "@/options/SelfCheck"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  exportSettings,
  getBlocklistStatus,
  getCapabilities,
  getLockState,
  previewSearchCleanup,
  cleanSearchesNow,
  testBlocklistUrl,
  lockNow,
  setPasscode,
  unlock,
  getSettings,
  getShortcuts,
  importSettings,
  isMobileBrowser,
  onSettingsChanged,
  requestPermission,
  requestHostAccess,
  updateBlocklist,
  updateSettings,
  type BlocklistStatus,
  type ExtensionSettings,
  type LockState,
  type Shortcut,
} from "@/lib/extension"
import { languageTag, marker, t, tn } from "@/lib/i18n"

// Errors the service worker sends back as English text; listed so the catalog check knows
// them, and shown through t().
const BACKEND_MESSAGES = [
  marker("This is a web page, not a domain list. Use the raw file link."),
  marker("No domains found. Use a plain list or hosts file."),
  marker("The list is too large"),
  marker("The list was empty"),
  marker("Ignored: the new list was less than half the size of the last one"),
  marker("Timed out"),
  marker("Download failed"),
  marker("Use an https link"),
  marker("Too many tries. Wait 30 seconds."),
  marker("Wrong recovery code"),
  marker("Wrong passcode"),
  marker("Unlock first"),
  marker("This browser can’t run the on-device model"),
  marker("The model gave no answer"),
  marker("No site to filter"),
  marker("Use at least 4 characters"),
  marker("Backup file is not valid JSON"),
  marker("Not a Fadeshade backup"),
]
void BACKEND_MESSAGES

// A message from the service worker, in the interface language.
function translateError(message: string) {
  const status = /^The server answered (\d+)$/.exec(message)
  if (status) return t("The server answered {status}", { status: status[1] })
  return t(message)
}

type ListKey =
  | "customDomains"
  | "excludedSites"
  | "blurDisabledSites"
  | "alwaysBlurSites"
  | "searchKeywords"
  | "extraBlocklists"
  | "panicSafeUrl"

function cleanDirty(): Record<ListKey, boolean> {
  return {
    customDomains: false,
    excludedSites: false,
    blurDisabledSites: false,
    alwaysBlurSites: false,
    searchKeywords: false,
    extraBlocklists: false,
    panicSafeUrl: false,
  }
}

function lines(value: string) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

function formatLastUpdated(timestamp: number) {
  const date = new Date(timestamp)
  const datePart = date.toLocaleDateString(languageTag, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
  const timePart = date.toLocaleTimeString(languageTag, {
    hour: "numeric",
    minute: "2-digit",
  })
  return t("Last updated: {date} at {time}", { date: datePart, time: timePart })
}

export function OptionsApp() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [updatingList, setUpdatingList] = useState(false)
  const [settings, setSettings] = useState<ExtensionSettings | null>(null)
  const [customDomains, setCustomDomains] = useState("")
  const [excludedSites, setExcludedSites] = useState("")
  const [blurDisabledSites, setBlurDisabledSites] = useState("")
  const [alwaysBlurSites, setAlwaysBlurSites] = useState("")
  const [searchKeywords, setSearchKeywords] = useState("")
  const [extraBlocklists, setExtraBlocklists] = useState("")
  const [panicSafeUrl, setPanicSafeUrl] = useState("")
  const [lock, setLock] = useState<LockState | null>(null)
  const [passcodeInput, setPasscodeInput] = useState("")
  const [newPasscode, setNewPasscode] = useState("")
  const [unlocking, setUnlocking] = useState(false)
  const [useRecovery, setUseRecovery] = useState(false)
  // Shown once, right after the passcode is set or changed; it isn't stored anywhere readable.
  const [recoveryCode, setRecoveryCode] = useState("")
  const [preview, setPreview] = useState<{ count: number; queries: string[]; days: number } | null>(
    null,
  )
  const [previewing, setPreviewing] = useState(false)
  const [showExamples, setShowExamples] = useState(false)
  const [cleaningSearches, setCleaningSearches] = useState(false)
  const [listTests, setListTests] = useState<Record<string, { count?: number; error?: string }>>({})
  const [testingLists, setTestingLists] = useState(false)
  const mobile = useMemo(isMobileBrowser, [])
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean | null>(null)
  const [aiBlur, setAiBlur] = useState(true)
  const [pageScripts, setPageScripts] = useState(true)
  const [siteDataCache, setSiteDataCache] = useState(true)
  const [firefox, setFirefox] = useState(false)
  // Firefox for Android has no history, downloads or right-click menu APIs.
  const [historyApi, setHistoryApi] = useState(true)
  const [downloadsApi, setDownloadsApi] = useState(true)
  const [contextMenusApi, setContextMenusApi] = useState(true)
  const [hostAccess, setHostAccess] = useState(true)
  const [listStatus, setListStatus] = useState<BlocklistStatus | null>(null)
  const [disguiseTitle, setDisguiseTitle] = useState("")
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  // Which list boxes the user has edited since the last load or save. Only those are saved,
  // so a site added from the popup meanwhile isn't overwritten by stale text here.
  const dirty = useRef<Record<ListKey, boolean>>(cleanDirty())
  const version = useMemo(() => chrome.runtime.getManifest().version, [])

  function applySettings(response: ExtensionSettings & { error?: string }) {
    if (response.error) throw new Error(response.error)
    setSettings(response)
    setDisguiseTitle(response.disguiseTitle || "")
    setCustomDomains((response.customDomains || []).join("\n"))
    setExcludedSites((response.excludedSites || []).join("\n"))
    setBlurDisabledSites((response.blurDisabledSites || []).join("\n"))
    setAlwaysBlurSites((response.alwaysBlurSites || []).join("\n"))
    setSearchKeywords((response.searchKeywords || []).join("\n"))
    setExtraBlocklists((response.extraBlocklists || []).join("\n"))
    setPanicSafeUrl(response.panicSafeUrl || "")
    dirty.current = cleanDirty()
  }

  function refreshLock() {
    return getLockState()
      .then((state) => {
        if (!state.error) setLock(state)
      })
      .catch(() => {})
  }

  // Saves are refused while locked (the unlock window can run out with this page open).
  function wasLocked(response: { locked?: boolean } | null | undefined) {
    if (!response?.locked) return false
    setLock((current) => ({ enabled: true, until: 0, ...current, locked: true }))
    toast.error(t("Settings locked again. Enter your passcode to keep editing."))
    return true
  }

  async function onUnlock() {
    setUnlocking(true)
    try {
      const state = await unlock(passcodeInput, useRecovery)
      if (state.error) throw new Error(state.error)
      setLock(state)
      setPasscodeInput("")
      setUseRecovery(false)
      if (state.recovered) toast.success(t("Passcode removed. Set a new one below if you like."))
      // Whatever was typed before the lock came back is kept, ready to save.
      const latest = await getSettings()
      if (!latest.error) mergeLatest(latest)
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? translateError(error.message)
          : t("Could not unlock"),
      )
    } finally {
      setUnlocking(false)
    }
  }

  async function onSetPasscode(remove = false) {
    const value = remove ? "" : newPasscode
    if (!remove && value.length < 4) {
      toast.error(t("Use at least 4 characters"))
      return
    }
    try {
      const state = await setPasscode(value)
      if (state.error) throw new Error(state.error)
      setLock(state)
      setNewPasscode("")
      setRecoveryCode(state.recoveryCode || "")
      toast.success(remove ? t("Passcode removed") : t("Passcode saved"))
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? translateError(error.message)
          : t("Could not save passcode"),
      )
    }
  }

  async function onPreviewSearches() {
    setPreviewing(true)
    try {
      const response = await previewSearchCleanup(lines(searchKeywords))
      if (response.error) throw new Error(response.error)
      setPreview(response)
      setShowExamples(false)
    } catch {
      toast.error(t("Could not look through your searches"))
    } finally {
      setPreviewing(false)
    }
  }

  async function onCleanSearchesNow() {
    setCleaningSearches(true)
    try {
      const response = await cleanSearchesNow(lines(searchKeywords))
      if (response.error) throw new Error(response.error)
      setPreview(null)
      toast.success(
        response.deleted
          ? tn(response.deleted, "Removed {count} search", "Removed {count} searches")
          : t("Nothing to remove"),
      )
    } catch {
      toast.error(t("Could not remove those searches"))
    } finally {
      setCleaningSearches(false)
    }
  }

  async function onTestLists() {
    const urls = lines(extraBlocklists)
    if (!urls.length) return
    setTestingLists(true)
    try {
      const results: Record<string, { count?: number; error?: string }> = {}
      for (const url of urls) {
        const response = await testBlocklistUrl(url).catch(() => ({
          ok: false,
          error: marker("Could not test this link"),
          count: undefined,
        }))
        results[url] = response.ok ? { count: response.count } : { error: response.error }
        if (Object.keys(results).length >= 5) break
      }
      setListTests(results)
    } finally {
      setTestingLists(false)
    }
  }

  async function onLockNow() {
    try {
      const state = await lockNow()
      if (!state.error) setLock(state)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    getSettings()
      .then(applySettings)
      .catch(() => toast.error(t("Could not load settings")))
      .finally(() => setLoading(false))
    refreshLock()
    getShortcuts()
      .then(setShortcuts)
      .catch(() => {})
    getCapabilities()
      .then((caps) => {
        if (caps.error) return
        setIncognitoAllowed(caps.incognitoAllowed)
        setAiBlur(caps.aiBlur !== false)
        setPageScripts(caps.pageScripts !== false)
        setSiteDataCache(caps.siteDataCache !== false)
        setFirefox(caps.browser === "firefox")
        setHostAccess(caps.hostAccess !== false)
        setHistoryApi(caps.history !== false)
        setDownloadsApi(caps.downloadsApi !== false)
        setContextMenusApi(caps.contextMenus !== false)
      })
      .catch(() => {})
    getBlocklistStatus()
      .then((response) => {
        if (!response.error) setListStatus(response.status)
      })
      .catch(() => {})
  }, [])

  // The unlock window runs out on its own; check now and then, and when the page is shown
  // again, so the page doesn't look unlocked when it isn't.
  useEffect(() => {
    if (!lock?.enabled || lock.locked) return
    const timer = window.setInterval(refreshLock, 30000)
    // And right when it ends.
    const ending = lock.until
      ? window.setTimeout(refreshLock, Math.max(0, lock.until - Date.now()) + 250)
      : 0
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshLock()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(ending)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [lock?.enabled, lock?.locked, lock?.until])

  useEffect(
    () =>
      onSettingsChanged(() => {
        getSettings()
          .then((latest) => {
            if (!latest.error) mergeLatest(latest)
          })
          .catch(() => {})
      }),
    [],
  )

  // Refresh list boxes the user hasn't touched; keep unsaved edits in the others, and in the
  // number fields.
  function mergeLatest(latest: ExtensionSettings) {
    if (!dirty.current.customDomains) setCustomDomains((latest.customDomains || []).join("\n"))
    if (!dirty.current.excludedSites) setExcludedSites((latest.excludedSites || []).join("\n"))
    if (!dirty.current.blurDisabledSites)
      setBlurDisabledSites((latest.blurDisabledSites || []).join("\n"))
    if (!dirty.current.alwaysBlurSites)
      setAlwaysBlurSites((latest.alwaysBlurSites || []).join("\n"))
    if (!dirty.current.searchKeywords) setSearchKeywords((latest.searchKeywords || []).join("\n"))
    if (!dirty.current.extraBlocklists)
      setExtraBlocklists((latest.extraBlocklists || []).join("\n"))
    if (!dirty.current.panicSafeUrl) setPanicSafeUrl(latest.panicSafeUrl || "")
    setSettings((current) =>
      current
        ? {
            ...latest,
            blurIntensity: current.blurIntensity,
            nsfwThreshold: current.nsfwThreshold,
          }
        : latest,
    )
  }

  // Optional permissions are asked for only when the feature is switched on.
  async function toggleWithPermission(
    permission: "downloads" | "browsingData",
    patch: Partial<ExtensionSettings>,
    wantsPermission: boolean,
  ) {
    if (!settings) return
    if (wantsPermission) {
      const granted = await requestPermission(permission)
      if (!granted) {
        toast.error(t("Permission not granted, so this stays off"))
        return
      }
    }
    await persistToggle(patch, { ...settings, ...patch })
  }

  async function persistToggle(patch: Partial<ExtensionSettings>, nextLocal: ExtensionSettings) {
    setSettings(nextLocal)
    try {
      const saved = await updateSettings(patch)
      if (wasLocked(saved)) {
        const latest = await getSettings().catch(() => null)
        if (latest && !latest.error) setSettings(latest)
        return
      }
      if (saved.error) throw new Error(saved.error)
      // Keep number fields that were typed but not saved yet.
      setSettings((current) =>
        current
          ? { ...saved, blurIntensity: current.blurIntensity, nsfwThreshold: current.nsfwThreshold }
          : saved,
      )
      // A shorter lock time applies to the unlock already running.
      if ("lockMinutes" in patch) await refreshLock()
    } catch {
      toast.error(t("Could not save setting"))
      const latest = await getSettings().catch(() => null)
      if (latest && !latest.error) applySettings(latest)
    }
  }

  async function onSave() {
    if (!settings) return
    setSaving(true)
    try {
      // Switches save as soon as they change; Save covers the numbers and edited lists.
      const patch: Partial<ExtensionSettings> = {
        blurIntensity: Number(settings.blurIntensity),
        nsfwThreshold: Number(settings.nsfwThreshold),
      }
      if (dirty.current.customDomains) patch.customDomains = lines(customDomains)
      if (dirty.current.excludedSites) patch.excludedSites = lines(excludedSites)
      if (dirty.current.blurDisabledSites) patch.blurDisabledSites = lines(blurDisabledSites)
      if (dirty.current.alwaysBlurSites) patch.alwaysBlurSites = lines(alwaysBlurSites)
      if (dirty.current.searchKeywords) patch.searchKeywords = lines(searchKeywords)
      if (dirty.current.extraBlocklists) patch.extraBlocklists = lines(extraBlocklists)
      if (dirty.current.panicSafeUrl) patch.panicSafeUrl = panicSafeUrl.trim()
      const next = await updateSettings(patch)
      if (wasLocked(next)) return
      if (next.error) throw new Error(next.error)
      applySettings(next)
      const typed = patch.searchKeywords
        ? new Set(patch.searchKeywords.map((word) => word.toLowerCase())).size
        : 0
      const dropped = patch.searchKeywords ? typed - (next.searchKeywords || []).length : 0
      if (dropped > 0)
        toast.warning(
          typed > 200
            ? tn(
                dropped,
                "Settings saved, but only the first 200 words are kept; {count} was left out.",
                "Settings saved, but only the first 200 words are kept; {count} were left out.",
              )
            : tn(
                dropped,
                "Settings saved, but {count} word was left out: too short (under 3 letters, or 2 in Chinese, Japanese, Korean or Thai), too long, or a repeat.",
                "Settings saved, but {count} words were left out: too short (under 3 letters, or 2 in Chinese, Japanese, Korean or Thai), too long, or a repeat.",
              ),
        )
      else toast.success(t("Settings saved"))
      // New list sources are downloaded straight away; show how they did.
      if (patch.extraBlocklists) void onUpdateBlocklist()
    } catch {
      toast.error(t("Could not save settings"))
    } finally {
      setSaving(false)
    }
  }

  async function onUpdateBlocklist() {
    setUpdatingList(true)
    try {
      const response = await updateBlocklist()
      // No status means nothing was downloaded.
      if (!response?.ok || !response.status) throw new Error("update failed")
      setListStatus(response.status)
      const failed = response.status
        ? Object.values(response.status.extras).filter((entry) => entry.error).length
        : 0
      if (response.status?.main.error) {
        const error = translateError(response.status.main.error)
        toast.warning(
          failed
            ? tn(
                failed,
                "Main list not updated ({error}). Using the last good copy; {count} more source failed.",
                "Main list not updated ({error}). Using the last good copy; {count} more sources failed.",
                { error },
              )
            : t("Main list not updated ({error}). Using the last good copy.", { error }),
        )
      } else if (failed)
        toast.warning(
          tn(
            failed,
            "List updated ({domains} domains), but {count} source failed",
            "List updated ({domains} domains), but {count} sources failed",
            { domains: new Intl.NumberFormat(languageTag).format(response.count ?? 0) },
          ),
        )
      else
        toast.success(
          t("Adult-site list updated ({count} domains)", {
            count: new Intl.NumberFormat(languageTag).format(response.count ?? 0),
          }),
        )
      const next = await getSettings()
      if (!next.error) mergeLatest(next)
    } catch {
      toast.error(t("Could not update the adult-site list"))
    } finally {
      setUpdatingList(false)
    }
  }

  async function onExport() {
    try {
      const response = await exportSettings()
      if (wasLocked(response)) return
      if (!response?.ok || !response.backup) throw new Error("export failed")
      const blob = new Blob([JSON.stringify(response.backup, null, 2)], {
        type: "application/json",
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `fadeshade-settings-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast.success(t("Settings exported"))
    } catch {
      toast.error(t("Could not export settings"))
    }
  }

  async function onImportFile(file: File | undefined) {
    if (!file) return
    try {
      const response = await importSettings(await file.text())
      if (wasLocked(response)) return
      if (!response?.ok || !response.settings) {
        throw new Error(response?.error || "")
      }
      applySettings(response.settings)
      toast.success(t("Settings imported"))
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? t("Could not import settings: {error}", { error: translateError(error.message) })
          : t("Could not import settings"),
      )
    } finally {
      if (fileInput.current) fileInput.current.value = ""
    }
  }

  if (loading || !settings) {
    return (
      <div className="bg-background text-foreground flex min-h-screen items-center justify-center p-8">
        <HugeiconsIcon icon={Loading03Icon} className="animate-spin" />
      </div>
    )
  }

  if (lock?.locked) {
    return (
      <div className="bg-background text-foreground flex min-h-screen items-center justify-center p-5">
        <Card size="sm" className="w-full max-w-sm gap-3 py-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HugeiconsIcon icon={LockIcon} className="size-4" />
              {t("Settings are locked")}
            </CardTitle>
            <CardDescription>
              {useRecovery
                ? t(
                    "Enter the recovery code you saved when you set the passcode. It removes the passcode; your settings stay as they are.",
                  )
                : t(
                    "Enter your passcode to change settings. Cleaning history and Panic still work while locked.",
                  )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                onUnlock()
              }}
            >
              <Input
                type={useRecovery ? "text" : "password"}
                autoFocus
                autoComplete={useRecovery ? "off" : "current-password"}
                aria-label={useRecovery ? t("Recovery code") : t("Passcode")}
                placeholder={useRecovery ? "XXXX-XXXX-XXXX" : undefined}
                spellCheck={false}
                value={passcodeInput}
                onChange={(event) => setPasscodeInput(event.target.value)}
              />
              <Button type="submit" disabled={unlocking || !passcodeInput}>
                {t("Unlock")}
              </Button>
            </form>
          </CardContent>
          <CardFooter>
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground text-[11px] underline-offset-2 hover:underline"
              onClick={() => {
                setUseRecovery(!useRecovery)
                setPasscodeInput("")
              }}
            >
              {useRecovery
                ? t("Use the passcode instead")
                : t("Forgot the passcode? Use the recovery code")}
            </button>
          </CardFooter>
        </Card>
      </div>
    )
  }

  const blurControlsDisabled = !settings.blurEnabled

  return (
    <div className="bg-background text-foreground min-h-screen">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-5 md:p-8">
        <header className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src={chrome.runtime.getURL("assets/icon128.png")}
              alt=""
              className="size-9 rounded-lg"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <h1 className="text-lg font-semibold tracking-tight">Fadeshade</h1>
              <p className="text-muted-foreground text-xs leading-snug">
                {t("Control which sites appear in your history and when to blur adult content.")}
              </p>
            </div>
          </div>
          <Badge
            variant="outline"
            className="border-transparent bg-transparent px-1.5 text-[10px] font-normal text-muted-foreground"
          >
            v{version}
          </Badge>
        </header>

        {pageScripts ? null : (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("Blur and tab disguise can’t run here")}</CardTitle>
              <CardDescription>
                {t(
                  "This browser doesn’t let extensions add scripts to pages, so media blur and tab disguise do nothing. History cleanup, Panic and everything else still work.",
                )}
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {!hostAccess ? (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("Allow access to websites")}</CardTitle>
              <CardDescription>
                {t(
                  "The extension needs access to all websites to blur images and tell filtered tabs apart. Nothing is sent anywhere.",
                )}
              </CardDescription>
            </CardHeader>
            <CardFooter>
              <Button
                variant="outline"
                onClick={async () => {
                  if (await requestHostAccess()) setHostAccess(true)
                }}
              >
                {t("Allow access")}
              </Button>
            </CardFooter>
          </Card>
        ) : null}

        {historyApi ? null : (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("History cleanup isn’t available here")}</CardTitle>
              <CardDescription>
                {t(
                  "This browser doesn’t let extensions read or remove history. Blur, tab disguise and the panic button still work.",
                )}
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {incognitoAllowed === false ? (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("Not active in private windows")}</CardTitle>
              <CardDescription>
                {firefox
                  ? t(
                      "Firefox keeps add-ons out of private windows unless you allow them. Private windows don’t save history anyway, but blur and panic won’t work there. To allow it, open about:addons, choose this add-on and set “Run in Private Windows” to Allow.",
                    )
                  : t(
                      "Browsers keep extensions out of InPrivate and Incognito windows unless you allow them. Private windows don’t save history anyway, but blur and panic won’t work there. To allow it, open the extension’s details and turn on “Allow in InPrivate” (or “Allow in Incognito”).",
                    )}
              </CardDescription>
            </CardHeader>
            <CardFooter className={firefox ? "hidden" : undefined}>
              <Button
                variant="outline"
                onClick={() =>
                  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` })
                }
              >
                {t("Open extension details")}
              </Button>
            </CardFooter>
          </Card>
        ) : null}

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("General")}</CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="enabled">{t("Enable extension")}</FieldLabel>
                  <FieldDescription>
                    {t("Turn off to pause automatic history removal and media blurring.")}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="enabled"
                  className="shrink-0"
                  checked={settings.enabled}
                  onCheckedChange={(checked) =>
                    persistToggle({ enabled: checked }, { ...settings, enabled: checked })
                  }
                />
              </Field>

              {historyApi ? (
                <Field orientation="horizontal" className="justify-between gap-4">
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor="autoDeleteHistory">
                      {t("Automatically remove matching visits")}
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "Remove visits to sites on the adult-site list and sites you add. Other visits stay in your history.",
                      )}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="autoDeleteHistory"
                    className="shrink-0"
                    checked={settings.autoDeleteHistory}
                    onCheckedChange={(checked) =>
                      persistToggle(
                        { autoDeleteHistory: checked },
                        { ...settings, autoDeleteHistory: checked },
                      )
                    }
                  />
                </Field>
              ) : null}
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Privacy")}</CardTitle>
            <CardDescription>
              {t("Extra ways to keep filtered sites out of sight.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="disguiseTabs">{t("Disguise filtered tabs")}</FieldLabel>
                  <FieldDescription>
                    {t("Filtered sites show as “New Tab” with a blank icon in the tab strip.")}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="disguiseTabs"
                  className="shrink-0"
                  checked={settings.disguiseTabs}
                  onCheckedChange={(checked) =>
                    persistToggle({ disguiseTabs: checked }, { ...settings, disguiseTabs: checked })
                  }
                />
              </Field>

              {settings.disguiseTabs ? (
                <Field>
                  <FieldLabel htmlFor="disguiseTitle">
                    {t("Disguised tab title and icon")}
                  </FieldLabel>
                  <Input
                    id="disguiseTitle"
                    maxLength={60}
                    placeholder={t("New tab")}
                    value={disguiseTitle}
                    onChange={(event) => setDisguiseTitle(event.target.value)}
                    onBlur={() => {
                      if (disguiseTitle.trim() === (settings.disguiseTitle || "")) return
                      persistToggle(
                        { disguiseTitle: disguiseTitle.trim() },
                        { ...settings, disguiseTitle: disguiseTitle.trim() },
                      )
                    }}
                  />
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    size="sm"
                    spacing={2}
                    value={settings.disguiseIcon}
                    onValueChange={(value) => {
                      if (!value) return
                      const icon = value as ExtensionSettings["disguiseIcon"]
                      persistToggle({ disguiseIcon: icon }, { ...settings, disguiseIcon: icon })
                    }}
                    className="grid w-full grid-cols-3"
                  >
                    <ToggleGroupItem value="blank" className="w-full">
                      {t("Blank")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="document" className="w-full">
                      {t("Document")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="search" className="w-full">
                      {t("Search")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <FieldDescription>
                    {t(
                      "Leave the title empty to use the browser’s own “New tab”. Avoid the name of a site you don’t use, which would stand out more.",
                    )}
                  </FieldDescription>
                </Field>
              ) : null}

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="showBadge">{t("Mark filtered tabs on the icon")}</FieldLabel>
                  <FieldDescription>
                    {t("Shows a small dot on the toolbar icon while a filtered site is open.")}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="showBadge"
                  className="shrink-0"
                  checked={settings.showBadge}
                  onCheckedChange={(checked) =>
                    persistToggle({ showBadge: checked }, { ...settings, showBadge: checked })
                  }
                />
              </Field>

              {historyApi ? (
                <Field orientation="horizontal" className="justify-between gap-4">
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor="showStats">
                      {t("Show cleanup counts in the popup")}
                    </FieldLabel>
                    <FieldDescription>
                      {t("Turn off if you’d rather nobody sees how many visits were removed.")}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="showStats"
                    className="shrink-0"
                    checked={settings.showStats}
                    onCheckedChange={(checked) =>
                      persistToggle({ showStats: checked }, { ...settings, showStats: checked })
                    }
                  />
                </Field>
              ) : null}

              {contextMenusApi ? (
                <Field orientation="horizontal" className="justify-between gap-4">
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor="showContextMenu">
                      {t("Show the right-click menu")}
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "Adds this extension’s entries to the menu on every page. Turn off on a shared computer.",
                      )}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="showContextMenu"
                    className="shrink-0"
                    checked={settings.showContextMenu}
                    onCheckedChange={(checked) =>
                      persistToggle(
                        { showContextMenu: checked },
                        { ...settings, showContextMenu: checked },
                      )
                    }
                  />
                </Field>
              ) : null}

              <Field>
                <FieldContent>
                  <FieldLabel>{t("When a filtered tab closes, also clear")}</FieldLabel>
                  <FieldDescription>
                    {t(
                      "“Cache” removes saved images and pages. “Everything” also signs you out of that site. Asks for the “browsing data” permission.",
                    )}
                  </FieldDescription>
                </FieldContent>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={2}
                  value={settings.siteDataOnClose}
                  onValueChange={(value) => {
                    if (!value) return
                    const mode = value as ExtensionSettings["siteDataOnClose"]
                    toggleWithPermission("browsingData", { siteDataOnClose: mode }, mode !== "off")
                  }}
                  className={siteDataCache ? "grid w-full grid-cols-3" : "grid w-full grid-cols-2"}
                >
                  <ToggleGroupItem value="off" className="w-full">
                    {t("Nothing")}
                  </ToggleGroupItem>
                  {siteDataCache ? (
                    <ToggleGroupItem value="cache" className="w-full">
                      {t("Cache")}
                    </ToggleGroupItem>
                  ) : null}
                  <ToggleGroupItem value="all" className="w-full">
                    {t("Everything")}
                  </ToggleGroupItem>
                </ToggleGroup>
              </Field>

              {downloadsApi ? (
                <Field orientation="horizontal" className="justify-between gap-4">
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor="cleanDownloads">
                      {t("Clean the downloads list")}
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "Removes downloads from filtered sites from the browser’s download list. Files stay on disk. Asks for the “downloads” permission.",
                      )}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="cleanDownloads"
                    className="shrink-0"
                    checked={settings.cleanDownloads}
                    onCheckedChange={(checked) =>
                      toggleWithPermission("downloads", { cleanDownloads: checked }, checked)
                    }
                  />
                </Field>
              ) : null}
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Blur adult images and videos")}</CardTitle>
            <CardDescription>
              {t(
                "Images and videos on listed adult sites are blurred immediately. Other sites are checked on your device. Includes media ads.",
              )}
            </CardDescription>
            <CardAction>
              <Switch
                id="blurEnabled"
                checked={settings.blurEnabled}
                onCheckedChange={(checked) =>
                  persistToggle({ blurEnabled: checked }, { ...settings, blurEnabled: checked })
                }
              />
            </CardAction>
          </CardHeader>
          <CardContent>
            <FieldGroup
              className={blurControlsDisabled ? "pointer-events-none" : undefined}
              aria-disabled={blurControlsDisabled || undefined}
            >
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="blurUntilChecked">{t("Blur until checked")}</FieldLabel>
                  <FieldDescription>
                    {aiBlur
                      ? t(
                          "On other sites, keep images and videos blurred until the model says they’re fine, so nothing flashes on screen first. Pages look blurry for a moment while they load.",
                        )
                      : t(
                          "On other sites, keep images and videos blurred until the model says they’re fine, so nothing flashes on screen first. Pages look blurry for a moment while they load. Needs the on-device model, which this browser can’t run.",
                        )}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="blurUntilChecked"
                  className="shrink-0"
                  disabled={blurControlsDisabled || !aiBlur}
                  checked={settings.blurUntilChecked && aiBlur}
                  onCheckedChange={(checked) =>
                    persistToggle(
                      { blurUntilChecked: checked },
                      { ...settings, blurUntilChecked: checked },
                    )
                  }
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="blurIntensity">{t("Blur strength (px)")}</FieldLabel>
                <Input
                  id="blurIntensity"
                  type="number"
                  min={5}
                  max={40}
                  disabled={blurControlsDisabled}
                  className={blurControlsDisabled ? "opacity-60" : undefined}
                  value={settings.blurIntensity}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      blurIntensity: Number(event.target.value),
                    })
                  }
                />
                <FieldDescription>{t("Higher values create a stronger blur.")}</FieldDescription>
              </Field>

              <Field>
                <FieldLabel htmlFor="nsfwThreshold">{t("Detection threshold")}</FieldLabel>
                <Input
                  id="nsfwThreshold"
                  type="number"
                  min={0.5}
                  max={0.95}
                  step={0.05}
                  disabled={blurControlsDisabled}
                  className={blurControlsDisabled ? "opacity-60" : undefined}
                  value={settings.nsfwThreshold}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      nsfwThreshold: Number(event.target.value),
                    })
                  }
                />
                <FieldDescription>
                  {t("Higher values need more confidence before blurring. Range: 0.50–0.95.")}
                </FieldDescription>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Additional sites to filter")}</CardTitle>
            <CardDescription>
              {t(
                "Apply filtering even if these sites aren’t on the adult-site list. Enter one domain per line.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              value={customDomains}
              onChange={(event) => {
                dirty.current.customDomains = true
                setCustomDomains(event.target.value)
              }}
              rows={5}
              spellCheck={false}
              placeholder="example.com"
            />
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Exceptions to the adult-site list")}</CardTitle>
            <CardDescription>
              {t("Skip filtering for these adult-list sites. Enter one hostname per line.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              value={excludedSites}
              onChange={(event) => {
                dirty.current.excludedSites = true
                setExcludedSites(event.target.value)
              }}
              rows={5}
              spellCheck={false}
              placeholder="adult.example.com"
            />
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Don’t blur on these sites")}</CardTitle>
            <CardDescription>
              {t(
                "Media on these sites is never blurred. History filtering still applies. Enter one hostname per line.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              value={blurDisabledSites}
              onChange={(event) => {
                dirty.current.blurDisabledSites = true
                setBlurDisabledSites(event.target.value)
              }}
              rows={4}
              spellCheck={false}
              placeholder="photos.example.com"
            />
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Blur all media on these sites")}</CardTitle>
            <CardDescription>
              {t(
                "Every image and video on these sites starts blurred, as on filtered sites. History isn’t affected. Enter one hostname per line.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              value={alwaysBlurSites}
              onChange={(event) => {
                dirty.current.alwaysBlurSites = true
                setAlwaysBlurSites(event.target.value)
              }}
              rows={4}
              spellCheck={false}
              placeholder="forum.example.com"
            />
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Adult-site list")}</CardTitle>
            <CardDescription>
              {settings.lastBlocklistUpdate
                ? formatLastUpdated(settings.lastBlocklistUpdate)
                : t("Updates weekly.")}
              {listStatus?.main.error
                ? " " +
                  t("Last try failed: {error}.", { error: translateError(listStatus.main.error) })
                : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel htmlFor="extraBlocklists">{t("More list sources")}</FieldLabel>
              <Textarea
                id="extraBlocklists"
                value={extraBlocklists}
                onChange={(event) => {
                  dirty.current.extraBlocklists = true
                  setExtraBlocklists(event.target.value)
                  setListTests({})
                }}
                rows={3}
                spellCheck={false}
                placeholder="https://example.com/domains.txt"
              />
              <FieldDescription>
                {t(
                  "Optional. Up to 5 https links to plain-text domain lists (one domain per line, or hosts-file format). They’re downloaded when you save, and with the main list after that.",
                )}
              </FieldDescription>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={testingLists || !lines(extraBlocklists).length}
                onClick={onTestLists}
              >
                {testingLists ? t("Testing…") : t("Test these links")}
              </Button>
              {Object.keys(listTests).length ? (
                <ul className="flex flex-col gap-1" aria-label={t("Link test results")}>
                  {Object.entries(listTests).map(([url, entry]) => (
                    <li key={url} className="flex flex-col text-[11px] leading-snug">
                      <span className="text-muted-foreground truncate" title={url}>
                        {url}
                      </span>
                      {entry.error ? (
                        <span className="text-destructive">{translateError(entry.error)}</span>
                      ) : (
                        <span>
                          {tn(entry.count || 0, "Works: {count} domain", "Works: {count} domains")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {listStatus && Object.keys(listStatus.extras).length ? (
                <ul className="flex flex-col gap-1" aria-label={t("List sources")}>
                  {Object.entries(listStatus.extras).map(([url, entry]) => (
                    <li key={url} className="flex flex-col text-[11px] leading-snug">
                      <span className="text-muted-foreground truncate" title={url}>
                        {url}
                      </span>
                      {entry.error ? (
                        <span className="text-destructive">
                          {translateError(entry.error)}
                          {entry.kept
                            ? " " +
                              tn(
                                entry.kept,
                                "Using the last good copy ({count} domain).",
                                "Using the last good copy ({count} domains).",
                              )
                            : ""}
                        </span>
                      ) : (
                        <span>{tn(entry.count || 0, "{count} domain", "{count} domains")}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Field>
          </CardContent>
          <CardFooter>
            <Button variant="outline" disabled={updatingList} onClick={onUpdateBlocklist}>
              {updatingList ? (
                <HugeiconsIcon
                  icon={Loading03Icon}
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
              )}
              {t("Update adult-site list")}
            </Button>
          </CardFooter>
        </Card>

        {mobile ? null : (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("Keyboard shortcuts")}</CardTitle>
              <CardDescription>{t("Work from any tab without opening the popup.")}</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-2">
                {shortcuts.map((shortcut) => (
                  <li
                    key={shortcut.name}
                    className="flex items-center justify-between gap-4 text-xs"
                  >
                    <span>{shortcut.description}</span>
                    <kbd className="bg-muted text-muted-foreground shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px]">
                      {shortcut.shortcut || t("Not set")}
                    </kbd>
                  </li>
                ))}
              </ul>
            </CardContent>
            <CardFooter>
              <Button
                variant="outline"
                onClick={() => chrome.tabs.create({ url: "chrome://extensions/shortcuts" })}
              >
                <HugeiconsIcon icon={KeyboardIcon} data-icon="inline-start" />
                {t("Change shortcuts")}
              </Button>
            </CardFooter>
          </Card>
        )}

        {historyApi ? (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>{t("Search cleanup")}</CardTitle>
              <CardDescription>
                {t("Remove searches for filtered sites from your history, too.")}
              </CardDescription>
              <CardAction>
                <Switch
                  id="cleanSearches"
                  aria-label={t("Remove matching searches")}
                  checked={settings.cleanSearches}
                  onCheckedChange={(checked) =>
                    persistToggle(
                      { cleanSearches: checked },
                      { ...settings, cleanSearches: checked },
                    )
                  }
                />
              </CardAction>
            </CardHeader>
            <CardContent>
              <Field>
                <FieldLabel htmlFor="searchKeywords">
                  {t("Also remove searches containing")}
                </FieldLabel>
                <Textarea
                  id="searchKeywords"
                  value={searchKeywords}
                  onChange={(event) => {
                    dirty.current.searchKeywords = true
                    setSearchKeywords(event.target.value)
                    setPreview(null)
                  }}
                  rows={3}
                  spellCheck={false}
                  placeholder={t("one word or phrase per line")}
                />
                <FieldDescription>
                  {t(
                    "A search is removed when it names a filtered site or contains one of these words. Words match whole, with the usual endings; end one with * to match any ending (porn* finds pornstar). In Chinese, Japanese, Korean and Thai a word is found anywhere, even inside a longer word. Works on Google, Bing, DuckDuckGo, Yahoo, Yandex, Ecosia, Brave, Startpage, Baidu, Qwant, Kagi and Naver, and in YouTube and Reddit searches. Words are stored only on this device.",
                  )}
                </FieldDescription>
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={previewing}
                  onClick={onPreviewSearches}
                >
                  {previewing ? t("Looking…") : t("Preview what would be removed")}
                </Button>
                {preview ? (
                  <div
                    className="flex flex-col gap-1.5 text-[11px] leading-snug"
                    aria-live="polite"
                  >
                    <span>
                      {preview.count
                        ? settings.cleanSearches
                          ? tn(
                              preview.count,
                              "{count} search from the last {days} days matches. New searches like these are removed as you search; older ones stay until you remove them.",
                              "{count} searches from the last {days} days match. New searches like these are removed as you search; older ones stay until you remove them.",
                              { days: preview.days },
                            )
                          : tn(
                              preview.count,
                              "{count} search from the last {days} days matches. Turning this on removes new searches like these; older ones stay until you remove them.",
                              "{count} searches from the last {days} days match. Turning this on removes new searches like these; older ones stay until you remove them.",
                              { days: preview.days },
                            )
                        : t("Nothing from the last {days} days matches.", { days: preview.days })}
                    </span>
                    {preview.count ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={cleaningSearches}
                          onClick={onCleanSearchesNow}
                        >
                          {cleaningSearches ? t("Removing…") : t("Remove these now")}
                        </Button>
                        {preview.queries.length ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-expanded={showExamples}
                            onClick={() => setShowExamples((value) => !value)}
                          >
                            {showExamples ? t("Hide examples") : t("Show examples")}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    {showExamples && preview.queries.length ? (
                      <ul className="text-muted-foreground list-disc pl-4">
                        {preview.queries.map((query) => (
                          <li key={query} className="truncate">
                            {query}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </Field>
            </CardContent>
          </Card>
        ) : null}

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Panic button")}</CardTitle>
            <CardDescription>
              {historyApi
                ? t(
                    "What Panic does besides closing filtered tabs and cleaning the last 24 hours of history.",
                  )
                : t("What Panic does besides closing filtered tabs.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicSafeBuiltin">
                    {t("Use the built-in quiet page")}
                  </FieldLabel>
                  <FieldDescription>
                    {t(
                      "A plain page titled “New Tab” that shows the time. It needs no internet and leaves nothing in your history.",
                    )}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="panicSafeBuiltin"
                  className="shrink-0"
                  checked={settings.panicSafeBuiltin}
                  onCheckedChange={(checked) =>
                    persistToggle(
                      { panicSafeBuiltin: checked },
                      { ...settings, panicSafeBuiltin: checked },
                    )
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="panicSafeUrl">{t("Or open this page instead")}</FieldLabel>
                <Input
                  id="panicSafeUrl"
                  disabled={settings.panicSafeBuiltin}
                  type="url"
                  inputMode="url"
                  spellCheck={false}
                  placeholder={t("https://news.example.com (blank: a new tab)")}
                  value={panicSafeUrl}
                  onChange={(event) => {
                    dirty.current.panicSafeUrl = true
                    setPanicSafeUrl(event.target.value)
                  }}
                />
              </Field>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicCloseFlagged">
                    {t("Close tabs with blurred media")}
                  </FieldLabel>
                  <FieldDescription>
                    {t(
                      "Also close tabs where something was blurred, even on sites you don’t filter. The pages those tabs showed are remembered until then; turning this off forgets them.",
                    )}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="panicCloseFlagged"
                  className="shrink-0"
                  checked={settings.panicCloseFlagged}
                  onCheckedChange={(checked) =>
                    persistToggle(
                      { panicCloseFlagged: checked },
                      { ...settings, panicCloseFlagged: checked },
                    )
                  }
                />
              </Field>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicMute">{t("Mute other tabs")}</FieldLabel>
                  <FieldDescription>{t("Silence any tab still playing sound.")}</FieldDescription>
                </FieldContent>
                <Switch
                  id="panicMute"
                  className="shrink-0"
                  checked={settings.panicMute}
                  onCheckedChange={(checked) =>
                    persistToggle({ panicMute: checked }, { ...settings, panicMute: checked })
                  }
                />
              </Field>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicShowSafe">
                    {t("Always switch to the safe page")}
                  </FieldLabel>
                  <FieldDescription>
                    {t(
                      "Open the safe page above (or a new tab) in front, even when other tabs stay open.",
                    )}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="panicShowSafe"
                  className="shrink-0"
                  checked={settings.panicShowSafe}
                  onCheckedChange={(checked) =>
                    persistToggle(
                      { panicShowSafe: checked },
                      { ...settings, panicShowSafe: checked },
                    )
                  }
                />
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Passcode")}</CardTitle>
            <CardDescription>
              {lock?.enabled
                ? tn(
                    settings.lockMinutes,
                    "Settings are locked with a passcode. They stay unlocked for {count} minute after you enter it.",
                    "Settings are locked with a passcode. They stay unlocked for {count} minutes after you enter it.",
                  )
                : t(
                    "Lock settings so a quick look can’t turn filtering off. It keeps casual hands out; it isn’t strong security.",
                  )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {recoveryCode ? (
              <div className="bg-muted/50 flex flex-col gap-1.5 rounded-lg px-3 py-2" role="status">
                <span className="text-xs font-medium">{t("Your recovery code")}</span>
                <code className="font-mono text-sm tracking-wider select-all">{recoveryCode}</code>
                <span className="text-muted-foreground text-[11px] leading-snug">
                  {t(
                    "Write it down somewhere safe. If you forget the passcode, this code removes it. It’s shown only now.",
                  )}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(recoveryCode)
                        .then(() => toast.success(t("Copied")))
                        .catch(() => toast.error(t("Could not copy")))
                    }
                  >
                    {t("Copy")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRecoveryCode("")}>
                    {t("I’ve saved it")}
                  </Button>
                </div>
              </div>
            ) : null}
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                onSetPasscode()
              }}
            >
              <Input
                type="password"
                autoComplete="new-password"
                aria-label={lock?.enabled ? t("New passcode") : t("Passcode")}
                placeholder={lock?.enabled ? t("New passcode") : t("At least 4 characters")}
                className="min-w-0 flex-1"
                value={newPasscode}
                onChange={(event) => setNewPasscode(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={!newPasscode}>
                {lock?.enabled ? t("Change") : t("Set passcode")}
              </Button>
            </form>
            {lock?.enabled ? (
              <Field>
                <FieldLabel>{t("Lock again after")}</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={2}
                  value={String(settings.lockMinutes)}
                  onValueChange={(value) => {
                    if (!value) return
                    const minutes = Number(value)
                    persistToggle({ lockMinutes: minutes }, { ...settings, lockMinutes: minutes })
                  }}
                  className="grid w-full grid-cols-4"
                  aria-label={t("Lock again after")}
                >
                  {[1, 5, 10, 30].map((minutes) => (
                    <ToggleGroupItem key={minutes} value={String(minutes)} className="w-full">
                      {t("{minutes} min", { minutes })}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
            ) : null}
          </CardContent>
          {lock?.enabled ? (
            <CardFooter className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={onLockNow}>
                <HugeiconsIcon icon={LockIcon} data-icon="inline-start" />
                {t("Lock now")}
              </Button>
              <Button variant="ghost" onClick={() => onSetPasscode(true)}>
                {t("Remove passcode")}
              </Button>
            </CardFooter>
          ) : null}
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>{t("Backup")}</CardTitle>
            <CardDescription>
              {t(
                "Save your switches and site lists to a file, or restore them on another browser. Your history is never included.",
              )}
            </CardDescription>
          </CardHeader>
          <CardFooter className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onExport}>
              <HugeiconsIcon icon={Download01Icon} data-icon="inline-start" />
              {t("Export settings")}
            </Button>
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <HugeiconsIcon icon={Upload01Icon} data-icon="inline-start" />
              {t("Import settings")}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) => onImportFile(event.target.files?.[0])}
            />
          </CardFooter>
        </Card>

        <SelfCheckCard />

        <div className="flex justify-end">
          <Button disabled={saving} onClick={onSave}>
            {saving ? (
              <HugeiconsIcon
                icon={Loading03Icon}
                data-icon="inline-start"
                className="animate-spin"
              />
            ) : null}
            {t("Save settings")}
          </Button>
        </div>

        <FooterLinks className="pb-1" />
      </div>
    </div>
  )
}
