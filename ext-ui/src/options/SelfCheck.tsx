import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Loading03Icon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  clearOldSync,
  forgetNow,
  selfCheck,
  type SelfCheck,
  type StoredEntry,
} from "@/lib/extension"
import { languageTag, marker, t, tn } from "@/lib/i18n"

function formatDate(at: number) {
  return at
    ? new Date(at).toLocaleString(languageTag, { dateStyle: "medium", timeStyle: "short" })
    : t("never")
}

function daysAgo(at: number) {
  if (!at) return ""
  const days = Math.floor((Date.now() - at) / 86400000)
  return days <= 0
    ? t("today")
    : days === 1
      ? t("yesterday")
      : tn(days, "{count} day ago", "{count} days ago")
}

type Row = { label: string; value: string; problem?: boolean }

function migrationRows(check: SelfCheck): Row[] {
  const m = check.migration
  if (!m) return []
  if (m.waiting)
    return [
      {
        label: t("Settings from 2.1"),
        value: tn(
          m.failures,
          "Couldn’t read them yet ({count} try). Changes are kept until they can be copied.",
          "Couldn’t read them yet ({count} tries). Changes are kept until they can be copied.",
        ),
        problem: true,
      },
    ]
  const outcome: Record<string, string> = {
    copied: t("Copied to this device"),
    nothing: t("Nothing to copy (new install or default settings)"),
    unreadable: t("Couldn’t be read, so the defaults were used. The old copy is kept"),
    "": t("Stored on this device"),
  }
  const text = outcome[m.outcome] ?? outcome[""]
  const rows: Row[] = [
    {
      label: t("Settings from 2.1"),
      value: m.at ? t("{outcome}, {date}.", { outcome: text, date: formatDate(m.at) }) : `${text}.`,
      problem: m.outcome === "unreadable",
    },
  ]
  if ((m.syncKeys ?? 0) > 0) {
    const pending = Boolean(m.clearAfter && m.clearAfter > Date.now())
    rows.push({
      label: t("Browser account copy"),
      value: pending
        ? tn(
            m.syncKeys ?? 0,
            "{count} old entry left, removed on {date} so other devices on 2.1 keep their settings until then.",
            "{count} old entries left, removed on {date} so other devices on 2.1 keep their settings until then.",
            { date: new Date(m.clearAfter).toLocaleDateString(languageTag) },
          )
        : tn(m.syncKeys ?? 0, "{count} old entry left.", "{count} old entries left."),
      problem: !pending,
    })
  }
  return rows
}

function listRows(check: SelfCheck): Row[] {
  const list = check.list
  if (!list) return []
  const main = list.status?.main
  const source = !main
    ? t("the copy that came with the extension")
    : main.fresh
      ? t("downloaded")
      : main.kept
        ? t("last good copy kept ({reason})", {
            reason: main.error ? t(main.error) : t("Download failed"),
          })
        : main.error
          ? t("not updated ({reason})", { reason: t(main.error) })
          : t("saved copy")
  const rows: Row[] = [
    {
      label: t("Adult-site list"),
      value: t("{sites} · {source}", {
        sites: tn(list.count, "{count} site", "{count} sites"),
        source,
      }),
      problem: !list.count,
    },
    {
      label: t("Last successful update"),
      value: list.lastUpdate
        ? `${formatDate(list.lastUpdate)} (${daysAgo(list.lastUpdate)})`
        : t("never (using the copy that came with the extension)"),
      problem: !list.lastUpdate || Date.now() - list.lastUpdate > 30 * 86400000,
    },
  ]
  const extras = Object.values(list.status?.extras || {})
  if (extras.length)
    rows.push({
      label: t("Extra lists"),
      value: t("{lists} · {failed} failed last time", {
        lists: new Intl.NumberFormat(languageTag).format(extras.length),
        failed: new Intl.NumberFormat(languageTag).format(
          extras.filter((entry) => entry.error).length,
        ),
      }),
      problem: extras.some((entry) => entry.error && !entry.kept),
    })
  return rows
}

function partRows(check: SelfCheck): Row[] {
  const rows: Row[] = []
  const page = check.pageScript
  if (page)
    rows.push({
      label: t("Page script (blur, tab disguise)"),
      value:
        page.registered === null
          ? t("Not supported by this browser")
          : page.needed
            ? page.registered
              ? t("Running")
              : t("Needed but not running")
            : page.registered
              ? t("Running though not needed")
              : t("Off (blur and disguise are off)"),
      problem: page.registered !== null && page.needed !== page.registered,
    })
  const caps = check.capabilities
  if (caps) {
    rows.push({
      label: t("Optional permissions"),
      value:
        [
          caps.permissions.downloads && t("downloads"),
          caps.permissions.browsingData && t("site data"),
        ]
          .filter(Boolean)
          .join(", ") || t("none granted"),
    })
    if (caps.history === false)
      rows.push({ label: t("History access"), value: t("Not available in this browser") })
    if (caps.hostAccess === false)
      rows.push({ label: t("Access to websites"), value: t("Not allowed"), problem: true })
    if (caps.incognitoAllowed !== null)
      rows.push({
        label: t("Private windows"),
        value: caps.incognitoAllowed ? t("Allowed") : t("Not allowed"),
      })
  }
  if (check.model)
    rows.push({
      label: t("On-device model"),
      value: check.model.ok
        ? t("Works (loaded and checked an image in {seconds} s)", {
            seconds: ((check.model.ms || 0) / 1000).toLocaleString(languageTag, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
          })
        : t("Failed: {error}", { error: t(check.model.error || "") }),
      problem: !check.model.ok,
    })
  return rows
}

function storedLine(entries: StoredEntry[]) {
  return entries.length
    ? entries
        .map((entry) => (entry.size === null ? entry.key : `${entry.key} (${entry.size})`))
        .join(", ")
    : t("nothing")
}

// Messages the service worker can send to this card (shown through t()).
const BACKEND_MESSAGES = [
  marker("This browser can’t run the on-device model"),
  marker("The model gave no answer"),
  marker("The model failed to load"),
  marker("Classification timed out"),
  marker("Timed out"),
  marker("Download failed"),
]
void BACKEND_MESSAGES

function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="flex flex-col gap-1.5 text-[12px] leading-snug">
      {rows.map((row) => (
        <div key={row.label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
          <dt className="text-muted-foreground shrink-0 sm:w-48">{row.label}</dt>
          <dd className={row.problem ? "text-destructive" : undefined}>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

// Settings → Self-check: whether the parts work, and what the extension holds (names and
// counts only, never addresses).
export function SelfCheckCard() {
  const [check, setCheck] = useState<SelfCheck | null>(null)
  const [running, setRunning] = useState(false)
  const [forgetting, setForgetting] = useState(false)

  async function run() {
    setRunning(true)
    try {
      const response = await selfCheck(true)
      if (!response.ok) throw new Error(response.error)
      setCheck(response)
    } catch {
      toast.error(t("The self-check didn’t finish. Try again."))
    } finally {
      setRunning(false)
    }
  }

  async function onClearOldSync() {
    try {
      const response = await clearOldSync()
      if (!response.ok) throw new Error(response.error)
      toast.success(t("The old copy in your browser account is removed."))
      await run()
    } catch {
      toast.error(t("Could not remove the old copy. Try again."))
    }
  }

  async function onForget() {
    setForgetting(true)
    try {
      const response = await forgetNow()
      if (!response.ok) throw new Error(response.error)
      toast.success(t("Page addresses held for open tabs are forgotten."))
      if (check) await run()
    } catch {
      toast.error(t("Could not forget them. Try again."))
    } finally {
      setForgetting(false)
    }
  }

  return (
    <Card size="sm" className="gap-3 py-3">
      <CardHeader>
        <CardTitle>{t("Self-check")}</CardTitle>
        <CardDescription>
          {t(
            "See whether everything works and what the extension keeps on this device. Only names and counts are shown; nothing leaves your browser.",
          )}
        </CardDescription>
      </CardHeader>
      {check ? (
        <CardContent className="flex flex-col gap-3">
          <Rows rows={[...migrationRows(check), ...listRows(check), ...partRows(check)]} />
          <div className="flex flex-col gap-1 text-[12px] leading-snug">
            <span className="font-medium">{t("Kept on this device")}</span>
            <span className="text-muted-foreground break-words">
              {storedLine(check.stored?.local || [])}
            </span>
            <span className="font-medium">{t("Kept until the browser closes")}</span>
            <span className="text-muted-foreground break-words">
              {storedLine(check.stored?.session || [])}
            </span>
          </div>
        </CardContent>
      ) : null}
      <CardFooter className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={running} onClick={run}>
          {running ? (
            <HugeiconsIcon icon={Loading03Icon} data-icon="inline-start" className="animate-spin" />
          ) : null}
          {check ? t("Check again") : t("Run self-check")}
        </Button>
        <Button
          variant="outline"
          disabled={forgetting}
          onClick={onForget}
          title={t(
            "Forget the pages remembered for open tabs. Pages of filtered sites are removed from history first if automatic removal is on; an open filtered tab keeps only its current page, for clean-up when it closes",
          )}
        >
          {t("Forget now")}
        </Button>
        {(check?.migration?.syncKeys ?? 0) > 0 ? (
          <Button variant="outline" onClick={onClearOldSync}>
            {t("Remove old browser-account copy")}
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  )
}
