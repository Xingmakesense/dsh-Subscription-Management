        // Sidebar card: subscription quota above, DeepSeek balance/today below.
        const DEEPSEEK_FALLBACK_CURRENCY = "CNY";
        const CURRENCY_FORMATTERS = new Map();
        const MAX_CURRENCY_FORMATTERS = 16;
        const EMPTY_CONFIGURED_LIST = Object.freeze([]);

        function formatQuotaPercent(percent) {
            return Number.isFinite(percent) ? `${Math.round(Math.max(0, Math.min(100, percent)))}%` : "—";
        }

        function formatCurrencyAmount(amount, currency) {
            if (!Number.isFinite(amount)) return undefined;
            const code = typeof currency === "string" && currency.length > 0 ? currency : DEEPSEEK_FALLBACK_CURRENCY;
            try {
                let formatter = CURRENCY_FORMATTERS.get(code);
                if (formatter === undefined) {
                    formatter = new Intl.NumberFormat(undefined, { style: "currency", currency: code });
                    CURRENCY_FORMATTERS.set(code, formatter);
                    while (CURRENCY_FORMATTERS.size > MAX_CURRENCY_FORMATTERS) {
                        const oldest = CURRENCY_FORMATTERS.keys().next().value;
                        if (oldest === undefined) break;
                        CURRENCY_FORMATTERS.delete(oldest);
                    }
                }
                return formatter.format(amount);
            } catch {
                return `${formatQuotaNumber(amount)} ${code}`;
            }
        }

        function accountOverallState(quotaState, deepState) {
            const quotaData = quotaState?.usage !== undefined && quotaState?.usage !== null;
            const deepData = deepState?.data !== undefined && deepState?.data !== null;
            const hasError = (state) => ["error", "unavailable", "unauthenticated"].includes(state?.status);
            if (quotaData && deepData && !hasError(quotaState) && !hasError(deepState)) return "ready";
            if (quotaData || deepData) return "partial";
            if (["loading", "refreshing"].includes(quotaState?.status)
                || ["loading", "refreshing"].includes(deepState?.status)) return "loading";
            return "error";
        }

        function subscriptionVendorName(vendor) {
            if (typeof vendor !== "string" || vendor.length === 0) return "订阅";
            const known = VENDOR_BY_ID.get(vendor);
            return known?.name ?? vendor.charAt(0).toUpperCase() + vendor.slice(1);
        }

        /**
         * Amount-valued quota ("等价额度").
         *
         * Some subscriptions (Mistral) answer with a monthly budget in money or
         * credits instead of a percentage. The row keeps `used`/`limit` in that
         * native unit and flags `unit`, so the card shows the remaining
         * equivalent amount and only then the derived percentage.
         */
        function quotaRowAmount(row) {
            if (row?.unit !== "amount" && row?.unit !== "credits" && row?.unit !== "tokens") return undefined;
            if (!Number.isFinite(row?.limit) || !Number.isFinite(row?.used)) return undefined;
            const remaining = Math.max(0, row.limit - row.used);
            return {
                unit: row.unit,
                currency: typeof row.currency === "string" && row.currency.length > 0 ? row.currency : undefined,
                remaining,
                used: row.used,
                limit: row.limit
            };
        }

        /** Card text for one quota row: an equivalent amount when the vendor quotes one. */
        function quotaRowText(row) {
            const amount = quotaRowAmount(row);
            if (amount !== undefined) {
                if (amount.currency !== undefined) {
                    const money = formatCurrencyAmount(amount.remaining, amount.currency);
                    if (money !== undefined) return money;
                }
                const suffix = amount.unit === "credits" ? " credits" : amount.unit === "tokens" ? " tokens" : "";
                return `${formatQuotaNumber(amount.remaining)}${suffix}`;
            }
            return formatQuotaPercent(remainingPercentOf(row));
        }

        /**
         * Every configured vendor the card lists, in catalog order.
         *
         * A loaded usage wins; a configured vendor without a loaded usage still
         * appears so the card never hides a subscription that is set up.
         */
        function activeVendors(quotaState, configured) {
            const cache = quotaState?.usageByVendor ?? {};
            const loaded = Object.keys(cache);
            const list = typeof configured === "object" && configured !== null
                ? SUBSCRIPTION_VENDORS.filter((vendor) => configured[vendor.id] === true)
                    .map((vendor) => vendor.id)
                : [];
            const ids = [...new Set([...loaded, ...list])];
            return ids.sort((left, right) =>
                (VENDOR_ORDER_INDEX.get(left) ?? 999) - (VENDOR_ORDER_INDEX.get(right) ?? 999));
        }

        /** Vendor list + per-vendor usage rows + the vendors still without data. */
        function vendorEntries(quotaState, configured) {
            const cache = quotaState?.usageByVendor ?? {};
            const ids = activeVendors(quotaState, configured);
            const current = quotaState?.vendor;
            // The vendor being read comes first so its spinner/preview is visible.
            if (typeof current === "string" && ids.includes(current)) {
                ids.splice(ids.indexOf(current), 1);
                ids.unshift(current);
            }
            return ids.map((id) => ({
                id,
                name: subscriptionVendorName(id),
                usage: cache[id],
                pending: cache[id] === undefined
            }));
        }

        /** Pure card projection, also used by regression tests. */
        function balanceCardView(quotaState, deepState, modelLabel, configured) {
            const slots = quotaSlots(quotaState?.usage);
            const data = deepState?.data;
            const deepCurrency = data?.currency ?? DEEPSEEK_FALLBACK_CURRENCY;
            const vendor = VENDOR_BY_ID.get(quotaState?.vendor);
            const vendorName = subscriptionVendorName(quotaState?.vendor);
            const balanceText = formatCurrencyAmount(data?.totalBalance, deepCurrency) ?? "—";
            const todayText = formatCurrencyAmount(
                data?.todayUsage,
                data?.todayUsageCurrency ?? deepCurrency
            ) ?? "—";
            const views = slots.map((slot) => {
                const percent = remainingPercentOf(slot.row);
                const amount = quotaRowAmount(slot.row);
                return {
                    id: slot.id,
                    label: slot.label,
                    bar: slot.bar === true,
                    depth: Number.isFinite(slot.depth) ? slot.depth : 0,
                    percent,
                    amount,
                    text: quotaRowText(slot.row),
                    resetAt: slot.row?.resetAt
                };
            });
            // Short window inside, long window outside.
            const renderedViews = [...views].sort((a, b) => b.depth - a.depth);
            const lines = [];
            if (views.length === 0) {
                lines.push(typeof quotaState?.error === "string" && quotaState.error.length > 0
                    ? `${vendorName}：${quotaState.error}`
                    : `${vendorName}：额度未提供`);
            }
            for (const view of views) {
                const reset = view.resetAt ? `，重置 ${formatResetAt(view.resetAt)}` : "";
                if (view.amount !== undefined) {
                    const percent = view.percent === undefined ? "" : `（剩余 ${Math.round(view.percent)}%）`;
                    lines.push(`${vendorName} ${view.label}：剩余等价额度 ${view.text}${percent}${reset}`);
                } else if (view.percent === undefined) {
                    lines.push(`${vendorName} ${view.label}：未提供`);
                } else {
                    lines.push(`${vendorName} ${view.label}：剩余 ${Math.round(view.percent)}%${reset}`);
                }
            }
            const entries = vendorEntries(quotaState, configured);
            for (const entry of entries) {
                if (entry.id === quotaState?.vendor) continue;
                const rows = quotaSlots(entry.usage);
                if (rows.length === 0) {
                    lines.push(`${entry.name}：${entry.pending ? "读取中" : "额度未提供"}`);
                    continue;
                }
                // Other subscriptions keep the exact card layout untouched; they
                // are reachable through the same hover tooltip as the active one.
                lines.push(`其他订阅：`);
                lines.push(...rows.map((slot) => {
                    const percent = remainingPercentOf(slot.row);
                    const opening = `· ${entry.name} ${slot.label}`;
                    if (quotaRowAmount(slot.row) === undefined) {
                        return percent === undefined
                            ? `${opening}：未提供`
                            : `${opening}：剩余 ${Math.round(percent)}%`;
                    }
                    const detail = percent === undefined ? "" : `（剩余 ${Math.round(percent)}%）`;
                    return `${opening}：剩余等价额度 ${quotaRowText(slot.row)}${detail}`;
                }));
            }
            const month = monthQuotaInfo(quotaState?.usage);
            if (month.source === "booster" && !views.some((view) => view.id === "month")) {
                lines.push(`${vendorName} Booster 月度限额（不是订阅固定月额度）：剩余 ${Math.round(month.percent)}%`);
            }
            if (data === undefined || data === null) {
                lines.push(`DeepSeek 账户：${deepState?.error ?? "余额与今日用量不可用"}`);
            } else {
                lines.push(`DeepSeek 余额：${balanceText}${data.stale === true ? "（余额未刷新）" : ""}`);
                lines.push(`DeepSeek 今日已用：${todayText}${data.usageLabel ? `（${data.usageLabel}）` : ""}`);
                if (data.rechargeBalance !== undefined) {
                    lines.push(`DeepSeek 充值余额：${formatCurrencyAmount(data.rechargeBalance, deepCurrency) ?? "—"}`);
                }
                if (data.bonusBalance !== undefined) {
                    lines.push(`DeepSeek 赠金：${formatCurrencyAmount(data.bonusBalance, deepCurrency) ?? "—"}`);
                }
            }
            if (quotaState?.error !== undefined && quotaState?.usage !== undefined) {
                lines.push(`${vendorName} 刷新提示：${quotaState.error}`);
            }
            if (deepState?.error !== undefined && data !== undefined) {
                lines.push(`DeepSeek 刷新提示：${deepState.error}`);
            }
            return {
                entries,
                vendorName,
                modelName: typeof modelLabel === "string" && modelLabel.length > 0 ? modelLabel : "当前模型",
                planName: quotaState?.usage?.plan ?? vendor?.plan ?? "订阅",
                slots: views,
                renderedSlots: renderedViews,
                balanceText,
                todayText,
                balanceTone: Number.isFinite(data?.totalBalance) && data.totalBalance <= 5 ? "low" : "default",
                planTone: quotaState?.status === "ready" || (quotaState?.status === "refreshing" && quotaState?.usage != null)
                    ? "connected"
                    : "error",
                accountState: accountOverallState(quotaState, deepState),
                title: lines.join("\n")
            };
        }

        const balanceCss = `
.dsh-dsm-balanceCard {
    box-sizing: border-box;
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 3px;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    padding: 5px 6px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-md, 8px);
    background: var(--dsw-alias-bg-layer-1, transparent);
    color: var(--dsw-alias-label-secondary);
    font-size: 11px;
    line-height: 15px;
}
.dsh-dsm-balanceContext {
    display: flex;
    min-width: 0;
    align-items: baseline;
    gap: 6px;
}
.dsh-dsm-balanceModel {
    min-width: 0;
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.dsh-dsm-balancePlan {
    flex: none;
    max-width: 50%;
    margin-left: auto;
    overflow: hidden;
    color: var(--dsw-alias-label-caption);
    font-size: 10px;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.dsh-dsm-balancePlan[data-tone=connected] { color: #2fa24c; }
.dsh-dsm-balancePlan[data-tone=error] { color: #e0433f; }
.dsh-dsm-balanceRings {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
}
.dsh-dsm-quotaRow {
    display: flex;
    min-width: 0;
    flex: 1 0 100%;
    flex-direction: column;
    gap: 3px;
}
.dsh-dsm-quotaHead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}
.dsh-dsm-quotaName {
    overflow: hidden;
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.dsh-dsm-quotaBar {
    display: block;
    width: 100%;
    height: 5px;
    overflow: hidden;
    border-radius: 3px;
    background: var(--dsw-alias-border-l2);
}
.dsh-dsm-quotaFill {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--dsw-alias-label-secondary);
    transition: width .2s ease;
}
.dsh-dsm-quotaFill[data-tone=ok] { background: #2fa24c; }
.dsh-dsm-quotaFill[data-tone=low] { background: #e0433f; }
.dsh-dsm-ringItem {
    display: flex;
    min-width: 0;
    flex: 1 1 0;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
}
.dsh-dsm-ringValue {
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    line-height: 16px;
    text-align: right;
}
.dsh-dsm-ringValue[data-tone=ok] { color: #2fa24c; }
.dsh-dsm-ringValue[data-tone=low] { color: #e0433f; }
.dsh-dsm-ringLabel {
    max-width: 100%;
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    font-size: 10px;
    line-height: 14px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.dsh-dsm-balanceStats {
    display: grid;
    min-width: 0;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 8px;
}
.dsh-dsm-stat {
    display: flex;
    min-width: 0;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px;
}
.dsh-dsm-statLabel {
    color: var(--dsw-alias-label-primary);
    font-size: 10px;
    line-height: 14px;
}
.dsh-dsm-statValue {
    max-width: 100%;
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.dsh-dsm-statValue[data-tone=low] { color: #e0433f; }
.dsh-dsm-balanceNarrow {
    width: auto;
    flex: 0 1 auto;
    align-self: center;
    padding: 3px;
    gap: 3px;
    border: 0;
    background: transparent;
    cursor: pointer;
}
.dsh-dsm-balanceNarrow .dsh-dsm-balanceRings {
    flex-direction: column;
    align-items: center;
    gap: 1px;
}
.dsh-dsm-balanceNarrow .dsh-dsm-quotaRow {
    flex: 0 0 auto;
}
.dsh-dsm-balanceNarrow .dsh-dsm-ringItem {
    flex-direction: row;
    gap: 3px;
}
.dsh-dsm-balanceNarrow .dsh-dsm-ringLabel,
.dsh-dsm-balanceNarrow .dsh-dsm-quotaName,
.dsh-dsm-balanceNarrow .dsh-dsm-quotaBar,
.dsh-dsm-balanceNarrow .dsh-dsm-balanceStats {
    display: none;
}
.dsh-dsm-balanceNarrow:focus-visible {
    outline: 2px solid var(--dsw-alias-state-business-primary);
    outline-offset: 1px;
}
`;

        function runningSessionIds(state) {
            const byId = state?.byId;
            if (byId === null || typeof byId !== "object") return "";
            const running = [];
            for (const id in byId) {
                if (Object.hasOwn(byId, id) && byId[id]?.running === true) running.push(id);
            }
            if (running.length === 0) return "";
            if (running.length === 1) return running[0];
            running.sort();
            return running.join(",");
        }

        function sameStringList(left, right) {
            if (left === right) return true;
            if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
            for (let i = 0; i < left.length; i += 1) {
                if (left[i] !== right[i]) return false;
            }
            return true;
        }

        function endedRunningSessions(previousIds, currentIds) {
            const previous = new Set(previousIds === "" ? [] : String(previousIds ?? "").split(","));
            const current = new Set(currentIds === "" ? [] : String(currentIds ?? "").split(","));
            return [...previous].some((id) => !current.has(id));
        }

        function useNoSessions(selector) {
            return selector({ byId: {} });
        }

        function quotaTone(percent) {
            if (!Number.isFinite(percent)) return "unknown";
            if (percent < 10) return "low";
            if (percent > 10) return "ok";
            return "default";
        }

        function quotaSlotNode(view) {
            const tone = quotaTone(view.percent);
            const barWidth = Number.isFinite(view.percent) ? Math.max(0, Math.min(100, view.percent)) : 0;
            const percent = react.createElement("span", {
                className: "dsh-dsm-ringValue",
                "data-tone": tone
            }, view.text);
            const bar = react.createElement("span", { className: "dsh-dsm-quotaBar", "aria-hidden": true },
                react.createElement("span", {
                    className: "dsh-dsm-quotaFill",
                    "data-tone": tone,
                    style: { width: `${barWidth}%` }
                }));
            if (view.bar) {
                return react.createElement("div", { className: "dsh-dsm-quotaRow", key: view.id },
                    react.createElement("div", { className: "dsh-dsm-quotaHead" },
                        react.createElement("span", { className: "dsh-dsm-quotaName" }, view.label),
                        percent),
                    bar);
            }
            return react.createElement("div", { className: "dsh-dsm-ringItem", key: view.id },
                react.createElement("span", { className: "dsh-dsm-ringLabel" }, view.label),
                percent);
        }

        function useDirectorySnapshot(directory) {
            const read = () => (directory !== undefined && typeof directory.getSnapshot === "function"
                ? directory.getSnapshot()
                : undefined);
            const [snapshot, setSnapshot] = react.useState(read);
            const loadedDirectories = react.useRef(new WeakSet());
            react.useEffect(() => {
                const current = read();
                setSnapshot(current);
                if (directory === undefined) return undefined;
                if (typeof directory.load === "function" && !loadedDirectories.current.has(directory)) {
                    loadedDirectories.current.add(directory);
                    if (current?.current === undefined || !Array.isArray(current?.groups) || current.groups.length === 0) {
                        void directory.load().catch(() => {});
                    }
                }
                if (typeof directory.subscribe !== "function") return undefined;
                return directory.subscribe(() => {
                    setSnapshot(read());
                });
            }, [directory]);
            return snapshot;
        }

        /**
         * Automatic refresh cadence for the sidebar card.
         *
         * The timer ticks once a minute and the guard decides whether the
         * five-minute window has actually elapsed, so a background tab that
         * was throttled still refreshes as soon as it becomes visible again.
         */
        const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
        const AUTO_REFRESH_TICK_MS = 60 * 1000;

        /**
         * Whether the periodic refresh should fire now.
         *
         * @param {{ now?: number, lastAt?: number, hidden?: boolean, intervalMs?: number }} input
         * @returns {boolean} `true` only when visible and the interval elapsed.
         */
        function shouldAutoRefresh({ now = Date.now(), lastAt, hidden = false, intervalMs = AUTO_REFRESH_INTERVAL_MS } = {}) {
            if (hidden) return false;
            if (!Number.isFinite(lastAt)) return false;
            if (!Number.isFinite(now)) return false;
            // A clock move backwards must not stall the timer forever.
            if (now <= lastAt) return now < lastAt;
            return now - lastAt >= intervalMs;
        }

        function BalanceCard({ rpc, wide, useSessions, modelDirectories, getRemote }) {
            const [quotaState, refreshQuota] = useQuotaController(rpc, { autoStart: false });
            const [deepState, refreshDeep] = useDeepSeekController(rpc);
            const [configuredVendors, setConfiguredVendors] = react.useState(EMPTY_CONFIGURED_LIST);
            const narrow = wide === false;
            const preferredVendor = react.useRef(undefined);
            const initialRequested = react.useRef(false);
            const subscriberVendor = react.useMemo(() => readActiveVendor(), []);
            const busy = ["loading", "refreshing"].includes(quotaState.status)
                || ["loading", "refreshing"].includes(deepState.status);
            const lastRefreshAt = react.useRef(Date.now());
            const busyRef = react.useRef(busy);
            busyRef.current = busy;
            const configuredRef = react.useRef(configuredVendors);
            configuredRef.current = configuredVendors;
            const refreshAll = react.useCallback(() => {
                lastRefreshAt.current = Date.now();
                // The selected vendor is the only primary read; the rest only
                // refresh their cached entries so the card cannot jump around.
                refreshQuota(true, preferredVendor.current);
                for (const vendor of configuredRef.current) {
                    if (vendor !== preferredVendor.current) refreshQuota(true, vendor, { primary: false });
                }
                refreshDeep(true);
            }, [refreshQuota, refreshDeep]);
            const sessionsHook = typeof useSessions === "function" ? useSessions : useNoSessions;
            const runningIds = sessionsHook(runningSessionIds);
            const activeSessionId = sessionsHook(activeSessionIdOf);
            const directory = react.useMemo(() => {
                if (modelDirectories === undefined || typeof modelDirectories?.directoryFor !== "function") return undefined;
                try {
                    return modelDirectories.directoryFor(activeSessionId);
                } catch {
                    return undefined;
                }
            }, [modelDirectories, activeSessionId]);
            const directorySnapshot = useDirectorySnapshot(directory);
            const sessionModelKey = sessionsHook(activeModelKey);
            const resolvedSelection = react.useMemo(
                () => resolveCardModel(sessionModelKey, directorySnapshot),
                [sessionModelKey, directorySnapshot]
            );
            const modelProvider = resolvedSelection?.provider;
            const modelMeta = resolvedSelection?.providerMeta;
            const modelLabel = [resolvedSelection?.provider, resolvedSelection?.model]
                .filter((part) => typeof part === "string" && part.length > 0)
                .join(" ") || undefined;
            const modelVendor = vendorForModel(modelLabel, modelProvider, modelMeta);
            // A provider the id alone cannot place (a hand-declared API route) is
            // resolved from the endpoint DSH has configured for it. The lookup only
            // decides which stored quota the card shows; it never touches how any
            // request is sent.
            const routeResolver = react.useMemo(() => createProviderRouteResolver(), []);
            const [routeVendor, setRouteVendor] = react.useState(undefined);
            const [routeRevision, setRouteRevision] = react.useState(0);
            react.useEffect(() => {
                if (modelVendor !== undefined || typeof modelProvider !== "string" || modelProvider.length === 0) {
                    setRouteVendor(undefined);
                    return undefined;
                }
                let cancelled = false;
                void vendorForProviderRoute(undefined, modelProvider, routeResolver, getRemote)
                    .then((vendor) => {
                        if (!cancelled) setRouteVendor(vendor);
                    })
                    .catch(() => {
                        // Best effort: the card keeps the vendor it already shows.
                    });
                return () => {
                    cancelled = true;
                };
            }, [modelVendor, modelProvider, routeResolver, getRemote, routeRevision]);
            const followedVendor = modelVendor ?? routeVendor;
            const modelVendorRef = react.useRef(undefined);
            modelVendorRef.current = followedVendor;
            const mountedRef = react.useRef(true);
            react.useEffect(() => {
                mountedRef.current = true;
                return () => { mountedRef.current = false; };
            }, []);

            const syncConfiguredVendors = react.useCallback((force = false) => {
                if (rpc === undefined || rpc === null || typeof rpc.call !== "function") return;
                void rpc.call(ACCOUNT_CHANNEL, "auth/status", {})
                    .then(unwrapSubscriptionRpc)
                    .then((status) => {
                        if (!mountedRef.current) return;
                        const vendors = status?.vendors;
                        if (vendors === null || typeof vendors !== "object") return;
                        const hidden = readStoredList(SUBSCRIPTION_HIDDEN_KEY);
                        const activeList = vendorOrder(hidden).filter((id) =>
                            vendors[id]?.configured === true && vendors[id]?.needsReconnect !== true);
                        setConfiguredVendors((previous) => (sameStringList(previous, activeList) ? previous : activeList));
                        for (const vendor of activeList) {
                            if (vendor !== preferredVendor.current && vendor !== modelVendorRef.current) {
                                refreshQuota(force, vendor, { primary: false });
                            }
                        }
                    })
                    .catch(() => {});
            }, [rpc, refreshQuota]);

            // Configured vendors plus everything already read: the active card is
            // driven by live data, not by the stored order snapshot.
            const view = react.useMemo(() => balanceCardView(quotaState, deepState, modelLabel, Object.fromEntries(
                [...new Set([...configuredVendors, ...Object.keys(quotaState?.usageByVendor ?? {}), ...(quotaState?.vendor ? [quotaState.vendor] : [])])]
                    .filter((vendor) => typeof vendor === "string" && vendor.length > 0)
                    .map((vendor) => [vendor, true])
            )), [quotaState, deepState, modelLabel, configuredVendors]);
            const previousRunning = react.useRef(runningIds);
            react.useEffect(() => {
                const ended = endedRunningSessions(previousRunning.current, runningIds);
                previousRunning.current = runningIds;
                if (ended) refreshAll();
            }, [runningIds, refreshAll]);
            react.useEffect(() => {
                if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
                const onAuth = () => {
                    // The settings page announces a finished verification; the
                    // freshly verified vendor becomes the one the card shows and
                    // its usage is read once instead of firing duplicate RPCs.
                    initialRequested.current = true;
                    lastRefreshAt.current = Date.now();
                    const active = modelVendorRef.current ?? readActiveVendor() ?? preferredVendor.current;
                    preferredVendor.current = active;
                    refreshQuota(true, active);
                    refreshDeep(true);
                    syncConfiguredVendors(true);
                };
                window.addEventListener(SUBSCRIPTION_AUTH_EVENT, onAuth);
                return () => window.removeEventListener(SUBSCRIPTION_AUTH_EVENT, onAuth);
            }, [syncConfiguredVendors, refreshQuota, refreshDeep]);
            // A finished verification or a late remote service can change the
            // answer of the endpoint lookup, so the card asks again.
            react.useEffect(() => {
                if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
                const onRoutes = () => {
                    routeResolver.clear();
                    setRouteRevision((revision) => revision + 1);
                };
                window.addEventListener(SUBSCRIPTION_AUTH_EVENT, onRoutes);
                window.addEventListener(SUBSCRIPTION_REMOTE_EVENT, onRoutes);
                return () => {
                    window.removeEventListener(SUBSCRIPTION_AUTH_EVENT, onRoutes);
                    window.removeEventListener(SUBSCRIPTION_REMOTE_EVENT, onRoutes);
                };
            }, [routeResolver]);
            react.useEffect(() => {
                initialRequested.current = false;
                syncConfiguredVendors();
            }, [syncConfiguredVendors]);
            // Five-minute cadence: one ticker for the card, skipped while the
            // page is hidden or a request is still in flight. A manual refresh
            // or a turn-end refresh resets the window through `refreshAll`.
            react.useEffect(() => {
                const timer = setInterval(() => {
                    const hidden = typeof document !== "undefined" && document.hidden === true;
                    if (busyRef.current) return;
                    if (!shouldAutoRefresh({ lastAt: lastRefreshAt.current, hidden })) return;
                    refreshAll();
                }, AUTO_REFRESH_TICK_MS);
                if (typeof timer?.unref === "function") timer.unref();
                return () => clearInterval(timer);
            }, [refreshAll]);
            // One initialization request. A subscription is chosen from the provider
            // route or, for a hand-declared route, its configured endpoint: an
            // unrecognized route keeps the last vendor and never triggers a refresh,
            // a recognized one switches immediately.
            react.useEffect(() => {
                if (followedVendor !== undefined) {
                    initialRequested.current = true;
                    if (followedVendor === preferredVendor.current && followedVendor === quotaState.vendor) return;
                    preferredVendor.current = followedVendor;
                    refreshQuota(true, followedVendor);
                    return;
                }
                if (initialRequested.current) return;
                initialRequested.current = true;
                const initial = preferredVendor.current ?? subscriberVendor;
                preferredVendor.current = initial;
                refreshQuota(false, initial);
            }, [followedVendor, subscriberVendor, quotaState.vendor, refreshQuota, rpc]);

            if (narrow) {
                return react.createElement(
                    "section",
                    {
                        className: "dsh-dsm-balanceCard dsh-dsm-balanceNarrow",
                        role: "button",
                        tabIndex: 0,
                        "aria-label": `${view.title}。点击刷新`,
                        "aria-busy": busy,
                        "data-dsh-plugin": name,
                        onClick: refreshAll,
                        onKeyDown: (event) => {
                            if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                refreshAll();
                            }
                        }
                    },
                    react.createElement("div", { className: "dsh-dsm-balanceRings" },
                        view.slots.length === 0
                            ? react.createElement("span", { className: "dsh-dsm-ringValue", "data-tone": "unknown" }, "—")
                            : view.renderedSlots.map(quotaSlotNode)),
                );
            }

            return react.createElement(
                "section",
                {
                    className: "dsh-dsm-balanceCard",
                    role: "button",
                    tabIndex: 0,
                    "aria-label": "今日消耗与剩余余额。点击刷新",
                    "aria-busy": busy,
                    "data-dsh-plugin": name,
                    onClick: refreshAll,
                    onKeyDown: (event) => {
                        if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            refreshAll();
                        }
                    }
                },
                react.createElement("div", { className: "dsh-dsm-balanceContext" },
                    react.createElement("span", { className: "dsh-dsm-balanceModel" }, view.modelName),
                    react.createElement("span", { className: "dsh-dsm-balancePlan", "data-tone": view.planTone }, view.planName)),
                react.createElement("div", { className: "dsh-dsm-balanceRings" },
                    view.slots.length === 0
                        ? react.createElement("span", { className: "dsh-dsm-ringValue", "data-tone": "unknown" }, "—")
                        : view.renderedSlots.map(quotaSlotNode)),
                react.createElement("div", { className: "dsh-dsm-balanceStats" },
                    react.createElement("div", { className: "dsh-dsm-stat" },
                        react.createElement("span", { className: "dsh-dsm-statLabel" }, "余额"),
                        react.createElement("strong", { className: "dsh-dsm-statValue", "data-tone": view.balanceTone }, view.balanceText)),
                    react.createElement("div", { className: "dsh-dsm-stat" },
                        react.createElement("span", { className: "dsh-dsm-statLabel" }, "今日"),
                        react.createElement("strong", { className: "dsh-dsm-statValue" }, view.todayText))),
            );
        }
