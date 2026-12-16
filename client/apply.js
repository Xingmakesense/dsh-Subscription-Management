        const BALANCE_SLOT = "sidebar.footer.action";
        const SETTINGS_SECTION_SLOT = "settings.section";

        function mountSubscription(ctx) {
            const connection = typeof ctx.get === "function" ? ctx.get("connection") : undefined;
            if (connection === undefined || connection === null || connection.rpc === undefined) return;
            ctx.inject(["slots", "connection"], (scope) => {
                let disposed = false;
                let disposeBalance;
                let disposeSettings;
                let remoteSettings;
                let remoteLlm;
                const timers = [];
                const notifyRemoteReady = () => {
                    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof Event === "function") {
                        window.dispatchEvent(new Event(SUBSCRIPTION_REMOTE_EVENT));
                    }
                };
                const attachRemote = (serviceKey, assign) => {
                    if (typeof scope.inject !== "function") return;
                    try {
                        scope.inject(["remote", serviceKey], (remoteScope) => {
                            if (disposed) return undefined;
                            const serviceName = serviceKey.slice("remote.".length);
                            let value;
                            try {
                                value = remoteScope.remote?.[serviceName];
                            } catch {
                                value = undefined;
                            }
                            if (value === undefined && typeof remoteScope.get === "function") {
                                value = remoteScope.get(serviceKey);
                            }
                            assign(value);
                            notifyRemoteReady();
                            const clear = () => {
                                assign(undefined);
                            };
                            if (typeof remoteScope.effect === "function") {
                                remoteScope.effect(() => clear);
                            } else {
                                return clear;
                            }
                        });
                    } catch {
                        // Optional remote sub-service; ignore if runtime rejects inject.
                    }
                };
                attachRemote("remote.settings", (value) => { remoteSettings = value; });
                attachRemote("remote.llm", (value) => { remoteLlm = value; });
                const readFallbackRemoteService = (serviceKey, serviceName) => {
                    const direct = (typeof scope.get === "function" ? scope.get(serviceKey) : undefined)
                        ?? (typeof ctx.get === "function" ? ctx.get(serviceKey) : undefined);
                    if (direct !== undefined) return direct;
                    const rawRemote = (typeof scope.get === "function" ? scope.get("remote") : undefined)
                        ?? (typeof ctx.get === "function" ? ctx.get("remote") : undefined);
                    if (rawRemote === undefined || rawRemote === null) return undefined;
                    try {
                        return rawRemote[serviceName];
                    } catch {
                        return undefined;
                    }
                };
                const getRemote = () => {
                    if (disposed) return undefined;
                    const settings = remoteSettings ?? readFallbackRemoteService("remote.settings", "settings");
                    const llm = remoteLlm ?? readFallbackRemoteService("remote.llm", "llm");
                    if (settings === undefined && llm === undefined) return undefined;
                    return {
                        ...(settings !== undefined ? { settings } : {}),
                        ...(llm !== undefined ? { llm } : {})
                    };
                };
                const clearTimers = () => {
                    for (const timer of timers) clearTimeout(timer);
                    timers.length = 0;
                };
                const install = () => {
                    if (disposed) return true;
                    if (disposeBalance !== undefined && disposeSettings !== undefined) {
                        clearTimers();
                        return true;
                    }
                    const slots = scope.get("slots");
                    const rpc = scope.get("connection")?.rpc ?? connection.rpc;
                    if (slots === undefined || rpc === undefined) return false;
                    const modelDirectories = scope.get("modelDirectories")
                        ?? (typeof ctx.get === "function" ? ctx.get("modelDirectories") : undefined);
                    if (disposeBalance === undefined) {
                        disposeBalance = slots.inject(BALANCE_SLOT, () => slots.register({
                            name: BALANCE_SLOT,
                            id: "dsh-subscription-management-balance",
                            order: 90,
                            inject: (wide) => (modelDirectories === undefined
                                ? { rpc, wide, getRemote }
                                : { rpc, wide, modelDirectories, getRemote })
                        }, BalanceCard));
                    }
                    if (disposeSettings === undefined) {
                        disposeSettings = slots.inject(SETTINGS_SECTION_SLOT, () => slots.register({
                            name: SETTINGS_SECTION_SLOT,
                            id: "dsh-subscription-management-auth",
                            order: 17,
                            label: "订阅管理",
                            inject: () => ({ rpc, getRemote })
                        }, SubscriptionSettings));
                    }
                    if (disposeBalance !== undefined && disposeSettings !== undefined) clearTimers();
                    return true;
                };
                if (!install()) {
                    for (const delay of [250, 1_000, 3_000]) {
                        timers.push(setTimeout(install, delay));
                    }
                }
                const cleanup = () => {
                    disposed = true;
                    remoteSettings = undefined;
                    remoteLlm = undefined;
                    clearTimers();
                    try { disposeSettings?.(); } catch { /* ignore */ }
                    try { disposeBalance?.(); } catch { /* ignore */ }
                };
                if (typeof scope.effect === "function") {
                    scope.effect(() => cleanup);
                }
                return cleanup;
            });
        }

        const apply = (ctx, config) => {
            const normalized = normalizeOptions(config);
            if (normalized.value?.enabled !== true) return;
            try {
                if (typeof ctx.effect === "function") ctx.effect(() => installStyle());
                else installStyle();
            } catch (error) {
                console.warn("[dsh-subscription-management] stylesheet skipped:", error);
            }
            try {
                mountSubscription(ctx);
            } catch (error) {
                console.warn("[dsh-subscription-management] mount skipped:", error);
            }
        };

        const Config = {
            "~standard": { version: 1, vendor: "dsh-subscription-management", validate: normalizeOptions }
        };

        exports.name = name;
        exports.inject = inject;
        exports.apply = apply;
        exports.Config = Config;
        if (typeof globalThis !== "undefined" && globalThis.__DSH_DSM_TEST__ === true) {
            exports.__test = {
                normalizeOptions,
                selectQuotaWindows,
                quotaSlots,
                remainingPercentOf,
                formatResetAt,
                monthQuotaInfo,
                classifyQuotaError,
                createQuotaController,
                unwrapSubscriptionRpc,
                normalizeDeepSeekBalance,
                readDeepSeekBalance,
                createDeepSeekController,
                classifyDeepSeekError,
                balanceCardView,
                formatQuotaPercent,
                formatCurrencyAmount,
                safeVendorLoginUrl,
                vendorOrder,
                readActiveVendor,
                reorderVendor,
                SUBSCRIPTION_VENDORS,
                vendorForModel,
                vendorForProvider,
                vendorForHost,
                providerWords,
                providerRouteTable,
                createProviderRouteResolver,
                vendorForProviderRoute,
                fetchProviderRoutes,
                vendorEntries,
                activeVendors,
                mergeUsageCache,
                providerRouteIds,
                vendorUsesConsoleApiKey,
                providerNeedsManualModelSetup,
                activeSessionIdOf,
                activeModelLabel,
                activeModelSelection,
                activeModelProvider,
                quotaRowAmount,
                quotaRowText,
                runningSessionIds,
                endedRunningSessions,
                AUTO_REFRESH_INTERVAL_MS,
                AUTO_REFRESH_TICK_MS,
                shouldAutoRefresh,
                modelDraftFromProvider,
                reorderList,
                mergeDiscoveredModels,
                projectNativeModelProviders,
                buildSettingsMutateOps,
                unwrapRemoteResult,
                filterVerifiedModelProviders,
                filterDiscoveredModels,
                applySelectedDiscoveredModels,
                enrichDiscoveredModel,
                SubscriptionSettings,
                SubscriptionAuthSettings,
                SubscriptionModelSettings,
                validateModelDraft,
                serializeModelDraft
            };
        }
