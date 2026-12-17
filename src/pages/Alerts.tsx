import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Badge, Panel, Spinner } from "../components/ui";
import { fmtDate, shortHash } from "../lib/format";
import { useApi } from "../lib/useApi";

const STORE_KEY = "pqsb.alerts.v1";
const STORE_VERSION = 1;
const MAX_STORED_RULES = 500;

type AlertNetwork = "mainnet" | "testnet" | "testnet4" | "signet";
type AlertRuleType = "address_activity" | "tx_confirmation" | "fee_threshold" | "pqsb_candidate";
type AlertChannel = "in_app" | "telegram";
type AlertDirection = "incoming" | "outgoing" | "both";
type AlertDeliveryStatus = "in_app" | "pending" | "delivered" | "failed" | "skipped";

interface StoredRule {
  id: string;
  token: string;
  createdAt: number;
}

interface AlertRule {
  id: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  threshold: number | null;
  comparator: string | null;
  direction: AlertDirection | null;
  channel: AlertChannel;
  destination: string;
  state: Record<string, unknown>;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number | null;
  lastTriggeredAt: number | null;
}

interface AlertEvent {
  id: number;
  ruleId: string;
  eventKey: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  channel: AlertChannel;
  destination: string;
  title: string;
  body: string;
  payload: unknown;
  deliveryStatus: AlertDeliveryStatus;
  deliveryError: string | null;
  attempts: number;
  createdAt: number;
  deliveredAt: number | null;
}

interface AlertConfig {
  telegramConfigured: boolean;
}

function loadStore(): StoredRule[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { version?: unknown; rules?: unknown };
    if (parsed.version !== STORE_VERSION || !Array.isArray(parsed.rules)) return [];
    return parsed.rules
      .filter(
        (entry): entry is StoredRule =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as StoredRule).id === "string" &&
          /^[A-Za-z0-9_-]{1,64}$/.test((entry as StoredRule).id) &&
          typeof (entry as StoredRule).token === "string" &&
          (entry as StoredRule).token.length >= 16 &&
          (entry as StoredRule).token.length <= 256,
      )
      .slice(0, MAX_STORED_RULES);
  } catch {
    return [];
  }
}

function saveStore(rules: StoredRule[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ version: STORE_VERSION, rules }));
  } catch {
    // Storage can be full or disabled; the create flow still shows the token once.
  }
}

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const record = data as { error?: unknown; detail?: unknown };
    const error = record.error ? String(record.error) : "";
    const detail = record.detail ? String(record.detail) : "";
    if (error && detail) return `${error}: ${detail}`;
    if (error || detail) return error || detail;
  }
  return fallback;
}

/** Authenticated alert request. The bearer token is only ever sent as a header. */
async function authApi<T>(path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  const res = await fetch(`/api${path}`, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(errorMessage(data, res.statusText || `HTTP ${res.status}`));
  return data as T;
}

function ruleTitle(rule: AlertRule): string {
  switch (rule.type) {
    case "address_activity":
      return `Address ${rule.direction ?? "activity"}`;
    case "tx_confirmation":
      return "Transaction confirmation";
    case "fee_threshold":
      return `Fastest fee <= ${rule.threshold ?? "?"} sat/vB`;
    case "pqsb_candidate":
      return "New PQSB registry candidate";
  }
}

function statusTone(status: AlertDeliveryStatus): "green" | "amber" | "blue" | "red" {
  if (status === "delivered" || status === "in_app") return "green";
  if (status === "failed") return "red";
  if (status === "skipped") return "amber";
  return "blue";
}

function statusLabel(status: AlertDeliveryStatus): string {
  if (status === "in_app") return "in-app";
  return status;
}

function networkOptions(): { id: AlertNetwork; label: string }[] {
  return [
    { id: "mainnet", label: "Bitcoin mainnet" },
    { id: "testnet", label: "Bitcoin testnet3" },
    { id: "testnet4", label: "Bitcoin testnet4" },
    { id: "signet", label: "Bitcoin signet" },
  ];
}

export function Alerts() {
  const [stored, setStored] = useState<StoredRule[]>(() => loadStore());
  const [rules, setRules] = useState<Record<string, AlertRule>>({});
  const [ruleErrors, setRuleErrors] = useState<Record<string, string>>({});
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [newToken, setNewToken] = useState<{ id: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const [network, setNetwork] = useState<AlertNetwork>("mainnet");
  const [type, setType] = useState<AlertRuleType>("address_activity");
  const [target, setTarget] = useState("");
  const [direction, setDirection] = useState<AlertDirection>("incoming");
  const [threshold, setThreshold] = useState("10");
  const [channel, setChannel] = useState<AlertChannel>("in_app");
  const [destination, setDestination] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const config = useApi<AlertConfig>("/alerts/config", tick);

  useEffect(() => {
    let alive = true;
    if (!stored.length) {
      setRules({});
      setRuleErrors({});
      setEvents([]);
      setEventsError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      const nextRules: Record<string, AlertRule> = {};
      const nextErrors: Record<string, string> = {};
      const nextEvents: AlertEvent[] = [];
      let nextEventsError: string | null = null;
      await Promise.all(
        stored.map(async (entry) => {
          try {
            const { rule } = await authApi<{ rule: AlertRule }>(`/alerts/rules/${entry.id}`, entry.token);
            nextRules[entry.id] = rule;
            try {
              const result = await authApi<{ items: AlertEvent[] }>(
                `/alerts/rules/${entry.id}/events?limit=20`,
                entry.token,
              );
              nextEvents.push(...result.items);
            } catch (err) {
              nextEventsError = err instanceof Error ? err.message : String(err);
            }
          } catch (err) {
            nextErrors[entry.id] = err instanceof Error ? err.message : String(err);
          }
        }),
      );
      if (!alive) return;
      nextEvents.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      setRules(nextRules);
      setRuleErrors(nextErrors);
      setEvents(nextEvents);
      setEventsError(nextEventsError);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [stored, tick]);

  const telegramConfigured = Boolean(config.data?.telegramConfigured);
  const sortedStored = useMemo(() => [...stored].sort((a, b) => a.createdAt - b.createdAt), [stored]);

  function updateStored(next: StoredRule[]) {
    setStored(next);
    saveStore(next);
  }

  function refresh() {
    setTick((value) => value + 1);
    setActionMessage(null);
    setActionError(null);
  }

  async function createRule(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    setFormError(null);
    setActionMessage(null);
    setActionError(null);
    const body: Record<string, unknown> = {
      network: type === "pqsb_candidate" ? "mainnet" : network,
      type,
      channel,
    };
    if (type === "address_activity") {
      body.target = target.trim();
      body.direction = direction;
    } else if (type === "tx_confirmation") {
      body.target = target.trim();
    } else if (type === "fee_threshold") {
      body.target = "fastest";
      body.threshold = Number(threshold);
      body.comparator = "<=";
    } else {
      body.target = "registry";
    }
    if (channel === "telegram") body.destination = destination.trim();
    try {
      const created = await authApi<{ rule: AlertRule; token: string }>("/alerts/rules", null, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const entry: StoredRule = { id: created.rule.id, token: created.token, createdAt: Date.now() };
      updateStored([...stored, entry]);
      setNewToken({ id: created.rule.id, token: created.token });
      setCopied(false);
      setTarget("");
      setDestination("");
      setTick((value) => value + 1);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function toggleRule(rule: AlertRule) {
    const entry = stored.find((item) => item.id === rule.id);
    if (!entry) return;
    setBusy(`${rule.id}:toggle`);
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await authApi<{ rule: AlertRule }>(`/alerts/rules/${rule.id}`, entry.token, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      setRules((prev) => ({ ...prev, [rule.id]: result.rule }));
      setActionMessage(result.rule.enabled ? "Rule resumed." : "Rule paused.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function deleteRule(rule: AlertRule) {
    const entry = stored.find((item) => item.id === rule.id);
    if (!entry) return;
    if (!window.confirm(`Delete this ${rule.type} rule and its event inbox? This cannot be undone.`)) return;
    setBusy(`${rule.id}:delete`);
    setActionError(null);
    setActionMessage(null);
    try {
      await authApi(`/alerts/rules/${rule.id}`, entry.token, { method: "DELETE" });
      updateStored(stored.filter((item) => item.id !== rule.id));
      setRules((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
      setEvents((prev) => prev.filter((event) => event.ruleId !== rule.id));
      setActionMessage("Rule and its events deleted.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function forgetLocal(id: string) {
    updateStored(stored.filter((item) => item.id !== id));
    setRules((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setRuleErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function testRule(rule: AlertRule) {
    const entry = stored.find((item) => item.id === rule.id);
    if (!entry) return;
    setBusy(`${rule.id}:test`);
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await authApi<{ event: AlertEvent }>(`/alerts/rules/${rule.id}/test`, entry.token, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const status = statusLabel(result.event.deliveryStatus);
      setActionMessage(
        `Test event recorded (${status})${result.event.deliveryError ? `: ${result.event.deliveryError}` : "."}`,
      );
      setTick((value) => value + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function copyToken() {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p>
            Watch an address, a transaction confirmation, the fastest fee rate, or new PQSB registry candidates.
            Every alert is recorded in the in-app inbox; Telegram is an optional second channel.
          </p>
        </div>
        <div className="btn-row" style={{ padding: 0 }}>
          <button className="btn" onClick={refresh} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="notice blue">
        Rule management tokens are random, shown once, and stored only in this browser&apos;s localStorage. There is no
        account or recovery path: <strong>if a token is lost, the rule cannot be read, paused, tested, or deleted</strong>.
        Keep a copy. Clearing browser storage does not delete server-side rules.
      </div>

      {config.loading ? (
        <div className="state">
          <Spinner /> <span style={{ marginLeft: 8 }}>Checking delivery configuration…</span>
        </div>
      ) : config.error ? (
        <div className="state error">Could not load alert config: {config.error}</div>
      ) : telegramConfigured ? (
        <div className="notice green">
          Telegram delivery is configured on this Worker. Add a rule with the Telegram channel and a valid chat id.
        </div>
      ) : (
        <div className="notice">
          Telegram delivery is <strong>not configured</strong> on this Worker. In-app alerts work without secrets;
          Telegram rules will be recorded with a skipped delivery until <span className="mono">TELEGRAM_BOT_TOKEN</span>{" "}
          is set.
        </div>
      )}

      <Panel title="Create alert rule">
        <form className="alerts-form" onSubmit={createRule}>
          <div className="alerts-form-grid">
            <label>
              Network
              <select
                value={type === "pqsb_candidate" ? "mainnet" : network}
                onChange={(event) => setNetwork(event.target.value as AlertNetwork)}
                disabled={type === "pqsb_candidate"}
              >
                {networkOptions().map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Rule type
              <select
                value={type}
                onChange={(event) => {
                  const next = event.target.value as AlertRuleType;
                  setType(next);
                  if (next === "pqsb_candidate") setNetwork("mainnet");
                }}
              >
                <option value="address_activity">Address activity (incoming/outgoing)</option>
                <option value="tx_confirmation">Transaction confirmation</option>
                <option value="fee_threshold">Fastest fee at or below threshold</option>
                <option value="pqsb_candidate">New PQSB registry candidate</option>
              </select>
            </label>

            {type === "address_activity" ? (
              <>
                <label>
                  Address
                  <input
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                    placeholder="bc1q… / tb1q… / 1… / 3… / m… / n…"
                    spellCheck={false}
                    required
                  />
                </label>
                <label>
                  Direction
                  <select value={direction} onChange={(event) => setDirection(event.target.value as AlertDirection)}>
                    <option value="incoming">Incoming (vout pays the address)</option>
                    <option value="outgoing">Outgoing (vin spends the address)</option>
                    <option value="both">Incoming or outgoing</option>
                  </select>
                </label>
              </>
            ) : null}

            {type === "tx_confirmation" ? (
              <label>
                Transaction id
                <input
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  placeholder="64-character txid"
                  spellCheck={false}
                  required
                />
              </label>
            ) : null}

            {type === "fee_threshold" ? (
              <label>
                Fastest fee threshold (sat/vB)
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={threshold}
                  onChange={(event) => setThreshold(event.target.value)}
                  required
                />
              </label>
            ) : null}

            {type === "pqsb_candidate" ? (
              <div className="alerts-static">
                Notifies once for each new row inserted into the mainnet PQSB registry after the first baseline poll.
              </div>
            ) : null}

            <label>
              Channel
              <select value={channel} onChange={(event) => setChannel(event.target.value as AlertChannel)}>
                <option value="in_app">In-app inbox (always recorded)</option>
                <option value="telegram">
                  Telegram{telegramConfigured ? "" : " (not configured)"}
                </option>
              </select>
            </label>

            {channel === "telegram" ? (
              <label>
                Telegram chat id
                <input
                  value={destination}
                  onChange={(event) => setDestination(event.target.value)}
                  placeholder="123456789, -1001234567890, or @channelname"
                  spellCheck={false}
                  required
                />
              </label>
            ) : null}
          </div>

          {type === "fee_threshold" ? (
            <p className="alerts-help">
              Alerts only on the edge where the fastest fee moves from above the threshold to at or below it. It does
              not repeat on every poll while the fee stays low.
            </p>
          ) : null}
          {channel === "telegram" ? (
            <p className="alerts-help">
              Create a bot with <strong>@BotFather</strong>, set <span className="mono">TELEGRAM_BOT_TOKEN</span> on
              the Worker, send the bot <span className="mono">/start</span> (or add it to the group/channel), then use
              your numeric chat id or public <span className="mono">@channelusername</span>. The Worker cannot
              discover chat ids for you. Without the token, events are still recorded in-app with a skipped delivery.
            </p>
          ) : null}
          {formError ? <div className="state error">{formError}</div> : null}
          <div className="btn-row">
            <button className="btn primary" type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create alert rule"}
            </button>
          </div>
        </form>
      </Panel>

      {newToken ? (
        <Panel
          title="Save this management token"
          action={
            <button className="btn" onClick={() => setNewToken(null)}>
              I saved it
            </button>
          }
        >
          <div className="alerts-token-box">
            <p>
              This token is shown once. It is already stored in this browser&apos;s localStorage, but copy it
              somewhere safe now. Lost tokens cannot be recovered or reset.
            </p>
            <div className="alerts-token mono">{newToken.token}</div>
            <div className="btn-row">
              <button className="btn" onClick={copyToken}>
                {copied ? "Copied" : "Copy token"}
              </button>
              <span className="mono">rule {newToken.id}</span>
            </div>
          </div>
        </Panel>
      ) : null}

      <Panel title={`Your rules (${stored.length})`}>
        {loading && !stored.length ? (
          <div className="state">
            <Spinner /> <span style={{ marginLeft: 8 }}>Loading rules…</span>
          </div>
        ) : !stored.length ? (
          <div className="state">
            No rules in this browser yet. Create one above; rules and tokens are tied to this browser profile.
          </div>
        ) : (
          <div className="alerts-list">
            {sortedStored.map((entry) => {
              const rule = rules[entry.id];
              const ruleError = ruleErrors[entry.id];
              if (!rule) {
                return (
                  <article className="alerts-card" key={entry.id}>
                    <div className="alerts-card-head">
                      <div>
                        <strong>Rule {shortHash(entry.id, 10, 6)}</strong>
                        <div className="alerts-meta">
                          {ruleError ?? "Loading rule…"}
                        </div>
                      </div>
                      <button className="btn" onClick={() => forgetLocal(entry.id)}>
                        Forget local entry
                      </button>
                    </div>
                    <p className="alerts-help">
                      If the token is lost, this entry cannot be recovered. Forgetting it only removes it from this
                      browser; a still-running server rule cannot be deleted without the token.
                    </p>
                  </article>
                );
              }
              const ruleBusy = busy?.startsWith(`${rule.id}:`) ?? false;
              const lastError = typeof rule.state.lastError === "string" ? rule.state.lastError : null;
              return (
                <article className="alerts-card" key={rule.id}>
                  <div className="alerts-card-head">
                    <div>
                      <div className="alerts-card-title">
                        <strong>{ruleTitle(rule)}</strong>
                        <Badge tone={rule.enabled ? "green" : "amber"}>{rule.enabled ? "active" : "paused"}</Badge>
                        <Badge>{rule.network}</Badge>
                        <Badge tone={rule.channel === "telegram" ? "blue" : "default"}>{rule.channel}</Badge>
                      </div>
                      <div className="alerts-target mono">
                        {rule.type === "fee_threshold"
                          ? `fastest ${rule.comparator ?? "<="} ${rule.threshold ?? "?"} sat/vB`
                          : rule.target}
                        {rule.destination ? ` · ${rule.destination}` : ""}
                      </div>
                      <div className="alerts-meta">
                        last checked {rule.lastCheckedAt ? fmtDate(rule.lastCheckedAt) : "not yet"} · last triggered{" "}
                        {rule.lastTriggeredAt ? fmtDate(rule.lastTriggeredAt) : "never"}
                      </div>
                      {lastError ? <div className="alerts-error">Last poll error: {lastError}</div> : null}
                    </div>
                    <div className="alerts-card-actions">
                      <button className="btn" disabled={ruleBusy} onClick={() => toggleRule(rule)}>
                        {rule.enabled ? "Pause" : "Resume"}
                      </button>
                      <button className="btn" disabled={ruleBusy} onClick={() => testRule(rule)}>
                        Test
                      </button>
                      <button className="btn danger" disabled={ruleBusy} onClick={() => deleteRule(rule)}>
                        Delete
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Panel>

      <Panel title="Event inbox">
        {actionError ? <div className="state error">{actionError}</div> : null}
        {actionMessage ? <div className="notice green">{actionMessage}</div> : null}
        {eventsError ? <div className="state error">Some events could not be loaded: {eventsError}</div> : null}
        {loading && !events.length ? (
          <div className="state">
            <Spinner /> <span style={{ marginLeft: 8 }}>Loading events…</span>
          </div>
        ) : !events.length ? (
          <div className="state">
            No events yet. Address and PQSB rules baseline on their first poll; fee and confirmation rules notify only
            when their condition is met.
          </div>
        ) : (
          <div className="alerts-events">
            {events.map((event) => (
              <article className="alerts-event" key={`${event.ruleId}:${event.id}`}>
                <div className="alerts-event-head">
                  <Badge tone={statusTone(event.deliveryStatus)}>{statusLabel(event.deliveryStatus)}</Badge>
                  <strong>{event.title}</strong>
                  <span className="alerts-meta">{fmtDate(event.createdAt)}</span>
                </div>
                <div className="alerts-event-body">{event.body}</div>
                <div className="alerts-meta">
                  {event.type} · {event.network} · {event.channel}
                  {event.attempts ? ` · ${event.attempts} delivery attempt${event.attempts === 1 ? "" : "s"}` : ""}
                </div>
                {event.deliveryError ? <div className="alerts-error">Delivery: {event.deliveryError}</div> : null}
              </article>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}