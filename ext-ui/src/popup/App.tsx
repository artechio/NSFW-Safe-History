import { useEffect, useMemo, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Alert02Icon,
  Delete02Icon,
  Flag02Icon,
  Loading03Icon,
  PauseIcon,
  Settings02Icon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"

import { FooterLinks } from "@/components/footer-links"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  clearHistory,
  explainSite,
  getActivePage,
  getLockState,
  getSiteStatus,
  getSettings,
  getReportUrl,
  getStats,
  isMobileBrowser,
  onSettingsChanged,
  panic,
  previewPanic,
  getWelcome,
  dismissWelcome,
  resume,
  snooze,
  setSiteBlurMode,
  setSiteFilter,
  updateSettings,
  type BlurMode,
  type SiteExplanation,
  type CleanRange,
  type SiteStatus,
  type Stats,
  type PanicPreview,
  type Welcome,
} from "@/lib/extension"
import { languageTag, t, tn } from "@/lib/i18n"

// Plain-language lines for "Why?", one per rule that applies.
function timeOf(at: number) {
  return new Date(at).toLocaleTimeString(languageTag, { hour: "numeric", minute: "2-digit" })
}

function explanationLines(why: SiteExplanation): string[] {
  const lines: string[] = []
  if (why.exceptionEntry)
    lines.push(
      t("In your exceptions ({site}), so it isn’t filtered.", { site: why.exceptionEntry }),
    )
  else if (why.customEntry)
    lines.push(t("You added {site} to the sites to filter.", { site: why.customEntry }))
  else if (why.listEntry)
    lines.push(t("On the adult-site list as {site}.", { site: why.listEntry }))
  else lines.push(t("Not on any list, so visits stay in your history."))
  if (why.filtered)
    lines.push(
      why.history
        ? t("Visits are removed from history as you browse.")
        : why.pausedUntil
          ? t("Paused until {time}, so visits stay for now.", { time: timeOf(why.pausedUntil) })
          : why.enabled === false
            ? t("The extension is off, so visits stay in your history.")
            : t("Automatic removal is off; use Remove matching visits."),
    )
  const blur: Record<string, string> = {
    extension: t("The extension is off, so nothing is blurred."),
    switch: t("Blur is switched off."),
    never: t("Blur is off for this site ({site}).", { site: why.neverEntry || "" }),
    filtered: t("Every image and video is blurred because the site is filtered."),
    allMedia: t("Every image and video is blurred: “All media” is set for {site}.", {
      site: why.allEntry || "",
    }),
    model: t("Images and videos are checked on your device; only flagged ones are blurred."),
    untilChecked: t(
      "Images and videos stay blurred until checked on your device; flagged ones stay blurred.",
    ),
    noModel: t("This browser can’t run the on-device model, so nothing is blurred here."),
  }
  if (why.blurReason && blur[why.blurReason]) lines.push(blur[why.blurReason])
  return lines
}

function formatCount(value: number) {
  return new Intl.NumberFormat(languageTag).format(value)
}

// "Closes 2 tabs · removes 14 pages" — counts only, worked out when the popup opens.
function previewLine(preview: PanicPreview | null) {
  // Without a history API (Firefox for Android) Panic only closes tabs.
  if (preview?.history === false) {
    const open = Number(preview.tabs) || 0
    if (!preview.ok || preview.hidden) return t("Closes filtered tabs.")
    return open
      ? t("Closes {tabs}.", { tabs: tn(open, "{count} tab", "{count} tabs") })
      : t("No tabs to close.")
  }
  if (!preview?.ok || preview.hidden) return t("Closes filtered tabs and cleans the last 24 hours.")
  const count = Number(preview.tabs) || 0
  const pageCount = Number(preview.pages) || 0
  const tabs = tn(count, "{count} tab", "{count} tabs")
  const pages = tn(pageCount, "{count} page", "{count} pages")
  if (count && pageCount)
    return t("Closes {tabs} · removes {pages} from the last 24 hours.", { tabs, pages })
  if (count) return t("Closes {tabs} · history is clean.", { tabs })
  if (pageCount) return t("No tabs to close · removes {pages} from the last 24 hours.", { pages })
  return t("No tabs to close · history is clean.")
}

// "Until restart" isn't offered on phones: the system restarts the browser often, so the pause
// could end within minutes.
const SNOOZE_CHOICES: { value: number | "restart"; label: () => string; desktopOnly?: boolean }[] =
  [
    { value: 15, label: () => t("15 min") },
    { value: 60, label: () => t("1 hour") },
    { value: "restart", label: () => t("Until restart"), desktopOnly: true },
  ]

export function PopupApp() {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [host, setHost] = useState("")
  const [pageSupported, setPageSupported] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [filterSite, setFilterSite] = useState(false)
  const [blurEnabled, setBlurEnabled] = useState(false)
  const [range, setRange] = useState<CleanRange>("week")
  const [stats, setStats] = useState<Stats | null>(null)
  const [showStats, setShowStats] = useState(true)
  const [siteBlur, setSiteBlurState] = useState<BlurMode>("auto")
  const [locked, setLocked] = useState(false)
  const [why, setWhy] = useState<SiteExplanation | null>(null)
  const [aiBlur, setAiBlur] = useState(true)
  const [confirmAll, setConfirmAll] = useState(false)
  const [panicking, setPanicking] = useState(false)
  const [pausedUntil, setPausedUntil] = useState(0)
  const [pauseOnRestart, setPauseOnRestart] = useState(false)
  const [pauseChoices, setPauseChoices] = useState(false)
  const [preview, setPreview] = useState<PanicPreview | null>(null)
  // Firefox for Android has no history API: no cleanup controls or counts there.
  const noHistory = preview?.history === false
  const [welcome, setWelcome] = useState<Welcome | null>(null)
  const version = useMemo(() => chrome.runtime.getManifest().version, [])
  const mobile = useMemo(isMobileBrowser, [])

  useEffect(() => {
    Promise.all([getSettings(), getActivePage()])
      .then(async ([settings, page]) => {
        if (settings.error) throw new Error(settings.error)
        setHost(page.hostname)
        setPageSupported(page.supported)
        setEnabled(Boolean(settings.enabled))
        setPausedUntil(Number(settings.pausedUntil) || 0)
        setPauseOnRestart(Boolean(settings.pauseEndsOnRestart))
        setBlurEnabled(Boolean(settings.blurEnabled))
        setRange(settings.lastCleanRange || "week")
        setShowStats(settings.showStats !== false)
        const status = await getSiteStatus(page.supported ? page.hostname : "")
        if (status.error) throw new Error(status.error)
        setAiBlur(status.aiBlur !== false)
        applyStatus(page.supported && page.hostname ? status : null)
      })
      .catch(() => toast.error(t("Could not load settings")))
      .finally(() => setLoading(false))
    getLockState()
      .then((state) => setLocked(Boolean(state.locked)))
      .catch(() => {})
    getStats()
      .then((response) => {
        if (!response.error) setStats(response)
      })
      .catch(() => {})
    refreshPreview()
    getWelcome().then(setWelcome)
  }, [])

  function refreshPreview() {
    previewPanic()
      .then(setPreview)
      .catch(() => setPreview(null))
  }

  function onDismissWelcome() {
    setWelcome(null)
    dismissWelcome()
  }

  function applyStatus(status: SiteStatus | null) {
    setFilterSite(Boolean(status?.filterActive))
    setSiteBlurState(status?.blurDisabled ? "never" : status?.alwaysBlur ? "always" : "auto")
  }

  useEffect(() => {
    function onStatsChanged(
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string,
    ) {
      if (area !== "local" || !changes.stats) return
      getStats()
        .then((response) => {
          if (!response.error) setStats(response)
        })
        .catch(() => {})
    }
    chrome.storage.onChanged.addListener(onStatsChanged)
    const stopSettings = onSettingsChanged(() => {
      getSiteStatus(host)
        .then((status) => {
          if (status.error) return
          setEnabled(Boolean(status.enabled))
          setPausedUntil(Number(status.pausedUntil) || 0)
          setPauseOnRestart(Boolean(status.pauseEndsOnRestart))
          setBlurEnabled(Boolean(status.blurEnabled))
          setShowStats(status.showStats !== false)
          if (host) applyStatus(status)
          setWhy(null)
        })
        .catch(() => {})
    })
    return () => {
      chrome.storage.onChanged.removeListener(onStatsChanged)
      stopSettings()
    }
  }, [host])

  async function onFilterChange(checked: boolean) {
    if (!host || !pageSupported) return
    setFilterSite(checked)
    try {
      const status = await setSiteFilter(host, checked)
      if (status.locked) {
        setFilterSite(!checked)
        return lockedToast()
      }
      if (status.error) throw new Error(status.error)
      setFilterSite(Boolean(status.filterActive))
      const deleted = Number(status.deleted) || 0
      if (deleted > 0) {
        toast.success(
          tn(
            deleted,
            "Removed {count} earlier visit to this site.",
            "Removed {count} earlier visits to this site.",
          ),
        )
      }
    } catch {
      toast.error(t("Could not update this site"))
      try {
        const status = await getSiteStatus(host)
        setFilterSite(Boolean(status.filterActive))
      } catch {
        // ignore
      }
    }
  }

  function lockedToast() {
    setLocked(true)
    toast.error(t("Settings are locked. Unlock them in Settings first."))
  }

  async function onSiteBlurChange(mode: BlurMode) {
    if (!host || !pageSupported || !mode) return
    const previous = siteBlur
    setSiteBlurState(mode)
    try {
      const status = await setSiteBlurMode(host, mode)
      if (status.locked) {
        setSiteBlurState(previous)
        lockedToast()
        return
      }
      if (status.error) throw new Error(status.error)
      applyStatus(status)
    } catch {
      setSiteBlurState(previous)
      toast.error(t("Could not update this site"))
    }
  }

  async function onSnooze(minutes?: number | "restart") {
    setPauseChoices(false)
    try {
      const next = pausedUntil || minutes === undefined ? await resume() : await snooze(minutes)
      if (next.locked) return lockedToast()
      if (next.error) throw new Error(next.error)
      setEnabled(Boolean(next.enabled))
      setPausedUntil(Number(next.pausedUntil) || 0)
      setPauseOnRestart(Boolean(next.pauseEndsOnRestart))
    } catch {
      toast.error(t("Could not change the pause"))
    }
  }

  async function onWhy() {
    if (why) {
      setWhy(null)
      return
    }
    try {
      const response = await explainSite(host)
      if (response.error) throw new Error(response.error)
      setWhy(response)
    } catch {
      toast.error(t("Could not explain this site"))
    }
  }

  async function onPanic() {
    setPanicking(true)
    try {
      const response = await panic()
      if (!response?.ok) throw new Error(response?.error)
      const closed = Number(response.closed) || 0
      toast.success(
        closed > 0
          ? tn(
              closed,
              "Closed {count} tab and cleaned recent history.",
              "Closed {count} tabs and cleaned recent history.",
            )
          : t("No filtered tabs open. Recent history is clean."),
      )
    } catch {
      toast.error(t("Panic didn’t finish. Try again."))
    } finally {
      setPanicking(false)
      refreshPreview()
    }
  }

  async function onReport() {
    try {
      const response = await getReportUrl(host)
      if (response.url) await chrome.tabs.create({ url: response.url })
    } catch {
      toast.error(t("Could not open the report page"))
    }
  }

  async function onBlurChange(checked: boolean) {
    setBlurEnabled(checked)
    try {
      const response = await updateSettings({ blurEnabled: checked })
      if (response?.locked) {
        setBlurEnabled(!checked)
        lockedToast()
      } else if (response?.error) throw new Error(response.error)
    } catch {
      setBlurEnabled(!checked)
      toast.error(t("Could not update blur"))
    }
  }

  function reportClearResult(deleted: number) {
    if (deleted > 0)
      toast.success(
        tn(deleted, "Removed {count} matching visit.", "Removed {count} matching visits."),
      )
    else toast.message(t("No matching visits found for this period."))
  }

  async function onClear() {
    // window.confirm doesn't show in every mobile popup, so "All time" asks inline instead.
    if (range === "all" && !confirmAll) {
      setConfirmAll(true)
      return
    }
    setConfirmAll(false)
    setBusy(true)
    try {
      const response = await clearHistory(range)
      if (!response?.ok) {
        toast.error(t("Couldn’t remove matching visits. Try again."))
        return
      }
      reportClearResult(Number(response.deleted) || 0)
    } catch {
      try {
        const data = await chrome.storage.session.get(["lastClearDeleted", "lastClearAt"])
        if (data.lastClearAt && Date.now() - Number(data.lastClearAt) < 15000) {
          reportClearResult(Number(data.lastClearDeleted) || 0)
          return
        }
      } catch {
        // ignore
      }
      toast.error(t("Couldn’t remove matching visits. Try again."))
    } finally {
      setBusy(false)
    }
  }

  const siteLabel = pageSupported ? host : t("Filtering isn’t available on this page.")

  const filterDescription = !pageSupported
    ? t("Open a website to change its filtering settings.")
    : filterSite
      ? t("Included in filtering. History and blur settings apply.")
      : t("Excluded from filtering. Visits stay in your history.")

  return (
    <div
      className={
        mobile
          ? "bg-background text-foreground min-h-screen w-full"
          : "bg-background text-foreground w-[360px]"
      }
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 p-3">
        <header className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src={chrome.runtime.getURL("assets/icon128.png")}
              alt=""
              className="size-8 rounded-lg"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <h1 className="truncate text-sm font-semibold tracking-tight">Fadeshade</h1>
              <p
                className="text-muted-foreground truncate text-[11px] leading-snug"
                title={pageSupported ? host : undefined}
              >
                {loading ? "…" : siteLabel}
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

        {locked && !loading ? (
          <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-lg px-3 py-2">
            <p className="text-[11px] leading-snug">
              {t("Settings are locked with a passcode. Cleaning and Panic still work.")}
            </p>
            <Button size="sm" variant="outline" onClick={() => chrome.runtime.openOptionsPage()}>
              {t("Unlock")}
            </Button>
          </div>
        ) : null}

        {!enabled && !loading && pausedUntil ? (
          <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-lg px-3 py-2">
            <p className="text-[11px] leading-snug">
              {pauseOnRestart
                ? t("Paused until the browser restarts (at most a day).")
                : t("Paused until {time}. Turns back on by itself.", { time: timeOf(pausedUntil) })}
            </p>
            <Button size="sm" variant="outline" onClick={() => onSnooze()}>
              {t("Resume now")}
            </Button>
          </div>
        ) : null}

        {!enabled && !loading && !pausedUntil ? (
          <p className="text-muted-foreground text-[11px] leading-snug">
            {t("Extension is off. Automatic history removal and media blurring are paused.")}
          </p>
        ) : null}

        <div className="flex flex-col gap-1">
          <Button
            variant="destructive"
            className={mobile ? "h-12 w-full text-sm" : "h-9 w-full"}
            disabled={panicking || loading}
            onClick={onPanic}
            title={t("Close every filtered tab and clean the last 24 hours of history")}
          >
            {panicking ? (
              <HugeiconsIcon
                icon={Loading03Icon}
                data-icon="inline-start"
                className="animate-spin"
              />
            ) : (
              <HugeiconsIcon icon={Alert02Icon} data-icon="inline-start" />
            )}
            {t("Panic")}
          </Button>
          <p
            className="text-muted-foreground text-center text-[11px] leading-snug"
            aria-live="polite"
          >
            {previewLine(preview)}
          </p>
        </div>

        {welcome && !loading ? (
          <div
            className="bg-muted/50 flex flex-col gap-1.5 rounded-lg px-3 py-2"
            role="status"
            aria-label={welcome.reason === "install" ? t("Getting started") : t("What’s new")}
          >
            <p className="text-[12px] font-medium leading-snug">
              {welcome.reason === "install"
                ? t("Visits to adult sites now leave your history as you browse.")
                : welcome.from && Number(welcome.from.split(".")[0]) < 3
                  ? t("NSFW Safe History is now Fadeshade: same extension, same settings.")
                  : welcome.from
                    ? t("Updated from {version}.", { version: welcome.from })
                    : t("Updated from an earlier version.")}
            </p>
            <p className="text-muted-foreground text-[11px] leading-snug">
              {welcome.reason === "install"
                ? t(
                    "Panic closes those tabs in one tap. Blur, a passcode lock and more are in Settings.",
                  )
                : welcome.migration === "unreadable"
                  ? t(
                      "Your earlier settings couldn’t be read, so the defaults are in use. Check your site lists in Settings, or import a backup.",
                    )
                  : t(
                      "Your settings are now kept on this device instead of your browser account. New: a quiet safe page for Panic, more pause choices and a self-check in Settings.",
                    )}
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className={mobile ? "h-10 px-4" : undefined}
                onClick={() => {
                  onDismissWelcome()
                  chrome.runtime.openOptionsPage()
                }}
              >
                {t("Open Settings")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={mobile ? "h-10 px-4" : undefined}
                onClick={onDismissWelcome}
              >
                {t("Got it")}
              </Button>
            </div>
          </div>
        ) : null}

        <Card size="sm" className="gap-0 py-2.5">
          <CardHeader className="gap-0.5">
            <CardTitle>{t("Filter this site")}</CardTitle>
            <CardDescription>
              {filterDescription}{" "}
              {pageSupported ? (
                <button
                  type="button"
                  onClick={onWhy}
                  aria-expanded={Boolean(why)}
                  className="text-foreground underline-offset-2 hover:underline"
                >
                  {why ? t("Hide") : t("Why?")}
                </button>
              ) : null}
            </CardDescription>
            <CardAction>
              <Switch
                checked={pageSupported ? filterSite : false}
                disabled={loading || !pageSupported || !enabled}
                onCheckedChange={onFilterChange}
              />
            </CardAction>
          </CardHeader>
          {why ? (
            <CardContent className="pt-2">
              <ul className="text-muted-foreground flex list-disc flex-col gap-1 pl-4 text-[11px] leading-snug">
                {explanationLines(why).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </CardContent>
          ) : null}
        </Card>

        <Card size="sm" className="gap-0 py-2.5">
          <CardHeader className="gap-0.5">
            <CardTitle>{t("Blur adult images and videos")}</CardTitle>
            <CardDescription>
              {t("Blurs detected adult media, including ads, on your device.")}
            </CardDescription>
            <CardAction>
              <Switch
                checked={blurEnabled}
                disabled={loading || !enabled}
                onCheckedChange={onBlurChange}
              />
            </CardAction>
          </CardHeader>
          {pageSupported && blurEnabled && enabled ? (
            <CardContent className="flex flex-col gap-2 pt-2">
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] leading-snug">{t("Blur on this site")}</span>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={2}
                  value={siteBlur}
                  onValueChange={(value) => onSiteBlurChange(value as BlurMode)}
                  className="grid w-full grid-cols-3"
                  disabled={loading}
                  aria-label={t("Blur on this site")}
                >
                  <ToggleGroupItem
                    value="never"
                    className="w-full"
                    title={t("Don’t blur anything on this site")}
                  >
                    {t("Off")}
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="auto"
                    className="w-full"
                    title={t("Blur only what the on-device check flags as adult")}
                  >
                    {t("Detected")}
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="always"
                    className="w-full"
                    title={t("Blur every image and video on this site")}
                  >
                    {t("All media")}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              {!filterSite && aiBlur ? (
                <button
                  type="button"
                  onClick={onReport}
                  className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-[11px] underline-offset-2 hover:underline"
                >
                  <HugeiconsIcon icon={Flag02Icon} className="size-3" />
                  {t("Something blurred by mistake? Report it")}
                </button>
              ) : null}
            </CardContent>
          ) : null}
          {!aiBlur && !loading ? (
            <CardContent className="pt-2">
              <p className="text-muted-foreground text-[11px] leading-snug">
                {t(
                  "This browser can’t run the on-device model, so only sites you filter are blurred.",
                )}
              </p>
            </CardContent>
          ) : null}
        </Card>

        {noHistory ? null : (
          <Card size="sm" className="gap-2 py-2.5">
            <CardHeader className="gap-0.5">
              <CardTitle>{t("Remove matching visits")}</CardTitle>
              <CardDescription>
                {t(
                  "Remove visits to filtered sites from the selected period. Other visits stay in your history.",
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                spacing={2}
                value={range}
                onValueChange={(value) => {
                  if (value) setRange(value as CleanRange)
                  setConfirmAll(false)
                }}
                className="grid w-full grid-cols-2"
                disabled={busy || loading}
              >
                <ToggleGroupItem value="today" className="w-full">
                  {t("Today")}
                </ToggleGroupItem>
                <ToggleGroupItem value="week" className="w-full">
                  {t("This week")}
                </ToggleGroupItem>
                <ToggleGroupItem value="month" className="w-full">
                  {t("This month")}
                </ToggleGroupItem>
                <ToggleGroupItem value="all" className="w-full">
                  {t("All time")}
                </ToggleGroupItem>
              </ToggleGroup>

              <Button
                variant="destructive"
                className="w-full"
                disabled={busy || loading}
                onClick={onClear}
              >
                {busy ? (
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    data-icon="inline-start"
                    className="animate-spin"
                  />
                ) : (
                  <HugeiconsIcon icon={Delete02Icon} data-icon="inline-start" />
                )}
                {busy
                  ? t("Removing matching visits…")
                  : confirmAll
                    ? t("Yes, remove from all time")
                    : t("Remove matching visits")}
              </Button>
              {confirmAll ? (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-muted-foreground text-[11px] leading-snug">
                    {t("This removes matching visits from all time and can’t be undone.")}
                  </p>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmAll(false)}>
                    {t("Cancel")}
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        )}

        {stats && showStats && !noHistory ? (
          <div className="grid grid-cols-2 gap-2" aria-label={t("Cleanup stats")}>
            <div className="bg-muted/50 flex flex-col gap-0.5 rounded-lg px-3 py-2">
              <span className="text-sm font-semibold tabular-nums">
                {formatCount(stats.removedToday)}
              </span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {t("Removed today")}
              </span>
            </div>
            <div className="bg-muted/50 flex flex-col gap-0.5 rounded-lg px-3 py-2">
              <span className="text-sm font-semibold tabular-nums">
                {formatCount(stats.removedTotal)}
              </span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {t("Removed in total")}
              </span>
            </div>
          </div>
        ) : null}

        <Separator />

        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => chrome.runtime.openOptionsPage()}
          >
            <HugeiconsIcon icon={Settings02Icon} data-icon="inline-start" />
            {t("Settings")}
          </Button>
          {enabled ? (
            <Button
              variant="ghost"
              className="w-full justify-start"
              disabled={loading}
              onClick={() => setPauseChoices(!pauseChoices)}
              aria-expanded={pauseChoices}
              title={t("Turn everything off for a while; it turns back on by itself")}
            >
              <HugeiconsIcon icon={PauseIcon} data-icon="inline-start" />
              {t("Pause…")}
            </Button>
          ) : null}
          {enabled && pauseChoices ? (
            <div
              className={mobile ? "grid grid-cols-2 gap-2 px-1" : "grid grid-cols-3 gap-2 px-1"}
              aria-label={t("Pause for")}
            >
              {SNOOZE_CHOICES.filter((choice) => !(mobile && choice.desktopOnly)).map((choice) => (
                <Button
                  key={String(choice.value)}
                  size="sm"
                  variant="outline"
                  className={mobile ? "h-11" : undefined}
                  onClick={() => onSnooze(choice.value)}
                >
                  {choice.label()}
                </Button>
              ))}
            </div>
          ) : null}
          <FooterLinks className="px-1" />
        </div>
      </div>
    </div>
  )
}
