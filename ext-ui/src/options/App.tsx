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
  updateBlocklist,
  updateSettings,
  type BlocklistStatus,
  type ExtensionSettings,
  type LockState,
  type Shortcut,
} from "@/lib/extension"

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
  const datePart = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
  const timePart = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })
  return `Last updated: ${datePart} at ${timePart}`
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
    toast.error("Settings locked again. Enter your passcode to keep editing.")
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
      if (state.recovered) toast.success("Passcode removed. Set a new one below if you like.")
      // Whatever was typed before the lock came back is kept, ready to save.
      const latest = await getSettings()
      if (!latest.error) mergeLatest(latest)
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Could not unlock")
    } finally {
      setUnlocking(false)
    }
  }

  async function onSetPasscode(remove = false) {
    const value = remove ? "" : newPasscode
    if (!remove && value.length < 4) {
      toast.error("Use at least 4 characters")
      return
    }
    try {
      const state = await setPasscode(value)
      if (state.error) throw new Error(state.error)
      setLock(state)
      setNewPasscode("")
      setRecoveryCode(state.recoveryCode || "")
      toast.success(remove ? "Passcode removed" : "Passcode saved")
    } catch (error) {
      toast.error(
        error instanceof Error && error.message ? error.message : "Could not save passcode",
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
      toast.error("Could not look through your searches")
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
          ? `Removed ${new Intl.NumberFormat().format(response.deleted)} ${response.deleted === 1 ? "search" : "searches"}`
          : "Nothing to remove",
      )
    } catch {
      toast.error("Could not remove those searches")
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
          error: "Could not test this link",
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
      .catch(() => toast.error("Could not load settings"))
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
        toast.error("Permission not granted, so this stays off")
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
      toast.error("Could not save setting")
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
            ? `Settings saved, but only the first 200 words are kept; ${dropped} ${dropped === 1 ? "was" : "were"} left out.`
            : `Settings saved, but ${dropped} ${dropped === 1 ? "word was" : "words were"} left out: too short (under 3 letters, or 2 in Chinese, Japanese, Korean or Thai), too long, or a repeat.`,
        )
      else toast.success("Settings saved")
      // New list sources are downloaded straight away; show how they did.
      if (patch.extraBlocklists) void onUpdateBlocklist()
    } catch {
      toast.error("Could not save settings")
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
      if (response.status?.main.error)
        toast.warning(
          `Main list not updated (${response.status.main.error}). Using the last good copy${failed ? `; ${failed} more ${failed === 1 ? "source" : "sources"} failed` : ""}.`,
        )
      else if (failed)
        toast.warning(
          `List updated (${response.count} domains), but ${failed} ${failed === 1 ? "source" : "sources"} failed`,
        )
      else toast.success(`Adult-site list updated (${response.count} domains)`)
      const next = await getSettings()
      if (!next.error) mergeLatest(next)
    } catch {
      toast.error("Could not update the adult-site list")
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
      link.download = `nsfw-safe-history-settings-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast.success("Settings exported")
    } catch {
      toast.error("Could not export settings")
    }
  }

  async function onImportFile(file: File | undefined) {
    if (!file) return
    try {
      const response = await importSettings(await file.text())
      if (wasLocked(response)) return
      if (!response?.ok || !response.settings) {
        throw new Error(response?.error || "import failed")
      }
      applySettings(response.settings)
      toast.success("Settings imported")
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? `Could not import settings: ${error.message}`
          : "Could not import settings",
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
              Settings are locked
            </CardTitle>
            <CardDescription>
              {useRecovery
                ? "Enter the recovery code you saved when you set the passcode. It removes the passcode; your settings stay as they are."
                : "Enter your passcode to change settings. Cleaning history and Panic still work while locked."}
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
                aria-label={useRecovery ? "Recovery code" : "Passcode"}
                placeholder={useRecovery ? "XXXX-XXXX-XXXX" : undefined}
                spellCheck={false}
                value={passcodeInput}
                onChange={(event) => setPasscodeInput(event.target.value)}
              />
              <Button type="submit" disabled={unlocking || !passcodeInput}>
                Unlock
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
                ? "Use the passcode instead"
                : "Forgot the passcode? Use the recovery code"}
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
              <h1 className="text-lg font-semibold tracking-tight">NSFW Safe History</h1>
              <p className="text-muted-foreground text-xs leading-snug">
                Control which sites appear in your history and when to blur adult content.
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
              <CardTitle>Blur and tab disguise can’t run here</CardTitle>
              <CardDescription>
                This browser doesn’t let extensions add scripts to pages, so media blur and tab
                disguise do nothing. History cleanup, Panic and everything else still work.
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {incognitoAllowed === false ? (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>Not active in private windows</CardTitle>
              <CardDescription>
                Browsers keep extensions out of InPrivate and Incognito windows unless you allow
                them. Private windows don’t save history anyway, but blur and panic won’t work
                there. To allow it, open the extension’s details and turn on “Allow in InPrivate”
                (or “Allow in Incognito”).
              </CardDescription>
            </CardHeader>
            <CardFooter>
              <Button
                variant="outline"
                onClick={() =>
                  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` })
                }
              >
                Open extension details
              </Button>
            </CardFooter>
          </Card>
        ) : null}

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>General</CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="enabled">Enable extension</FieldLabel>
                  <FieldDescription>
                    Turn off to pause automatic history removal and media blurring.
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

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="autoDeleteHistory">
                    Automatically remove matching visits
                  </FieldLabel>
                  <FieldDescription>
                    Remove visits to sites on the adult-site list and sites you add. Other visits
                    stay in your history.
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
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Privacy</CardTitle>
            <CardDescription>Extra ways to keep filtered sites out of sight.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="disguiseTabs">Disguise filtered tabs</FieldLabel>
                  <FieldDescription>
                    Filtered sites show as “New Tab” with a blank icon in the tab strip.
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
                  <FieldLabel htmlFor="disguiseTitle">Disguised tab title and icon</FieldLabel>
                  <Input
                    id="disguiseTitle"
                    maxLength={60}
                    placeholder="New tab"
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
                      Blank
                    </ToggleGroupItem>
                    <ToggleGroupItem value="document" className="w-full">
                      Document
                    </ToggleGroupItem>
                    <ToggleGroupItem value="search" className="w-full">
                      Search
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <FieldDescription>
                    Leave the title empty to use the browser’s own “New tab”. Avoid the name of a
                    site you don’t use, which would stand out more.
                  </FieldDescription>
                </Field>
              ) : null}

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="showBadge">Mark filtered tabs on the icon</FieldLabel>
                  <FieldDescription>
                    Shows a small dot on the toolbar icon while a filtered site is open.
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

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="showStats">Show cleanup counts in the popup</FieldLabel>
                  <FieldDescription>
                    Turn off if you’d rather nobody sees how many visits were removed.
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

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="showContextMenu">Show the right-click menu</FieldLabel>
                  <FieldDescription>
                    Adds this extension’s entries to the menu on every page. Turn off on a shared
                    computer.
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

              <Field>
                <FieldContent>
                  <FieldLabel>When a filtered tab closes, also clear</FieldLabel>
                  <FieldDescription>
                    “Cache” removes saved images and pages. “Everything” also signs you out of that
                    site. Asks for the “browsing data” permission.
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
                  className="grid w-full grid-cols-3"
                >
                  <ToggleGroupItem value="off" className="w-full">
                    Nothing
                  </ToggleGroupItem>
                  <ToggleGroupItem value="cache" className="w-full">
                    Cache
                  </ToggleGroupItem>
                  <ToggleGroupItem value="all" className="w-full">
                    Everything
                  </ToggleGroupItem>
                </ToggleGroup>
              </Field>

              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="cleanDownloads">Clean the downloads list</FieldLabel>
                  <FieldDescription>
                    Removes downloads from filtered sites from the browser’s download list. Files
                    stay on disk. Asks for the “downloads” permission.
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
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Blur adult images and videos</CardTitle>
            <CardDescription>
              Images and videos on listed adult sites are blurred immediately. Other sites are
              checked on your device. Includes media ads.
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
                  <FieldLabel htmlFor="blurUntilChecked">Blur until checked</FieldLabel>
                  <FieldDescription>
                    On other sites, keep images and videos blurred until the model says they’re
                    fine, so nothing flashes on screen first. Pages look blurry for a moment while
                    they load.
                    {aiBlur ? "" : " Needs the on-device model, which this browser can’t run."}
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
                <FieldLabel htmlFor="blurIntensity">Blur strength (px)</FieldLabel>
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
                <FieldDescription>Higher values create a stronger blur.</FieldDescription>
              </Field>

              <Field>
                <FieldLabel htmlFor="nsfwThreshold">Detection threshold</FieldLabel>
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
                  Higher values need more confidence before blurring. Range: 0.50–0.95.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Additional sites to filter</CardTitle>
            <CardDescription>
              Apply filtering even if these sites aren’t on the adult-site list. Enter one domain
              per line.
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
            <CardTitle>Exceptions to the adult-site list</CardTitle>
            <CardDescription>
              Skip filtering for these adult-list sites. Enter one hostname per line.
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
            <CardTitle>Don’t blur on these sites</CardTitle>
            <CardDescription>
              Media on these sites is never blurred. History filtering still applies. Enter one
              hostname per line.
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
            <CardTitle>Blur all media on these sites</CardTitle>
            <CardDescription>
              Every image and video on these sites starts blurred, as on filtered sites. History
              isn’t affected. Enter one hostname per line.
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
            <CardTitle>Adult-site list</CardTitle>
            <CardDescription>
              {settings.lastBlocklistUpdate
                ? formatLastUpdated(settings.lastBlocklistUpdate)
                : "Updates weekly."}
              {listStatus?.main.error ? ` Last try failed: ${listStatus.main.error}.` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel htmlFor="extraBlocklists">More list sources</FieldLabel>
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
                Optional. Up to 5 https links to plain-text domain lists (one domain per line, or
                hosts-file format). They’re downloaded when you save, and with the main list after
                that.
              </FieldDescription>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={testingLists || !lines(extraBlocklists).length}
                onClick={onTestLists}
              >
                {testingLists ? "Testing…" : "Test these links"}
              </Button>
              {Object.keys(listTests).length ? (
                <ul className="flex flex-col gap-1" aria-label="Link test results">
                  {Object.entries(listTests).map(([url, entry]) => (
                    <li key={url} className="flex flex-col text-[11px] leading-snug">
                      <span className="text-muted-foreground truncate" title={url}>
                        {url}
                      </span>
                      {entry.error ? (
                        <span className="text-destructive">{entry.error}</span>
                      ) : (
                        <span>
                          Works: {new Intl.NumberFormat().format(entry.count || 0)} domains
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {listStatus && Object.keys(listStatus.extras).length ? (
                <ul className="flex flex-col gap-1" aria-label="List sources">
                  {Object.entries(listStatus.extras).map(([url, entry]) => (
                    <li key={url} className="flex flex-col text-[11px] leading-snug">
                      <span className="text-muted-foreground truncate" title={url}>
                        {url}
                      </span>
                      {entry.error ? (
                        <span className="text-destructive">
                          {entry.error}
                          {entry.kept ? ` Using the last good copy (${entry.kept} domains).` : ""}
                        </span>
                      ) : (
                        <span>{new Intl.NumberFormat().format(entry.count || 0)} domains</span>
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
              Update adult-site list
            </Button>
          </CardFooter>
        </Card>

        {mobile ? null : (
          <Card size="sm" className="gap-3 py-3">
            <CardHeader>
              <CardTitle>Keyboard shortcuts</CardTitle>
              <CardDescription>Work from any tab without opening the popup.</CardDescription>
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
                      {shortcut.shortcut || "Not set"}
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
                Change shortcuts
              </Button>
            </CardFooter>
          </Card>
        )}

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Search cleanup</CardTitle>
            <CardDescription>
              Remove searches for filtered sites from your history, too.
            </CardDescription>
            <CardAction>
              <Switch
                id="cleanSearches"
                aria-label="Remove matching searches"
                checked={settings.cleanSearches}
                onCheckedChange={(checked) =>
                  persistToggle({ cleanSearches: checked }, { ...settings, cleanSearches: checked })
                }
              />
            </CardAction>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel htmlFor="searchKeywords">Also remove searches containing</FieldLabel>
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
                placeholder="one word or phrase per line"
              />
              <FieldDescription>
                A search is removed when it names a filtered site or contains one of these words.
                Words match whole, with the usual endings; end one with * to match any ending (porn*
                finds pornstar). In Chinese, Japanese, Korean and Thai a word is found anywhere,
                even inside a longer word. Works on Google, Bing, DuckDuckGo, Yahoo, Yandex, Ecosia,
                Brave, Startpage, Baidu, Qwant, Kagi and Naver, and in YouTube and Reddit searches.
                Words are stored only on this device.
              </FieldDescription>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={previewing}
                onClick={onPreviewSearches}
              >
                {previewing ? "Looking…" : "Preview what would be removed"}
              </Button>
              {preview ? (
                <div className="flex flex-col gap-1.5 text-[11px] leading-snug" aria-live="polite">
                  <span>
                    {preview.count
                      ? `${new Intl.NumberFormat().format(preview.count)} ${preview.count === 1 ? "search" : "searches"} from the last ${preview.days} days ${preview.count === 1 ? "matches" : "match"}. ${settings.cleanSearches ? "New searches like these are removed as you search;" : "Turning this on removes new searches like these;"} older ones stay until you remove them.`
                      : `Nothing from the last ${preview.days} days matches.`}
                  </span>
                  {preview.count ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={cleaningSearches}
                        onClick={onCleanSearchesNow}
                      >
                        {cleaningSearches ? "Removing…" : "Remove these now"}
                      </Button>
                      {preview.queries.length ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-expanded={showExamples}
                          onClick={() => setShowExamples((value) => !value)}
                        >
                          {showExamples ? "Hide examples" : "Show examples"}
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

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Panic button</CardTitle>
            <CardDescription>
              What Panic does besides closing filtered tabs and cleaning the last 24 hours of
              history.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicSafeBuiltin">Use the built-in quiet page</FieldLabel>
                  <FieldDescription>
                    A plain page titled “New Tab” that shows the time. It needs no internet and
                    leaves nothing in your history.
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
                <FieldLabel htmlFor="panicSafeUrl">Or open this page instead</FieldLabel>
                <Input
                  id="panicSafeUrl"
                  disabled={settings.panicSafeBuiltin}
                  type="url"
                  inputMode="url"
                  spellCheck={false}
                  placeholder="https://news.example.com (blank: a new tab)"
                  value={panicSafeUrl}
                  onChange={(event) => {
                    dirty.current.panicSafeUrl = true
                    setPanicSafeUrl(event.target.value)
                  }}
                />
              </Field>
              <Field orientation="horizontal" className="justify-between gap-4">
                <FieldContent className="min-w-0">
                  <FieldLabel htmlFor="panicCloseFlagged">Close tabs with blurred media</FieldLabel>
                  <FieldDescription>
                    Also close tabs where something was blurred, even on sites you don’t filter. The
                    pages those tabs showed are remembered until then; turning this off forgets
                    them.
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
                  <FieldLabel htmlFor="panicMute">Mute other tabs</FieldLabel>
                  <FieldDescription>Silence any tab still playing sound.</FieldDescription>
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
                  <FieldLabel htmlFor="panicShowSafe">Always switch to the safe page</FieldLabel>
                  <FieldDescription>
                    Open the safe page above (or a new tab) in front, even when other tabs stay
                    open.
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
            <CardTitle>Passcode</CardTitle>
            <CardDescription>
              {lock?.enabled
                ? `Settings are locked with a passcode. They stay unlocked for ${settings.lockMinutes} ${settings.lockMinutes === 1 ? "minute" : "minutes"} after you enter it.`
                : "Lock settings so a quick look can’t turn filtering off. It keeps casual hands out; it isn’t strong security."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {recoveryCode ? (
              <div className="bg-muted/50 flex flex-col gap-1.5 rounded-lg px-3 py-2" role="status">
                <span className="text-xs font-medium">Your recovery code</span>
                <code className="font-mono text-sm tracking-wider select-all">{recoveryCode}</code>
                <span className="text-muted-foreground text-[11px] leading-snug">
                  Write it down somewhere safe. If you forget the passcode, this code removes it.
                  It’s shown only now.
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(recoveryCode)
                        .then(() => toast.success("Copied"))
                        .catch(() => toast.error("Could not copy"))
                    }
                  >
                    Copy
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRecoveryCode("")}>
                    I’ve saved it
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
                aria-label={lock?.enabled ? "New passcode" : "Passcode"}
                placeholder={lock?.enabled ? "New passcode" : "At least 4 characters"}
                className="min-w-0 flex-1"
                value={newPasscode}
                onChange={(event) => setNewPasscode(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={!newPasscode}>
                {lock?.enabled ? "Change" : "Set passcode"}
              </Button>
            </form>
            {lock?.enabled ? (
              <Field>
                <FieldLabel>Lock again after</FieldLabel>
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
                  aria-label="Lock again after"
                >
                  {[1, 5, 10, 30].map((minutes) => (
                    <ToggleGroupItem key={minutes} value={String(minutes)} className="w-full">
                      {minutes} min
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
                Lock now
              </Button>
              <Button variant="ghost" onClick={() => onSetPasscode(true)}>
                Remove passcode
              </Button>
            </CardFooter>
          ) : null}
        </Card>

        <Card size="sm" className="gap-3 py-3">
          <CardHeader>
            <CardTitle>Backup</CardTitle>
            <CardDescription>
              Save your switches and site lists to a file, or restore them on another browser. Your
              history is never included.
            </CardDescription>
          </CardHeader>
          <CardFooter className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onExport}>
              <HugeiconsIcon icon={Download01Icon} data-icon="inline-start" />
              Export settings
            </Button>
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <HugeiconsIcon icon={Upload01Icon} data-icon="inline-start" />
              Import settings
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
            Save settings
          </Button>
        </div>

        <FooterLinks className="pb-1" />
      </div>
    </div>
  )
}
