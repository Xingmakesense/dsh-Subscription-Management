        // Precomputed vendor indices, provider/host matching, and DSH active model selection.
        const VENDOR_ORDER_INDEX = new Map(SUBSCRIPTION_VENDORS.map((vendor, index) => [vendor.id, index]));

        function buildRouteIds(vendor) {
            const explicit = Array.isArray(vendor?.providerIds) ? vendor.providerIds
                : Array.isArray(vendor?.modelAliases) ? vendor.modelAliases : [];
            return [...new Set([vendor?.id, ...explicit]
                .filter((id) => typeof id === "string" && id.trim().length > 0)
                .map((id) => id.trim().toLowerCase()))];
        }

        const VENDOR_ROUTE_IDS = new Map(
            SUBSCRIPTION_VENDORS.map((vendor) => [vendor.id, buildRouteIds(vendor)])
        );

        // Unambiguous API hosts only. Shared consumer platforms (google.com,
        // claude.ai, chatgpt.com) are omitted so standard API-key providers
        // never hijack OAuth subscription quotas.
        const AMBIGUOUS_HOSTS = new Set(["google.com", "claude.ai", "chatgpt.com"]);
        const VENDOR_BY_HOST = new Map();
        for (const vendor of SUBSCRIPTION_VENDORS) {
            if (typeof vendor.host === "string" && vendor.host.length > 0) {
                const host = vendor.host.trim().toLowerCase();
                if (!AMBIGUOUS_HOSTS.has(host)) VENDOR_BY_HOST.set(host, vendor.id);
            }
        }

        /**
         * The exact DSH provider routes a subscription owns.
         *
         * Uses precomputed lowercase route lists for catalog vendors and falls
         * back to dynamic normalization for ad-hoc test objects.
         */
        function providerRouteIds(vendor) {
            if (vendor?.id !== undefined && VENDOR_ROUTE_IDS.has(vendor.id)) {
                return VENDOR_ROUTE_IDS.get(vendor.id);
            }
            return buildRouteIds(vendor);
        }

        /**
         * Split a provider identifier or display name into lowercase words,
         * handling hyphens, underscores, spaces, and camelCase boundaries
         * while preserving dots inside domain ids like `z.ai`.
         */
        function providerWords(provider) {
            if (typeof provider !== "string") return [];
            return provider
                .trim()
                .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
                .toLowerCase()
                .split(/[^a-z0-9.]+/u)
                .map((word) => word.replace(/^\.+|\.+$/gu, ""))
                .filter((word) => word.length > 0);
        }

        /** Match an unambiguous vendor endpoint hostname (e.g. `https://api.mistral.ai/v1` -> `mistral`). */
        function vendorForHost(baseURL) {
            if (typeof baseURL !== "string" || baseURL.trim().length === 0) return undefined;
            let host;
            try {
                const url = new URL(baseURL.trim());
                if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
                host = url.hostname.toLowerCase();
            } catch {
                return undefined;
            }
            for (const [vendorHost, vendorId] of VENDOR_BY_HOST) {
                if (host === vendorHost || host.endsWith(`.${vendorHost}`)) return vendorId;
            }
            return undefined;
        }

        function vendorForExactProvider(provider) {
            const route = typeof provider === "string" ? provider.trim().toLowerCase() : "";
            if (route.length === 0) return undefined;
            return SUBSCRIPTION_VENDORS.find((vendor) => providerRouteIds(vendor).includes(route))?.id;
        }

        function vendorForProviderWords(provider) {
            const words = providerWords(provider);
            if (words.length === 0) return undefined;
            return SUBSCRIPTION_VENDORS.find((vendor) =>
                providerRouteIds(vendor).some((id) => words.includes(id)))?.id;
        }

        /**
         * Which subscription vendor owns a provider route.
         *
         * Only the **provider** (id, display name, or unambiguous endpoint host)
         * is evidence — never the model name. Exact id matches win first, then
         * word-level matches (including camelCase like `mistralApi`), then
         * optional provider metadata (`baseURL`, `displayName`).
         */
        function vendorForProvider(provider, meta) {
            const exact = vendorForExactProvider(provider);
            if (exact !== undefined) return exact;
            const byWords = vendorForProviderWords(provider);
            if (byWords !== undefined) return byWords;
            if (meta !== null && typeof meta === "object") {
                const byHost = vendorForHost(meta.baseURL ?? meta.baseUrl ?? meta.url);
                if (byHost !== undefined) return byHost;
                const displayName = meta.displayName ?? meta.name;
                if (typeof displayName === "string" && displayName.trim().length > 0) {
                    const byName = vendorForExactProvider(displayName) ?? vendorForProviderWords(displayName);
                    if (byName !== undefined) return byName;
                }
            }
            return undefined;
        }

        /** Which subscription vendor the selected model belongs to, if any. */
        function vendorForModel(model, provider, meta) {
            if (typeof provider === "string" && provider.trim().length > 0) {
                return vendorForProvider(provider, meta);
            }
            if (meta !== null && typeof meta === "object") {
                const byHost = vendorForHost(meta.baseURL ?? meta.baseUrl ?? meta.url);
                if (byHost !== undefined) return byHost;
            }
            // Without a provider field, only an exact provider route matches;
            // bare model names like `mistral-large-4` or `glm-4.6` never match.
            return vendorForExactProvider(model);
        }

        /** Active session id from DSH's session store snapshot. */
        function activeSessionIdOf(state) {
            const explicit = state?.activeSessionId ?? state?.selectedSessionId ?? state?.currentSessionId;
            if (typeof explicit === "string" && explicit.length > 0) return explicit;
            const sessions = Object.values(state?.byId ?? {});
            const current = sessions.find((session) => (session?.retainedBy?.mainView ?? 0) > 0)
                ?? sessions.find((session) => session?.active === true || session?.focused === true)
                ?? sessions.find((session) => session?.id !== undefined && session?.running === true);
            return current?.id;
        }

        function unwrapRawSelection(raw) {
            if (raw === undefined || raw === null) return undefined;
            if (typeof raw === "string") return raw;
            if (typeof raw !== "object") return undefined;
            for (const key of ["next", "current", "effective", "selected", "active", "value"]) {
                if (raw[key] !== undefined && raw[key] !== null) return unwrapRawSelection(raw[key]);
            }
            return raw;
        }

        function normalizeSelectionObject(selection, groups) {
            if (selection === undefined || selection === null) return undefined;
            if (typeof selection === "string") {
                const trimmed = selection.trim();
                return trimmed.length > 0 ? { model: trimmed } : undefined;
            }
            if (typeof selection !== "object") return undefined;
            const model = selection.model ?? selection.modelId ?? selection.id;
            const provider = selection.provider ?? selection.providerId ?? selection.directory ?? selection.vendor;
            const hasModel = typeof model === "string" && model.trim().length > 0;
            const hasProvider = typeof provider === "string" && provider.trim().length > 0;
            if (!hasModel && !hasProvider) return undefined;

            const group = hasProvider && Array.isArray(groups)
                ? groups.find((entry) => entry?.id === provider)
                : undefined;
            const resolvedUrl = selection.baseURL ?? selection.baseUrl ?? group?.baseURL ?? group?.baseUrl;
            const resolvedName = selection.providerName ?? selection.displayName ?? group?.displayName ?? group?.name;
            const providerMeta = typeof resolvedUrl === "string" || typeof resolvedName === "string"
                ? {
                    ...(typeof resolvedUrl === "string" ? { baseURL: resolvedUrl } : {}),
                    ...(typeof resolvedName === "string" ? { displayName: resolvedName } : {})
                }
                : undefined;

            return {
                ...(hasProvider ? { provider: provider.trim() } : {}),
                ...(hasModel ? { model: model.trim() } : {}),
                ...(providerMeta === undefined ? {} : { providerMeta })
            };
        }

        function rawSessionSelection(state) {
            const sessionId = activeSessionIdOf(state);
            const session = sessionId === undefined ? undefined : state?.byId?.[sessionId];
            const values = sessionId === undefined ? undefined : state?.projectionsBySession?.[sessionId]?.values;
            return unwrapRawSelection(
                values?.modelSelection
                ?? session?.modelSelection
                ?? state?.modelSelection
                ?? state?.defaultModelSelection
            );
        }

        /** Lightweight primitive selector for `useSessions` (avoids JSON serialization per render). */
        function activeModelKey(state) {
            const parsed = normalizeSelectionObject(rawSessionSelection(state));
            if (parsed === undefined) return "";
            return `${parsed.provider ?? ""}\0${parsed.model ?? ""}`;
        }

        /** Combine lightweight session key with `modelDirectories` snapshot and group metadata. */
        function resolveCardModel(sessionModelKey, directorySnapshot) {
            const groups = Array.isArray(directorySnapshot?.groups) ? directorySnapshot.groups : undefined;
            const fromDirectory = normalizeSelectionObject(unwrapRawSelection(directorySnapshot?.current), groups);
            let fromSession;
            if (typeof sessionModelKey === "string" && sessionModelKey.length > 0) {
                const sep = sessionModelKey.indexOf("\0");
                const provider = sep >= 0 ? sessionModelKey.slice(0, sep) : "";
                const model = sep >= 0 ? sessionModelKey.slice(sep + 1) : sessionModelKey;
                fromSession = normalizeSelectionObject({
                    ...(provider.length > 0 ? { provider } : {}),
                    ...(model.length > 0 ? { model } : {})
                }, groups);
            }
            if (fromDirectory?.provider !== undefined) {
                return fromSession?.provider !== undefined && fromSession.provider === fromDirectory.provider
                    ? { ...fromDirectory, ...fromSession, providerMeta: fromSession.providerMeta ?? fromDirectory.providerMeta }
                    : fromDirectory;
            }
            return fromSession;
        }

        /** Current session's model selection, merging session store and modelDirectories snapshot. */
        function activeModelSelection(state, directorySnapshot) {
            const groups = Array.isArray(directorySnapshot?.groups) ? directorySnapshot.groups : undefined;
            const fromSession = normalizeSelectionObject(rawSessionSelection(state), groups);
            const fromDirectory = normalizeSelectionObject(unwrapRawSelection(directorySnapshot?.current), groups);
            if (fromDirectory?.provider !== undefined) {
                return fromSession?.provider !== undefined && fromSession.provider === fromDirectory.provider
                    ? { ...fromDirectory, ...fromSession, providerMeta: fromSession.providerMeta ?? fromDirectory.providerMeta }
                    : fromDirectory;
            }
            return fromSession;
        }

        /** Display label for the selected model. */
        function activeModelLabel(state, directorySnapshot) {
            const selection = activeModelSelection(state, directorySnapshot);
            if (selection === undefined) return undefined;
            return [selection.provider, selection.model]
                .filter((part) => typeof part === "string" && part.length > 0)
                .join(" ") || undefined;
        }

        /** Exact DSH provider route of the selected model; the primary vendor signal. */
        function activeModelProvider(state, directorySnapshot) {
            return activeModelSelection(state, directorySnapshot)?.provider;
        }
