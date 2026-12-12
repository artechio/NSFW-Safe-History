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

function formatDate(at: number) {
  return at
    ? new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "never"
}

function daysAgo(at: number) {
  if (!at) return ""
  const days = Math.floor((Date.now() - at) / 86400000)
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`
}

type Row = { label: string; value: string; problem?: boolean }

function migrationRows(check: SelfCheck): Row[] {
  const m = check.migration
  if (!m) return []
  if (m.waiting)
    return [
      {
        label: "Settings from 2.1",
        value: `Couldn’t read them yet (${m.failures} ${m.failures === 1 ? "try" : "tries"}). Changes are kept in memory until they can be copied.`,
        problem: true,
      },
    ]
  const outcome: Record<string, string> = {
    copied: "Copied to this device",
    nothing: "Nothing to copy (new install or default settings)",
    unreadable: "Couldn’t be read, so the defaults were used. The old copy is kept",
    "": "Stored on this device",
  }
  const rows: Row[] = [
    {
      label: "Settings from 2.1",
      value: `${outcome[m.outcome] ?? outcome[""]}${m.at ? `, ${formatDate(m.at)}` : ""}.`,
      problem: m.outcome === "unreadable",
    },
  ]
  if ((m.syncKeys ?? 0) > 0)
    rows.push({
      label: "Browser account copy",
      value: `${m.syncKeys} old ${m.syncKeys === 1 ? "entry" : "entries"} left${
        m.clearAfter && m.clearAfter > Date.now()
          ? `, removed on ${new Date(m.clearAfter).toLocaleDateString()} so other devices on 2.1 keep their settings until then`
          : ""
      }.`,
      problem: !m.clearAfter || m.clearAfter <= Date.now(),
    })
  return rows
}

function listRows(check: SelfCheck): Row[] {
  const list = check.list
  if (!list) return []
  const main = list.status?.main
  const source = !main
    ? "the copy that came with the extension"
    : main.fresh
      ? "downloaded"
      : main.kept
        ? `last good copy kept (${main.error || "download failed"})`
        : main.error
          ? `not updated (${main.error})`
          : "saved copy"
  const rows: Row[] = [
    {
      label: "Adult-site list",
      value: `${list.count.toLocaleString()} sites · ${source}`,
      problem: !list.count,
    },
    {
      label: "Last successful update",
      value: list.lastUpdate
        ? `${formatDate(list.lastUpdate)} (${daysAgo(list.lastUpdate)})`
        : "never (using the copy that came with the extension)",
      problem: !list.lastUpdate || Date.now() - list.lastUpdate > 30 * 86400000,
    },
  ]
  const extras = Object.values(list.status?.extras || {})
  if (extras.length)
    rows.push({
      label: "Extra lists",
      value: `${extras.length} · ${extras.filter((entry) => entry.error).length} failed last time`,
      problem: extras.some((entry) => entry.error && !entry.kept),
    })
  return rows
}

function partRows(check: SelfCheck): Row[] {
  const rows: Row[] = []
  const page = check.pageScript
  if (page)
    rows.push({
      label: "Page script (blur, tab disguise)",
      value:
        page.registered === null
          ? "Not supported by this browser"
          : page.needed
            ? page.registered
              ? "Running"
              : "Needed but not running"
            : page.registered
              ? "Running though not needed"
              : "Off (blur and disguise are off)",
      problem: page.registered !== null && page.needed !== page.registered,
    })
  const caps = check.capabilities
  if (caps) {
    rows.push({
      label: "Optional permissions",
      value:
        [caps.permissions.downloads && "downloads", caps.permissions.browsingData && "site data"]
          .filter(Boolean)
          .join(", ") || "none granted",
    })
    if (caps.incognitoAllowed !== null)
      rows.push({
        label: "Private windows",
        value: caps.incognitoAllowed ? "Allowed" : "Not allowed",
      })
  }
  if (check.model)
    rows.push({
      label: "On-device model",
      value: check.model.ok
        ? `Works (loaded and checked an image in ${((check.model.ms || 0) / 1000).toFixed(1)} s)`
        : `Failed: ${check.model.error}`,
      problem: !check.model.ok,
    })
  return rows
}

function storedLine(entries: StoredEntry[]) {
  return entries.length
    ? entries
        .map((entry) => (entry.size === null ? entry.key : `${entry.key} (${entry.size})`))
        .join(", ")
    : "nothing"
}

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
      toast.error("The self-check didn’t finish. Try again.")
    } finally {
      setRunning(false)
    }
  }

  async function onClearOldSync() {
    try {
      const response = await clearOldSync()
      if (!response.ok) throw new Error(response.error)
      toast.success("The old copy in your browser account is removed.")
      await run()
    } catch {
      toast.error("Could not remove the old copy. Try again.")
    }
  }

  async function onForget() {
    setForgetting(true)
    try {
      const response = await forgetNow()
      if (!response.ok) throw new Error(response.error)
      toast.success("Page addresses held for open tabs are forgotten.")
      if (check) await run()
    } catch {
      toast.error("Could not forget them. Try again.")
    } finally {
      setForgetting(false)
    }
  }

  return (
    <Card size="sm" className="gap-3 py-3">
      <CardHeader>
        <CardTitle>Self-check</CardTitle>
        <CardDescription>
          See whether everything works and what the extension keeps on this device. Only names and
          counts are shown; nothing leaves your browser.
        </CardDescription>
      </CardHeader>
      {check ? (
        <CardContent className="flex flex-col gap-3">
          <Rows rows={[...migrationRows(check), ...listRows(check), ...partRows(check)]} />
          <div className="flex flex-col gap-1 text-[12px] leading-snug">
            <span className="font-medium">Kept on this device</span>
            <span className="text-muted-foreground break-words">
              {storedLine(check.stored?.local || [])}
            </span>
            <span className="font-medium">Kept until the browser closes</span>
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
          {check ? "Check again" : "Run self-check"}
        </Button>
        <Button
          variant="outline"
          disabled={forgetting}
          onClick={onForget}
          title="Forget the pages remembered for open tabs. Pages of filtered sites are removed from history first if automatic removal is on; an open filtered tab keeps only its current page, for clean-up when it closes"
        >
          Forget now
        </Button>
        {(check?.migration?.syncKeys ?? 0) > 0 ? (
          <Button variant="outline" onClick={onClearOldSync}>
            Remove old browser-account copy
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  )
}
