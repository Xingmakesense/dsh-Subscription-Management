        // Native-parity subscription model & provider editor mounted under settings.section.
        // Uses DSH native remote.settings + remote.llm + existing auth/status (zero custom model RPCs).
        const SETTINGS_NS = "dsh-subscription-management";
        const SUBSCRIPTION_REMOTE_EVENT = "dsh-subscription-management:remote";
        const MODEL_REASONING_PRESETS = __MODEL_REASONING_PRESETS__;
        const NATIVE_PROVIDER_ROUTES = Object.freeze([
            {
                provider: "protocom-aggregate",
                sectionKey: "protocom",
                groupKey: "aggregate",
                vendorId: "protocom",
                vendorName: "Protocom",
                defaultDisplayName: "Protocom Aggregate",
                defaultBaseURL: "https://relay.protocom.org",
                origin: "https://relay.protocom.org",
                defaultProtocol: "chat-completions",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "protocom-codex",
                sectionKey: "protocom",
                groupKey: "codex",
                vendorId: "protocom",
                vendorName: "Protocom",
                defaultDisplayName: "Protocom Codex",
                defaultBaseURL: "https://relay.protocom.org",
                origin: "https://relay.protocom.org",
                defaultProtocol: "responses",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "protocom-stepfun",
                sectionKey: "protocom",
                groupKey: "stepfun",
                vendorId: "protocom",
                vendorName: "Protocom",
                defaultDisplayName: "Protocom StepFun",
                defaultBaseURL: "https://relay.protocom.org",
                origin: "https://relay.protocom.org",
                defaultProtocol: "responses",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "protocom-grok",
                sectionKey: "protocom",
                groupKey: "grok",
                vendorId: "protocom",
                vendorName: "Protocom",
                defaultDisplayName: "Protocom Grok",
                defaultBaseURL: "https://relay.protocom.org",
                origin: "https://relay.protocom.org",
                defaultProtocol: "chat-completions",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "opencode-go-sub",
                sectionKey: "opencodeGo",
                groupKey: "go",
                vendorId: "opencode-go",
                vendorName: "OpenCode Go",
                defaultDisplayName: "OpenCode Go",
                defaultBaseURL: "https://opencode.ai/zen/go",
                origin: "https://opencode.ai",
                defaultProtocol: "chat-completions",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "commandcode",
                sectionKey: "commandcode",
                groupKey: "cc",
                vendorId: "commandcode",
                vendorName: "Command Code",
                defaultDisplayName: "Command Code",
                defaultBaseURL: "https://api.commandcode.ai/provider",
                origin: "https://api.commandcode.ai",
                defaultProtocol: "chat-completions",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "clinepass",
                sectionKey: "clinepass",
                groupKey: "clinepass",
                vendorId: "clinepass",
                vendorName: "ClinePass",
                defaultDisplayName: "ClinePass",
                defaultBaseURL: "https://api.cline.bot/api/v1",
                origin: "https://api.cline.bot",
                defaultProtocol: "chat-completions",
                supportedProtocols: ["chat-completions", "responses", "messages"]
            },
            {
                provider: "claude-subscription",
                sectionKey: "claudeSubscription",
                groupKey: "claude",
                vendorId: "claude",
                vendorName: "Claude",
                defaultDisplayName: "Claude Pro / Max",
                defaultBaseURL: "https://api.anthropic.com",
                origin: "https://api.anthropic.com",
                defaultProtocol: "messages",
                supportedProtocols: ["messages"]
            },
            {
                provider: "codex-subscription",
                sectionKey: "codexSubscription",
                groupKey: "codex",
                vendorId: "chatgpt",
                vendorName: "ChatGPT",
                defaultDisplayName: "ChatGPT Plus / Pro",
                defaultBaseURL: "https://chatgpt.com/backend-api/codex",
                origin: "https://chatgpt.com",
                defaultProtocol: "responses",
                supportedProtocols: ["responses"]
            },
            {
                provider: "mistral-subscription",
                sectionKey: "mistralSubscription",
                groupKey: "mistral",
                vendorId: "mistral",
                vendorName: "Mistral",
                defaultDisplayName: "Mistral Vibe",
                defaultBaseURL: "https://api.mistral.ai",
                origin: "https://api.mistral.ai",
                defaultProtocol: "responses",
                supportedProtocols: ["responses", "chat-completions"]
            }
        ]);
        const NATIVE_PROVIDER_ROUTE_MAP = new Map(NATIVE_PROVIDER_ROUTES.map((route) => [route.provider, route]));
        const PROTOCOL_LABELS = Object.freeze({
            responses: "OpenAI Responses",
            "chat-completions": "OpenAI Chat Completions",
            messages: "Anthropic Messages"
        });
        const REPLAY_POLICY_LABELS = Object.freeze({
            keep: "保留原文",
            drop: "丢弃历史助手文本",
            user: "改写为用户消息"
        });
        const EFFORT_PRESETS = Object.freeze(["off", "low", "medium", "high", "max"]);

        function unwrapRemoteResult(response, fallbackMessage = "远程服务调用失败") {
            if (response !== null && typeof response === "object" && "ok" in response) {
                if (response.ok === false) {
                    throw new Error(response.error?.message ?? fallbackMessage);
                }
                return response.value;
            }
            return response;
        }

        function projectNativeModelProviders({ configurableProviders, settingsView, authVendors } = {}) {
            const providersValue = settingsView?.value?.providers ?? {};
            const ownConfigurable = Array.isArray(configurableProviders)
                ? configurableProviders.filter((entry) => entry?.settingsNs === SETTINGS_NS && typeof entry?.provider === "string")
                : [];
            const routeEntries = ownConfigurable.length > 0
                ? ownConfigurable.map((entry) => ({
                    meta: NATIVE_PROVIDER_ROUTE_MAP.get(entry.provider),
                    configurable: entry
                })).filter((pair) => pair.meta !== undefined)
                : NATIVE_PROVIDER_ROUTES.map((meta) => ({ meta, configurable: undefined }));
            const validReplayModes = new Set(["keep", "drop", "user"]);
            return routeEntries.map(({ meta, configurable }) => {
                const section = providersValue?.[meta.sectionKey] ?? {};
                const rawGroup = section?.groups?.[meta.groupKey] ?? {};
                const vendorStatus = authVendors?.[meta.vendorId];
                const isGrouped = vendorStatus?.method === "api-key-groups";
                const configured = isGrouped
                    ? vendorStatus?.groups?.[meta.groupKey]?.configured === true
                    : vendorStatus?.configured === true;
                const verified = isGrouped
                    ? vendorStatus?.groups?.[meta.groupKey]?.verified === true
                    : vendorStatus?.verified === true;
                const rawDisplayName = typeof rawGroup.displayName === "string" && rawGroup.displayName.trim().length > 0
                    ? rawGroup.displayName.trim()
                    : (typeof configurable?.displayName === "string" && configurable.displayName.trim().length > 0
                        ? configurable.displayName.trim()
                        : meta.defaultDisplayName);
                const protocol = typeof rawGroup.protocol === "string" && meta.supportedProtocols.includes(rawGroup.protocol)
                    ? rawGroup.protocol
                    : meta.defaultProtocol;
                const customized = Array.isArray(rawGroup.models);
                const models = customized ? rawGroup.models.map(cloneModelEntry) : [];
                const streamIdleTimeoutMs = Number.isFinite(Number(section.streamIdleTimeoutMs)) && Number(section.streamIdleTimeoutMs) > 0
                    ? Number(section.streamIdleTimeoutMs)
                    : 300_000;
                return {
                    provider: meta.provider,
                    familyNs: meta.sectionKey,
                    sectionKey: meta.sectionKey,
                    groupKey: meta.groupKey,
                    vendorId: meta.vendorId,
                    vendorName: meta.vendorName,
                    configured,
                    verified,
                    enabled: rawGroup.enabled !== false,
                    displayName: rawDisplayName,
                    defaultDisplayName: meta.defaultDisplayName,
                    baseURL: typeof section.baseURL === "string" && section.baseURL.length > 0 ? section.baseURL : meta.defaultBaseURL,
                    defaultBaseURL: meta.defaultBaseURL,
                    origin: meta.origin,
                    allowCustomBaseURL: section.allowCustomBaseURL === true,
                    protocol,
                    supportedProtocols: meta.supportedProtocols,
                    replayReasoning: rawGroup.replayReasoning === true,
                    assistantTextReplay: validReplayModes.has(rawGroup.assistantTextReplay) ? rawGroup.assistantTextReplay : "keep",
                    streamIdleTimeoutMs,
                    customized,
                    models
                };
            });
        }

        function buildSettingsMutateOps(draft, providerEntry) {
            const sectionKey = providerEntry?.sectionKey ?? NATIVE_PROVIDER_ROUTE_MAP.get(draft?.provider)?.sectionKey;
            const groupKey = providerEntry?.groupKey ?? NATIVE_PROVIDER_ROUTE_MAP.get(draft?.provider)?.groupKey;
            if (!sectionKey || !groupKey) {
                throw new Error(`未知的提供方路由：${String(draft?.provider ?? "")}`);
            }
            const baseURL = String(draft.baseURL ?? "").trim().replace(/\/+$/u, "").replace(/\/v1$/u, "");
            const rawDisplayName = typeof draft.displayName === "string" ? draft.displayName.trim() : "";
            const ops = [
                { op: "set", path: ["providers", sectionKey, "baseURL"], value: baseURL },
                { op: "set", path: ["providers", sectionKey, "allowCustomBaseURL"], value: draft.allowCustomBaseURL === true },
                { op: "set", path: ["providers", sectionKey, "streamIdleTimeoutMs"], value: Math.round(Number(draft.streamIdleTimeoutMs)) },
                { op: "set", path: ["providers", sectionKey, "groups", groupKey, "enabled"], value: draft.enabled !== false },
                { op: "set", path: ["providers", sectionKey, "groups", groupKey, "protocol"], value: draft.protocol },
                { op: "set", path: ["providers", sectionKey, "groups", groupKey, "replayReasoning"], value: draft.replayReasoning === true },
                { op: "set", path: ["providers", sectionKey, "groups", groupKey, "assistantTextReplay"], value: draft.assistantTextReplay ?? "keep" }
            ];
            if (rawDisplayName.length === 0 || rawDisplayName === providerEntry?.defaultDisplayName) {
                ops.push({ op: "unset", path: ["providers", sectionKey, "groups", groupKey, "displayName"] });
            } else {
                ops.push({ op: "set", path: ["providers", sectionKey, "groups", groupKey, "displayName"], value: rawDisplayName });
            }
            if (draft.customized === false) {
                ops.push({ op: "unset", path: ["providers", sectionKey, "groups", groupKey, "models"] });
            } else {
                const serialized = serializeModelDraft(draft);
                ops.push({ op: "set", path: ["providers", sectionKey, "groups", groupKey, "models"], value: serialized.models ?? [] });
            }
            return ops;
        }

        function cloneModelEntry(model) {
            const rawEfforts = Array.isArray(model?.reasoning?.efforts)
                ? model.reasoning.efforts
                : (Array.isArray(model?.efforts) ? model.efforts : []);
            const efforts = rawEfforts.map((effort) => ({
                id: String(effort?.id ?? ""),
                name: String(effort?.name ?? effort?.id ?? "")
            }));
            const image = typeof model?.image === "boolean"
                ? model.image
                : Array.isArray(model?.inputModalities) && model.inputModalities.includes("image");
            const reasoningEnabled = typeof model?.reasoningEnabled === "boolean"
                ? model.reasoningEnabled
                : model?.reasoning?.enabled === true;
            const rawDefault = typeof model?.defaultEffort === "string"
                ? model.defaultEffort
                : model?.reasoning?.defaultEffort;
            return {
                id: String(model?.id ?? ""),
                name: String(model?.name ?? model?.id ?? ""),
                contextWindow: Number.isFinite(Number(model?.contextWindow)) && Number(model.contextWindow) > 0
                    ? Number(model.contextWindow)
                    : 200_000,
                maxTokens: Number.isFinite(Number(model?.maxTokens)) && Number(model.maxTokens) > 0
                    ? Number(model.maxTokens)
                    : "",
                image,
                reasoningEnabled,
                efforts,
                defaultEffort: typeof rawDefault === "string" && rawDefault.length > 0
                    ? rawDefault
                    : (efforts[0]?.id ?? "")
            };
        }

        function presetReasoningToEditable(raw) {
            if (raw === undefined || raw === null || raw === false) {
                return { enabled: false, efforts: [] };
            }
            const rawEfforts = Array.isArray(raw.efforts) ? raw.efforts : [];
            const efforts = [];
            const seen = new Set();
            for (const item of rawEfforts) {
                const id = typeof item === "string" ? item.trim() : String(item?.id ?? "").trim();
                if (!id || seen.has(id)) continue;
                seen.add(id);
                const nameText = typeof item === "object" && typeof item?.name === "string" && item.name.trim().length > 0
                    ? item.name.trim()
                    : id;
                efforts.push({ id, name: nameText });
            }
            if (efforts.length === 0) {
                return { enabled: false, efforts: [] };
            }
            const rawDefault = typeof raw.defaultEffort === "string" ? raw.defaultEffort.trim() : "";
            const defaultEffort = efforts.some((effort) => effort.id === rawDefault)
                ? rawDefault
                : efforts[0].id;
            return {
                enabled: true,
                efforts,
                defaultEffort
            };
        }

        function enrichDiscoveredModel(provider, rawModel) {
            const id = String(rawModel?.id ?? "").trim();
            const baseId = id.replace(/@\d+(?:\.\d+)?[kKmM]?$/u, "");
            const providerPreset = MODEL_REASONING_PRESETS?.[provider];
            const modelPreset = (id ? providerPreset?.models?.[id] : undefined)
                ?? (baseId ? providerPreset?.models?.[baseId] : undefined);
            const rawName = typeof rawModel?.name === "string" ? rawModel.name.trim() : "";
            const name = (rawName.length > 0 && rawName.toLowerCase() !== id.toLowerCase())
                ? rawName
                : (modelPreset?.displayName ?? (rawName || id));
            const hasExplicitReasoning = rawModel?.reasoning !== undefined || typeof rawModel?.reasoningEnabled === "boolean";
            const fallbackReasoning = hasExplicitReasoning
                ? undefined
                : (modelPreset?.reasoning === false
                    ? { enabled: false, efforts: [] }
                    : presetReasoningToEditable(modelPreset?.reasoning ?? providerPreset?.defaultReasoning));
            return cloneModelEntry({
                ...rawModel,
                id,
                name,
                ...(fallbackReasoning !== undefined ? { reasoning: fallbackReasoning } : {})
            });
        }

        function modelDraftFromProvider(provider) {
            return {
                provider: provider.provider,
                enabled: provider.enabled !== false,
                displayName: String(provider.displayName ?? provider.defaultDisplayName ?? provider.provider),
                baseURL: String(provider.baseURL ?? provider.defaultBaseURL ?? ""),
                allowCustomBaseURL: provider.allowCustomBaseURL === true,
                protocol: provider.protocol ?? provider.supportedProtocols?.[0] ?? "responses",
                replayReasoning: provider.replayReasoning === true,
                assistantTextReplay: provider.assistantTextReplay ?? "keep",
                streamIdleTimeoutMs: Number.isFinite(Number(provider.streamIdleTimeoutMs)) && Number(provider.streamIdleTimeoutMs) > 0
                    ? Number(provider.streamIdleTimeoutMs)
                    : 300_000,
                customized: provider.customized === true,
                models: Array.isArray(provider.models) ? provider.models.map(cloneModelEntry) : []
            };
        }

        function reorderList(list, fromIndex, toIndex) {
            if (!Array.isArray(list)) return [];
            if (fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length || fromIndex === toIndex) {
                return list;
            }
            const next = [...list];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            return next;
        }

        function mergeDiscoveredModels(existingModels, discoveredModels) {
            const existingById = new Map((Array.isArray(existingModels) ? existingModels : [])
                .map((item) => [String(item?.id ?? "").trim(), cloneModelEntry(item)]));
            const seen = new Set();
            const merged = [];
            for (const raw of (Array.isArray(discoveredModels) ? discoveredModels : [])) {
                const candidate = cloneModelEntry(raw);
                const id = candidate.id.trim();
                if (!id || seen.has(id)) continue;
                seen.add(id);
                const prev = existingById.get(id);
                if (prev !== undefined) {
                    merged.push({
                        ...prev,
                        contextWindow: candidate.contextWindow || prev.contextWindow,
                        ...(prev.maxTokens !== "" ? {} : { maxTokens: candidate.maxTokens })
                    });
                } else {
                    merged.push(candidate);
                }
            }
            return merged;
        }

        function filterVerifiedModelProviders(providers) {
            return (Array.isArray(providers) ? providers : []).filter((entry) => entry?.verified === true);
        }

        function filterDiscoveredModels(models, query) {
            const list = Array.isArray(models) ? models : [];
            const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
            if (needle.length === 0) return list;
            return list.filter((item) => {
                const id = String(item?.id ?? "").toLowerCase();
                const nameText = String(item?.name ?? "").toLowerCase();
                return id.includes(needle) || nameText.includes(needle);
            });
        }

        function applySelectedDiscoveredModels(existingModels, discoveredModels, selectedIds) {
            const selected = selectedIds instanceof Set
                ? selectedIds
                : new Set(Array.isArray(selectedIds) ? selectedIds : []);
            const chosen = (Array.isArray(discoveredModels) ? discoveredModels : [])
                .filter((item) => selected.has(String(item?.id ?? "").trim()));
            return mergeDiscoveredModels(existingModels, chosen);
        }

        function validateModelDraft(draft, meta) {
            if (!draft || typeof draft !== "object") return "配置草稿无效";
            const urlText = String(draft.baseURL ?? "").trim();
            if (urlText.length === 0) return "API 地址不能为空";
            let parsedUrl;
            try {
                parsedUrl = new URL(urlText);
            } catch {
                return "API 地址必须是有效的 http(s) URL";
            }
            if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
                return "API 地址必须使用 https 或 http 协议";
            }
            if (draft.allowCustomBaseURL !== true && meta?.origin && parsedUrl.origin !== meta.origin) {
                return `API 地址域名与官方 (${meta.origin}) 不一致，请勾选“允许非官方域名”`;
            }
            const timeout = Number(draft.streamIdleTimeoutMs);
            if (!Number.isFinite(timeout) || timeout <= 0) return "流空闲超时必须是正数";
            const seen = new Set();
            for (let index = 0; index < (draft.models?.length ?? 0); index += 1) {
                const entry = draft.models[index];
                const id = String(entry?.id ?? "").trim();
                if (id.length === 0) return `第 ${index + 1} 个模型的 ID 不能为空`;
                if (seen.has(id)) return `模型 ID "${id}" 重复`;
                seen.add(id);
                const ctxLen = Number(entry.contextWindow);
                if (!Number.isSafeInteger(ctxLen) || ctxLen < 1) return `模型 "${id}" 的上下文窗口必须是正整数`;
                if (entry.maxTokens !== "" && entry.maxTokens !== undefined && entry.maxTokens !== null) {
                    const maxTok = Number(entry.maxTokens);
                    if (!Number.isSafeInteger(maxTok) || maxTok < 1) return `模型 "${id}" 的最大输出 token 数必须是正整数`;
                }
                if (entry.reasoningEnabled) {
                    if (!Array.isArray(entry.efforts) || entry.efforts.length === 0) {
                        return `模型 "${id}" 已启用推理等级，请至少添加一个档位`;
                    }
                    const effortIds = new Set();
                    for (const effort of entry.efforts) {
                        const eid = String(effort?.id ?? "").trim();
                        if (eid.length === 0) return `模型 "${id}" 存在空的推理档位参数值`;
                        if (effortIds.has(eid)) return `模型 "${id}" 的推理档位 "${eid}" 重复`;
                        effortIds.add(eid);
                    }
                }
            }
            return undefined;
        }

        function serializeModelDraft(draft) {
            return {
                provider: draft.provider,
                enabled: draft.enabled,
                displayName: draft.displayName,
                baseURL: draft.baseURL,
                allowCustomBaseURL: draft.allowCustomBaseURL,
                protocol: draft.protocol,
                replayReasoning: draft.replayReasoning,
                assistantTextReplay: draft.assistantTextReplay,
                streamIdleTimeoutMs: Number(draft.streamIdleTimeoutMs),
                customized: draft.customized,
                ...(draft.customized ? {
                    models: draft.models.map((entry) => {
                        const efforts = entry.efforts.map((effort) => ({
                            id: String(effort.id).trim(),
                            name: String(effort.name || effort.id).trim()
                        }));
                        const defaultEffort = efforts.some((item) => item.id === entry.defaultEffort)
                            ? entry.defaultEffort
                            : efforts[0]?.id;
                        return {
                            id: String(entry.id).trim(),
                            name: String(entry.name || entry.id).trim(),
                            contextWindow: Number(entry.contextWindow),
                            ...(entry.maxTokens !== "" && entry.maxTokens !== undefined && entry.maxTokens !== null
                                ? { maxTokens: Number(entry.maxTokens) }
                                : {}),
                            inputModalities: entry.image ? ["text", "image"] : ["text"],
                            reasoning: {
                                enabled: entry.reasoningEnabled === true,
                                efforts,
                                ...(defaultEffort !== undefined ? { defaultEffort } : {})
                            }
                        };
                    })
                } : {})
            };
        }

        const modelSettingsCss = `
.dsh-dsm-settings { display:flex; flex-direction:column; gap:12px; max-width:760px; color:var(--dsw-alias-label-primary); }
.dsh-dsm-settingsHead { display:flex; flex-direction:column; gap:4px; }
.dsh-dsm-settingsHead h2,.dsh-dsm-settingsHead p { margin:0; }
.dsh-dsm-settingsHead h2 { font-size:18px; line-height:26px; font-weight:600; }
.dsh-dsm-tabs { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px; padding:3px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-sunken,rgba(255,255,255,0.03)); }
.dsh-dsm-tab { min-width:0; padding:6px 12px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:13px; line-height:18px; font-weight:500; cursor:pointer; transition:background .15s ease,color .15s ease; }
.dsh-dsm-tab:hover { color:var(--dsw-alias-label-primary); }
.dsh-dsm-tab[aria-selected=true] { background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-border-l2,rgba(255,255,255,0.14))); color:var(--dsw-alias-label-primary); }
.dsh-dsm-models { display:flex; flex-direction:column; gap:10px; max-width:760px; color:var(--dsw-alias-label-primary); }
.dsh-dsm-modelsHead { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.dsh-dsm-models h2,.dsh-dsm-models h3,.dsh-dsm-models p { margin:0; }
.dsh-dsm-models h2 { font-size:16px; line-height:24px; font-weight:500; }
.dsh-dsm-models h3 { font-size:14px; line-height:20px; font-weight:500; }
.dsh-dsm-routeCard { border:1px solid var(--dsw-alias-border-l2); border-radius:10px; background:var(--dsw-alias-bg-layer-1,transparent); overflow:hidden; }
.dsh-dsm-routeHeader { display:flex; align-items:center; gap:8px; min-height:42px; padding:8px 12px; }
.dsh-dsm-routeTitle { font-size:13px; font-weight:600; color:var(--dsw-alias-label-primary); }
.dsh-dsm-routeTag { padding:1px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:4px; color:var(--dsw-alias-label-tertiary); font-size:11px; line-height:16px; }
.dsh-dsm-routeSpacer { flex:1; }
.dsh-dsm-routeId { color:var(--dsw-alias-label-caption); font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; }
.dsh-dsm-routeBody { display:flex; flex-direction:column; gap:12px; padding:12px; border-top:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-sunken,transparent); }
.dsh-dsm-fieldGroup { display:flex; flex-direction:column; gap:5px; }
.dsh-dsm-fieldLabel { font-size:12px; font-weight:500; color:var(--dsw-alias-label-secondary); }
.dsh-dsm-grid2 { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
.dsh-dsm-collapseToggle { display:inline-flex; align-items:center; gap:6px; padding:0; border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; font-weight:500; cursor:pointer; text-align:left; }
.dsh-dsm-customPanel { display:flex; flex-direction:column; gap:10px; padding-left:10px; border-left:2px solid var(--dsw-alias-border-l2); }
.dsh-dsm-catalogHead { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
.dsh-dsm-catalogActions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.dsh-dsm-linkButton { padding:0; border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; cursor:pointer; }
.dsh-dsm-linkButton:hover:not(:disabled) { color:var(--dsw-alias-label-primary); text-decoration:underline; }
.dsh-dsm-linkButton:disabled { opacity:.5; cursor:default; }
.dsh-dsm-modelList { display:flex; flex-direction:column; gap:8px; }
.dsh-dsm-modelCard { display:flex; flex-direction:column; gap:10px; padding:10px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-layer-1,transparent); }
.dsh-dsm-modelTop { display:flex; align-items:center; gap:7px; }
.dsh-dsm-iconBtn { flex:none; width:26px; height:26px; padding:0; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:13px; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; }
.dsh-dsm-iconBtn:hover { background:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); }
.dsh-dsm-checkRow { display:flex; align-items:center; gap:14px; flex-wrap:wrap; font-size:12px; color:var(--dsw-alias-label-primary); }
.dsh-dsm-checkItem { display:inline-flex; align-items:center; gap:5px; cursor:pointer; user-select:none; }
.dsh-dsm-switchRow { display:flex; align-items:center; justify-content:space-between; gap:10px; }
.dsh-dsm-switch { position:relative; flex:none; width:34px; height:18px; padding:0; border:0; border-radius:999px; background:var(--dsw-alias-border-l2); cursor:pointer; transition:background .15s ease; }
.dsh-dsm-switch[aria-checked=true] { background:var(--dsw-alias-state-business-primary,#2fa24c); }
.dsh-dsm-switchThumb { position:absolute; top:2px; left:2px; width:14px; height:14px; border-radius:50%; background:#fff; transition:transform .15s ease; }
.dsh-dsm-switch[aria-checked=true] .dsh-dsm-switchThumb { transform:translateX(16px); }
.dsh-dsm-effortHead { display:grid; grid-template-columns:1fr 1fr auto auto; gap:8px; color:var(--dsw-alias-label-caption); font-size:11px; }
.dsh-dsm-effortRow { display:grid; grid-template-columns:1fr 1fr auto auto; gap:8px; align-items:center; }
.dsh-dsm-footerRow { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding-top:4px; }
.dsh-dsm-footerBtns { display:flex; align-items:center; gap:8px; margin-left:auto; }
.dsh-dsm-modalOverlay { position:fixed; inset:0; z-index:9999; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,0.58); backdrop-filter:blur(2px); }
.dsh-dsm-modal { box-sizing:border-box; width:min(440px,calc(100vw - 32px)); max-height:min(560px,calc(100vh - 48px)); display:flex; flex-direction:column; gap:12px; padding:18px; border:1px solid var(--dsw-alias-border-l2); border-radius:12px; background:var(--dsw-alias-bg-layer-1,#18191d); color:var(--dsw-alias-label-primary); box-shadow:0 18px 48px rgba(0,0,0,0.45); }
.dsh-dsm-modalHead { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.dsh-dsm-modalHead h3 { margin:0; font-size:16px; line-height:22px; font-weight:600; }
.dsh-dsm-modalSearchRow { display:flex; align-items:center; gap:10px; }
.dsh-dsm-modalSearch { min-width:0; flex:1; }
.dsh-dsm-modalList { display:flex; flex-direction:column; gap:6px; min-height:120px; max-height:320px; overflow-y:auto; padding-right:4px; }
.dsh-dsm-modalOption { display:flex; align-items:center; gap:10px; padding:5px 4px; border-radius:6px; cursor:pointer; font-size:13px; line-height:18px; user-select:none; }
.dsh-dsm-modalOption:hover { background:var(--dsw-alias-bg-sunken,rgba(255,255,255,0.04)); }
.dsh-dsm-modalOption input { flex:none; width:15px; height:15px; margin:0; cursor:pointer; }
.dsh-dsm-modalModelId { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:13px; }
.dsh-dsm-modalFooter { display:flex; align-items:center; justify-content:flex-end; gap:8px; padding-top:4px; }
`;

        function PillSwitch({ checked, label, onChange }) {
            return react.createElement("button", {
                type: "button",
                role: "switch",
                className: "dsh-dsm-switch",
                "aria-checked": checked === true,
                "aria-label": label,
                onClick: () => onChange(!checked)
            }, react.createElement("span", { className: "dsh-dsm-switchThumb" }));
        }

        function SubscriptionModelSettings({ rpc, remote, getRemote, embedded = false }) {
            const [providers, setProviders] = react.useState([]);
            const [loading, setLoading] = react.useState(true);
            const [editingProvider, setEditingProvider] = react.useState(undefined);
            const [draft, setDraft] = react.useState(undefined);
            const [customOpen, setCustomOpen] = react.useState(false);
            const [expandedModels, setExpandedModels] = react.useState(() => new Set());
            const [busyAction, setBusyAction] = react.useState(undefined);
            const [error, setError] = react.useState(undefined);
            const [notice, setNotice] = react.useState(undefined);
            const [discoverModal, setDiscoverModal] = react.useState(undefined);
            const [discoverQuery, setDiscoverQuery] = react.useState("");
            const [discoverSelected, setDiscoverSelected] = react.useState(() => new Set());
            const dragModelIndex = react.useRef(undefined);
            const settingsMetaRef = react.useRef(undefined);
            const mountedRef = react.useRef(true);
            const loadGenRef = react.useRef(0);
            const previewGenRef = react.useRef(0);

            react.useEffect(() => {
                mountedRef.current = true;
                return () => {
                    mountedRef.current = false;
                    loadGenRef.current += 1;
                    previewGenRef.current += 1;
                };
            }, []);

            const resolveRemote = react.useCallback(
                () => (typeof getRemote === "function" ? getRemote() : remote),
                [getRemote, remote]
            );

            const loadProviders = react.useCallback(async () => {
                const currentGen = ++loadGenRef.current;
                setLoading(true);
                try {
                    const liveRemote = resolveRemote();
                    const statusPromise = rpc !== undefined && rpc !== null && typeof rpc.call === "function"
                        ? rpc.call(ACCOUNT_CHANNEL, "auth/status", {}).then(unwrapSubscriptionRpc)
                        : Promise.resolve({ vendors: {} });
                    const describePromise = typeof liveRemote?.settings?.describe === "function"
                        ? liveRemote.settings.describe().then((res) => unwrapRemoteResult(res, "读取 DSH 设置失败"))
                        : Promise.resolve(undefined);
                    const configurablePromise = typeof liveRemote?.llm?.listConfigurableProviders === "function"
                        ? liveRemote.llm.listConfigurableProviders().then((res) => unwrapRemoteResult(res, "读取提供方目录失败"))
                        : Promise.resolve(undefined);
                    const [statusRes, described, configurableProviders] = await Promise.all([
                        statusPromise,
                        describePromise,
                        configurablePromise
                    ]);
                    if (!mountedRef.current || currentGen !== loadGenRef.current) return undefined;
                    const namespaces = Array.isArray(described?.namespaces) ? described.namespaces : [];
                    const settingsView = namespaces.find((entry) => entry?.ns === SETTINGS_NS)
                        ?? namespaces.find((entry) => entry?.ns === `include:${SETTINGS_NS}`);
                    settingsMetaRef.current = settingsView === undefined
                        ? undefined
                        : {
                            ns: settingsView.ns,
                            revision: settingsView.revision,
                            writable: described?.writable !== false
                        };
                    const rows = projectNativeModelProviders({
                        configurableProviders,
                        settingsView,
                        authVendors: statusRes?.vendors
                    });
                    setProviders(rows);
                    if (typeof liveRemote?.settings?.describe !== "function") {
                        setError("DSH 原生设置服务（remote.settings）不可用");
                    } else {
                        setError(undefined);
                    }
                    return rows;
                } catch (cause) {
                    if (!mountedRef.current || currentGen !== loadGenRef.current) return undefined;
                    setError(cause?.message ?? "读取订阅模型配置失败");
                    return undefined;
                } finally {
                    if (mountedRef.current && currentGen === loadGenRef.current) setLoading(false);
                }
            }, [rpc, resolveRemote]);

            react.useEffect(() => {
                void loadProviders();
            }, [loadProviders]);

            react.useEffect(() => {
                if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
                const onReload = () => { void loadProviders(); };
                window.addEventListener(SUBSCRIPTION_AUTH_EVENT, onReload);
                window.addEventListener(SUBSCRIPTION_REMOTE_EVENT, onReload);
                return () => {
                    window.removeEventListener(SUBSCRIPTION_AUTH_EVENT, onReload);
                    window.removeEventListener(SUBSCRIPTION_REMOTE_EVENT, onReload);
                };
            }, [loadProviders]);

            react.useEffect(() => {
                if (discoverModal === undefined || typeof window === "undefined" || typeof window.addEventListener !== "function") {
                    return undefined;
                }
                const onKeyDown = (event) => {
                    if (event.key === "Escape") {
                        setDiscoverModal(undefined);
                    }
                };
                window.addEventListener("keydown", onKeyDown);
                return () => window.removeEventListener("keydown", onKeyDown);
            }, [discoverModal]);

            const verifiedProviders = react.useMemo(() => filterVerifiedModelProviders(providers), [providers]);

            react.useEffect(() => {
                if (editingProvider === undefined) return;
                if (!verifiedProviders.some((entry) => entry.provider === editingProvider)) {
                    setEditingProvider(undefined);
                    setDraft(undefined);
                    setDiscoverModal(undefined);
                }
            }, [editingProvider, verifiedProviders]);

            const openEditor = (providerEntry) => {
                if (editingProvider === providerEntry.provider) {
                    setEditingProvider(undefined);
                    setDraft(undefined);
                    setError(undefined);
                    setNotice(undefined);
                    return;
                }
                const nextDraft = modelDraftFromProvider(providerEntry);
                setEditingProvider(providerEntry.provider);
                setDraft(nextDraft);
                setCustomOpen(false);
                setExpandedModels(new Set(nextDraft.models.length > 0 ? [0] : []));
                setError(undefined);
                setNotice(undefined);
                const liveRemote = resolveRemote();
                if (!providerEntry.customized && typeof liveRemote?.llm?.discoverModels === "function") {
                    const targetProvider = providerEntry.provider;
                    const previewGen = ++previewGenRef.current;
                    void liveRemote.llm.discoverModels(SETTINGS_NS, { provider: targetProvider })
                        .then((res) => unwrapRemoteResult(res, "获取默认模型列表失败"))
                        .then((rawModels) => {
                            if (!mountedRef.current || previewGen !== previewGenRef.current) return;
                            const models = Array.isArray(rawModels)
                                ? rawModels.map((item) => enrichDiscoveredModel(targetProvider, item))
                                : [];
                            setDraft((prev) => {
                                if (prev === undefined || prev.provider !== targetProvider || prev.customized) return prev;
                                return { ...prev, models };
                            });
                            setExpandedModels((prev) => (prev.size === 0 && models.length > 0 ? new Set([0]) : prev));
                        })
                        .catch(() => { /* ignore optional default preview error */ });
                }
            };

            const closeEditor = () => {
                setEditingProvider(undefined);
                setDraft(undefined);
                setError(undefined);
            };

            const updateDraft = (patch) => {
                setDraft((prev) => (prev === undefined ? prev : { ...prev, ...patch }));
            };

            const updateModel = (index, updater) => {
                setDraft((prev) => {
                    if (prev === undefined) return prev;
                    const nextModels = prev.models.map((item, idx) => (idx === index ? updater(item) : item));
                    return { ...prev, customized: true, models: nextModels };
                });
            };

            const removeModel = (index) => {
                setDraft((prev) => {
                    if (prev === undefined) return prev;
                    const nextModels = prev.models.filter((_, idx) => idx !== index);
                    return { ...prev, customized: true, models: nextModels };
                });
                setExpandedModels((prev) => {
                    const next = new Set();
                    for (const value of prev) {
                        if (value < index) next.add(value);
                        else if (value > index) next.add(value - 1);
                    }
                    return next;
                });
            };

            const addModel = () => {
                const nextIndex = draft?.models?.length ?? 0;
                setDraft((prev) => (prev === undefined ? prev : {
                    ...prev,
                    customized: true,
                    models: [
                        ...prev.models,
                        {
                            id: "",
                            name: "",
                            contextWindow: 200_000,
                            maxTokens: "",
                            image: true,
                            reasoningEnabled: false,
                            efforts: [],
                            defaultEffort: ""
                        }
                    ]
                }));
                setExpandedModels((prev) => new Set([...prev, nextIndex]));
            };

            const toggleModelExpand = (index) => {
                setExpandedModels((prev) => {
                    const next = new Set(prev);
                    if (next.has(index)) next.delete(index);
                    else next.add(index);
                    return next;
                });
            };

            const handleDiscover = async (providerEntry) => {
                if (draft === undefined || busyAction !== undefined) return;
                const liveRemote = resolveRemote();
                if (typeof liveRemote?.llm?.discoverModels !== "function") {
                    setError("DSH 原生模型发现服务（remote.llm.discoverModels）不可用");
                    return;
                }
                setBusyAction("discover");
                setError(undefined);
                setNotice(undefined);
                try {
                    const request = {
                        provider: providerEntry.provider,
                        ...(typeof draft.baseURL === "string" && draft.baseURL.trim().length > 0
                            ? { baseURL: draft.baseURL.trim() }
                            : {})
                    };
                    const rawList = unwrapRemoteResult(
                        await liveRemote.llm.discoverModels(SETTINGS_NS, request),
                        "获取可用模型失败"
                    );
                    const list = Array.isArray(rawList) ? rawList : [];
                    const seenIds = new Set();
                    const discovered = [];
                    for (const item of list) {
                        const entry = enrichDiscoveredModel(providerEntry.provider, item);
                        const id = entry.id.trim();
                        if (!id || seenIds.has(id)) continue;
                        seenIds.add(id);
                        discovered.push({ ...entry, id });
                    }
                    if (discovered.length === 0) {
                        setNotice("上游未返回可用的模型列表");
                        return;
                    }
                    const existingIds = new Set(
                        draft.models.map((item) => String(item?.id ?? "").trim()).filter((id) => id.length > 0)
                    );
                    const initialSelected = new Set(
                        discovered.filter((item) => existingIds.has(item.id)).map((item) => item.id)
                    );
                    setDiscoverQuery("");
                    setDiscoverSelected(initialSelected);
                    setDiscoverModal({ provider: providerEntry.provider, models: discovered });
                } catch (cause) {
                    setError(cause?.message ?? "获取可用模型失败");
                } finally {
                    setBusyAction(undefined);
                }
            };

            const handleReset = async (providerEntry) => {
                if (busyAction !== undefined) return;
                const liveRemote = resolveRemote();
                const meta = settingsMetaRef.current;
                if (typeof liveRemote?.settings?.mutate !== "function" || meta === undefined) {
                    setError("DSH 原生设置服务（remote.settings.mutate）不可用");
                    return;
                }
                if (meta.writable === false) {
                    setError("当前配置为只读，无法重置");
                    return;
                }
                setBusyAction("reset");
                setError(undefined);
                setNotice(undefined);
                try {
                    unwrapRemoteResult(
                        await liveRemote.settings.mutate(
                            meta.ns,
                            [{ op: "unset", path: ["providers", providerEntry.sectionKey, "groups", providerEntry.groupKey, "models"] }],
                            meta.revision
                        ),
                        "恢复默认模型失败"
                    );
                    const updatedRows = await loadProviders();
                    const updated = updatedRows?.find((row) => row.provider === providerEntry.provider) ?? {
                        ...providerEntry,
                        customized: false,
                        models: []
                    };
                    let defaultModels = [];
                    if (typeof liveRemote?.llm?.discoverModels === "function") {
                        try {
                            const rawModels = unwrapRemoteResult(
                                await liveRemote.llm.discoverModels(SETTINGS_NS, { provider: providerEntry.provider }),
                                "获取默认模型列表失败"
                            );
                            if (Array.isArray(rawModels)) {
                                defaultModels = rawModels.map((item) => enrichDiscoveredModel(providerEntry.provider, item));
                            }
                        } catch {
                            defaultModels = [];
                        }
                    }
                    setDraft({ ...modelDraftFromProvider(updated), customized: false, models: defaultModels });
                    setNotice("已恢复默认模型目录");
                } catch (cause) {
                    setError(cause?.message ?? "恢复默认模型失败");
                } finally {
                    setBusyAction(undefined);
                }
            };

            const handleSave = async (providerEntry) => {
                if (draft === undefined || busyAction !== undefined) return;
                const validationError = validateModelDraft(draft, providerEntry);
                if (validationError !== undefined) {
                    setError(validationError);
                    return;
                }
                const liveRemote = resolveRemote();
                const meta = settingsMetaRef.current;
                if (typeof liveRemote?.settings?.mutate !== "function" || meta === undefined) {
                    setError("DSH 原生设置服务（remote.settings.mutate）不可用");
                    return;
                }
                if (meta.writable === false) {
                    setError("当前配置为只读，无法保存");
                    return;
                }
                setBusyAction("save");
                setError(undefined);
                setNotice(undefined);
                try {
                    const ops = buildSettingsMutateOps(draft, providerEntry);
                    unwrapRemoteResult(
                        await liveRemote.settings.mutate(meta.ns, ops, meta.revision),
                        "保存失败"
                    );
                    await loadProviders();
                    setNotice("模型与提供方设置已保存");
                    setEditingProvider(undefined);
                    setDraft(undefined);
                } catch (cause) {
                    setError(cause?.message ?? "保存失败");
                } finally {
                    setBusyAction(undefined);
                }
            };

            const renderModelCard = (model, index) => {
                const expanded = expandedModels.has(index);
                return react.createElement("div", {
                    key: `model:${index}`,
                    className: "dsh-dsm-modelCard",
                    onDragOver: (event) => event.preventDefault(),
                    onDrop: (event) => {
                        event.preventDefault();
                        const from = dragModelIndex.current;
                        dragModelIndex.current = undefined;
                        if (from === undefined || from === index) return;
                        setDraft((prev) => (prev === undefined ? prev : {
                            ...prev,
                            customized: true,
                            models: reorderList(prev.models, from, index)
                        }));
                    }
                },
                react.createElement("div", { className: "dsh-dsm-modelTop" },
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-vendorHandle",
                        title: "拖动排序",
                        "aria-label": `拖动 ${model.id || "模型"}`,
                        draggable: true,
                        onDragStart: (event) => {
                            dragModelIndex.current = index;
                            event.dataTransfer?.setData("text/plain", String(index));
                            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
                        },
                        onDragEnd: () => { dragModelIndex.current = undefined; }
                    }, "≡"),
                    react.createElement("input", {
                        className: "dsh-dsm-authInput",
                        value: model.id,
                        placeholder: "模型 ID（如 mistral-large-4）",
                        "aria-label": "模型 ID",
                        onChange: (event) => {
                            const val = event.currentTarget.value;
                            updateModel(index, (cur) => ({ ...cur, id: val }));
                        }
                    }),
                    react.createElement("input", {
                        className: "dsh-dsm-authInput",
                        value: model.name,
                        placeholder: "显示名称",
                        "aria-label": "模型显示名称",
                        onChange: (event) => {
                            const val = event.currentTarget.value;
                            updateModel(index, (cur) => ({ ...cur, name: val }));
                        }
                    }),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-iconBtn",
                        "aria-label": expanded ? "收起模型详情" : "展开模型详情",
                        onClick: () => toggleModelExpand(index)
                    }, expanded ? "∧" : "∨"),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-iconBtn",
                        "aria-label": "删除模型",
                        onClick: () => removeModel(index)
                    }, "🗑")),
                expanded ? react.createElement(react.Fragment, null,
                    react.createElement("div", { className: "dsh-dsm-grid2" },
                        react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                            react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "上下文窗口"),
                            react.createElement("input", {
                                className: "dsh-dsm-authInput",
                                type: "number",
                                min: 1,
                                step: 1,
                                value: model.contextWindow,
                                onChange: (event) => {
                                    const val = event.currentTarget.value;
                                    updateModel(index, (cur) => ({ ...cur, contextWindow: val === "" ? "" : Number(val) }));
                                }
                            })),
                        react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                            react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "最大输出 token 数"),
                            react.createElement("input", {
                                className: "dsh-dsm-authInput",
                                type: "number",
                                min: 1,
                                step: 1,
                                placeholder: "默认",
                                value: model.maxTokens,
                                onChange: (event) => {
                                    const val = event.currentTarget.value;
                                    updateModel(index, (cur) => ({ ...cur, maxTokens: val === "" ? "" : Number(val) }));
                                }
                            }))),
                    react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                        react.createElement("span", { className: "dsh-dsm-fieldLabel" }, "输入类型"),
                        react.createElement("div", { className: "dsh-dsm-checkRow" },
                            react.createElement("label", { className: "dsh-dsm-checkItem" },
                                react.createElement("input", { type: "checkbox", checked: true, readOnly: true, disabled: true }),
                                react.createElement("span", null, "文本")),
                            react.createElement("label", { className: "dsh-dsm-checkItem" },
                                react.createElement("input", {
                                    type: "checkbox",
                                    checked: model.image === true,
                                    onChange: (event) => {
                                        const checked = event.currentTarget.checked;
                                        updateModel(index, (cur) => ({ ...cur, image: checked }));
                                    }
                                }),
                                react.createElement("span", null, "图片")))),
                    react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                        react.createElement("div", { className: "dsh-dsm-switchRow" },
                            react.createElement("span", { className: "dsh-dsm-fieldLabel" }, "推理等级"),
                            react.createElement(PillSwitch, {
                                checked: model.reasoningEnabled === true,
                                label: `${model.id || "模型"} 推理等级`,
                                onChange: (nextVal) => updateModel(index, (cur) => ({
                                    ...cur,
                                    reasoningEnabled: nextVal,
                                    efforts: nextVal && cur.efforts.length === 0
                                        ? [{ id: "low", name: "low" }, { id: "high", name: "high" }]
                                        : cur.efforts,
                                    defaultEffort: cur.defaultEffort || "high"
                                }))
                            })),
                        model.reasoningEnabled ? react.createElement(react.Fragment, null,
                            react.createElement("div", { className: "dsh-dsm-effortHead" },
                                react.createElement("span", null, "档位"),
                                react.createElement("span", null, "API 参数值"),
                                react.createElement("span", null, "默认"),
                                react.createElement("span", null)),
                            model.efforts.map((effort, eIdx) => react.createElement("div", {
                                key: `effort:${eIdx}`,
                                className: "dsh-dsm-effortRow"
                            },
                            react.createElement("select", {
                                className: "dsh-dsm-authInput",
                                value: EFFORT_PRESETS.includes(effort.name) ? effort.name : "__custom__",
                                onChange: (event) => {
                                    const chosen = event.currentTarget.value;
                                    if (chosen === "__custom__") return;
                                    updateModel(index, (cur) => ({
                                        ...cur,
                                        efforts: cur.efforts.map((row, idx) => (idx === eIdx
                                            ? { id: row.id === row.name || row.id === "" ? chosen : row.id, name: chosen }
                                            : row))
                                    }));
                                }
                            },
                            EFFORT_PRESETS.map((preset) => react.createElement("option", { key: preset, value: preset }, preset)),
                            !EFFORT_PRESETS.includes(effort.name)
                                ? react.createElement("option", { value: "__custom__" }, effort.name || "custom")
                                : null),
                            react.createElement("input", {
                                className: "dsh-dsm-authInput",
                                value: effort.id,
                                placeholder: "如 high / max",
                                onChange: (event) => {
                                    const val = event.currentTarget.value;
                                    updateModel(index, (cur) => ({
                                        ...cur,
                                        efforts: cur.efforts.map((row, idx) => (idx === eIdx ? { ...row, id: val } : row)),
                                        defaultEffort: cur.defaultEffort === effort.id ? val : cur.defaultEffort
                                    }));
                                }
                            }),
                            react.createElement("input", {
                                type: "radio",
                                name: `dsh-dsm-default-effort-${index}`,
                                checked: (model.defaultEffort || model.efforts[0]?.id) === effort.id,
                                "aria-label": `默认档位 ${effort.id}`,
                                onChange: () => updateModel(index, (cur) => ({ ...cur, defaultEffort: effort.id }))
                            }),
                            react.createElement("button", {
                                type: "button",
                                className: "dsh-dsm-iconBtn",
                                "aria-label": "删除档位",
                                onClick: () => updateModel(index, (cur) => {
                                    const nextEfforts = cur.efforts.filter((_, idx) => idx !== eIdx);
                                    return {
                                        ...cur,
                                        efforts: nextEfforts,
                                        defaultEffort: nextEfforts.some((item) => item.id === cur.defaultEffort)
                                            ? cur.defaultEffort
                                            : (nextEfforts[0]?.id ?? "")
                                    };
                                })
                            }, "🗑"))),
                            react.createElement("div", null,
                                react.createElement("button", {
                                    type: "button",
                                    className: "dsh-dsm-authButton",
                                    onClick: () => updateModel(index, (cur) => ({
                                        ...cur,
                                        efforts: [...cur.efforts, { id: "medium", name: "medium" }]
                                    }))
                                }, "+ 添加档位"))) : null)) : null);
            };

            const renderProviderBody = (providerEntry) => {
                if (draft === undefined || draft.provider !== providerEntry.provider) return null;
                return react.createElement("div", { className: "dsh-dsm-routeBody" },
                    !providerEntry.configured ? react.createElement("p", { className: "dsh-dsm-authHint" },
                        `当前尚未配置「${providerEntry.vendorName}」凭据；编辑的模型目录会预先保存，切换到“厂商管理”完成登录后即可激活对话。`) : null,
                    react.createElement("div", { className: "dsh-dsm-switchRow" },
                        react.createElement("span", { className: "dsh-dsm-fieldLabel" }, "启用此提供方路由"),
                        react.createElement(PillSwitch, {
                            checked: draft.enabled,
                            label: `启用 ${providerEntry.displayName}`,
                            onChange: (nextVal) => updateDraft({ enabled: nextVal })
                        })),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-collapseToggle",
                        "aria-expanded": customOpen,
                        onClick: () => setCustomOpen((open) => !open)
                    }, `${customOpen ? "∨" : ">"} 自定义设置`),
                    customOpen ? react.createElement("div", { className: "dsh-dsm-customPanel" },
                        react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                            react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "显示名称"),
                            react.createElement("input", {
                                className: "dsh-dsm-authInput",
                                value: draft.displayName,
                                placeholder: providerEntry.defaultDisplayName,
                                onChange: (event) => updateDraft({ displayName: event.currentTarget.value })
                            })),
                        react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                            react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "API 地址"),
                            react.createElement("input", {
                                className: "dsh-dsm-authInput",
                                value: draft.baseURL,
                                placeholder: providerEntry.defaultBaseURL,
                                onChange: (event) => updateDraft({ baseURL: event.currentTarget.value })
                            }),
                            react.createElement("label", { className: "dsh-dsm-checkItem" },
                                react.createElement("input", {
                                    type: "checkbox",
                                    checked: draft.allowCustomBaseURL === true,
                                    onChange: (event) => updateDraft({ allowCustomBaseURL: event.currentTarget.checked })
                                }),
                                react.createElement("span", { className: "dsh-dsm-authHint" },
                                    `允许非官方域名（默认 ${providerEntry.origin}）`))),
                        react.createElement("div", { className: "dsh-dsm-grid2" },
                            react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                                react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "API 协议"),
                                react.createElement("select", {
                                    className: "dsh-dsm-authInput",
                                    value: draft.protocol,
                                    onChange: (event) => updateDraft({ protocol: event.currentTarget.value })
                                }, providerEntry.supportedProtocols.map((proto) => react.createElement("option", {
                                    key: proto,
                                    value: proto
                                }, PROTOCOL_LABELS[proto] ?? proto)))),
                            react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                                react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "流空闲超时 (ms)"),
                                react.createElement("input", {
                                    className: "dsh-dsm-authInput",
                                    type: "number",
                                    min: 1000,
                                    step: 1000,
                                    value: draft.streamIdleTimeoutMs,
                                    onChange: (event) => updateDraft({ streamIdleTimeoutMs: event.currentTarget.value })
                                }))),
                        draft.protocol === "chat-completions" ? react.createElement("div", { className: "dsh-dsm-grid2" },
                            react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                                react.createElement("span", { className: "dsh-dsm-fieldLabel" }, "回放推理过程"),
                                react.createElement(PillSwitch, {
                                    checked: draft.replayReasoning === true,
                                    label: "回放推理过程",
                                    onChange: (val) => updateDraft({ replayReasoning: val })
                                })),
                            react.createElement("div", { className: "dsh-dsm-fieldGroup" },
                                react.createElement("label", { className: "dsh-dsm-fieldLabel" }, "助手历史文本策略"),
                                react.createElement("select", {
                                    className: "dsh-dsm-authInput",
                                    value: draft.assistantTextReplay,
                                    onChange: (event) => updateDraft({ assistantTextReplay: event.currentTarget.value })
                                }, Object.entries(REPLAY_POLICY_LABELS).map(([val, label]) =>
                                    react.createElement("option", { key: val, value: val }, label))))) : null) : null,
                    react.createElement("div", { className: "dsh-dsm-catalogHead" },
                        react.createElement("div", null,
                            react.createElement("div", { className: "dsh-dsm-fieldLabel" }, "模型目录"),
                            react.createElement("p", { className: "dsh-dsm-authHint" },
                                draft.customized ? "已自定义模型目录" : "使用默认模型目录")),
                        react.createElement("div", { className: "dsh-dsm-catalogActions" },
                            react.createElement("button", {
                                type: "button",
                                className: "dsh-dsm-linkButton",
                                disabled: busyAction !== undefined,
                                onClick: () => handleReset(providerEntry)
                            }, busyAction === "reset" ? "恢复中…" : "恢复默认模型"),
                            react.createElement("button", {
                                type: "button",
                                className: "dsh-dsm-linkButton",
                                disabled: busyAction !== undefined,
                                onClick: () => handleDiscover(providerEntry)
                            }, busyAction === "discover" ? "获取中…" : "获取可用模型"))),
                    react.createElement("div", { className: "dsh-dsm-modelList" },
                        draft.models.map((model, index) => renderModelCard(model, index))),
                    react.createElement("div", null,
                        react.createElement("button", {
                            type: "button",
                            className: "dsh-dsm-authButton",
                            onClick: addModel
                        }, "+ 添加模型")),
                    notice !== undefined ? react.createElement("p", { className: "dsh-dsm-authHint" }, notice) : null,
                    error !== undefined ? react.createElement("p", { className: "dsh-dsm-authError", role: "alert" }, error) : null,
                    react.createElement("div", { className: "dsh-dsm-footerRow" },
                        react.createElement("div", { className: "dsh-dsm-footerBtns" },
                            react.createElement("button", {
                                type: "button",
                                className: "dsh-dsm-authButton",
                                disabled: busyAction !== undefined,
                                onClick: closeEditor
                            }, "取消"),
                            react.createElement("button", {
                                type: "button",
                                className: "dsh-dsm-authButton",
                                "data-primary": "true",
                                disabled: busyAction !== undefined,
                                onClick: () => handleSave(providerEntry)
                            }, busyAction === "save" ? "保存中…" : "保存"))));
            };

            const renderDiscoverModal = () => {
                if (discoverModal === undefined) return null;
                const filtered = filterDiscoveredModels(discoverModal.models, discoverQuery);
                const allFilteredSelected = filtered.length > 0 && filtered.every((item) => discoverSelected.has(item.id));
                const toggleSelectAll = () => {
                    setDiscoverSelected((prev) => {
                        const next = new Set(prev);
                        if (allFilteredSelected) {
                            for (const item of filtered) next.delete(item.id);
                        } else {
                            for (const item of filtered) next.add(item.id);
                        }
                        return next;
                    });
                };
                const toggleModelCheck = (id) => {
                    setDiscoverSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                    });
                };
                const applyPickedModels = () => {
                    if (draft === undefined) return;
                    const nextModels = applySelectedDiscoveredModels(draft.models, discoverModal.models, discoverSelected);
                    setDraft((prev) => (prev === undefined ? prev : {
                        ...prev,
                        customized: true,
                        models: nextModels
                    }));
                    setDiscoverModal(undefined);
                    setDiscoverQuery("");
                    setNotice(`已更新模型列表（共 ${nextModels.length} 个模型），点击“保存”应用修改`);
                };
                const modalNode = react.createElement("div", {
                    className: "dsh-dsm-modalOverlay",
                    onClick: () => setDiscoverModal(undefined)
                },
                react.createElement("div", {
                    className: "dsh-dsm-modal",
                    role: "dialog",
                    "aria-modal": "true",
                    "aria-label": "选择模型",
                    onClick: (event) => event.stopPropagation()
                },
                react.createElement("div", { className: "dsh-dsm-modalHead" },
                    react.createElement("h3", null, "选择模型"),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-iconBtn",
                        "aria-label": "关闭",
                        onClick: () => setDiscoverModal(undefined)
                    }, "✕")),
                react.createElement("p", { className: "dsh-dsm-authHint" },
                    "以下是模型提供商的可用模型，勾选的模型即为模型列表。"),
                react.createElement("div", { className: "dsh-dsm-modalSearchRow" },
                    react.createElement("input", {
                        className: "dsh-dsm-authInput dsh-dsm-modalSearch",
                        value: discoverQuery,
                        placeholder: "搜索模型",
                        "aria-label": "搜索模型",
                        onChange: (event) => setDiscoverQuery(event.currentTarget.value)
                    }),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-linkButton",
                        disabled: filtered.length === 0,
                        onClick: toggleSelectAll
                    }, allFilteredSelected ? "取消全选" : "全选")),
                react.createElement("div", { className: "dsh-dsm-modalList" },
                    filtered.length === 0
                        ? react.createElement("div", { className: "dsh-dsm-authEmpty" }, "没有匹配的模型")
                        : filtered.map((model) => react.createElement("label", {
                            key: model.id,
                            className: "dsh-dsm-modalOption"
                        },
                        react.createElement("input", {
                            type: "checkbox",
                            checked: discoverSelected.has(model.id),
                            onChange: () => toggleModelCheck(model.id)
                        }),
                        react.createElement("span", {
                            className: "dsh-dsm-modalModelId",
                            title: model.name && model.name !== model.id ? model.name : undefined
                        }, model.id)))),
                react.createElement("div", { className: "dsh-dsm-modalFooter" },
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-authButton",
                        onClick: () => setDiscoverModal(undefined)
                    }, "取消"),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-authButton",
                        "data-primary": "true",
                        onClick: applyPickedModels
                    }, "更新列表"))));
                if (reactDom !== undefined && typeof reactDom.createPortal === "function"
                    && typeof document !== "undefined" && document.body !== null && document.body !== undefined) {
                    return reactDom.createPortal(modalNode, document.body);
                }
                return modalNode;
            };

            return react.createElement("section", { className: "dsh-dsm-models", "data-dsh-plugin": name },
                react.createElement("div", { className: "dsh-dsm-modelsHead" },
                    react.createElement(embedded ? "h3" : "h2", null, embedded ? "模型管理" : "订阅模型"),
                    react.createElement("button", {
                        type: "button",
                        className: "dsh-dsm-authButton",
                        disabled: loading,
                        onClick: () => void loadProviders()
                    }, loading ? "读取中…" : "刷新")),
                react.createElement("p", { className: "dsh-dsm-authHint" },
                    "仅显示当前已认证成功的直连订阅厂商（Claude / ChatGPT / Mistral Vibe / Protocom 等）；可编辑模型目录、上下文窗口、图片输入与推理档位，保存即时生效。"),
                editingProvider === undefined && error !== undefined
                    ? react.createElement("p", { className: "dsh-dsm-authError", role: "alert" }, error)
                    : null,
                verifiedProviders.length === 0 && !loading
                    ? react.createElement("div", { className: "dsh-dsm-authEmpty" },
                        "暂无已认证成功的直连订阅厂商。请先在“厂商管理”中完成认证（如 Claude、ChatGPT、Mistral、Protocom 等）。")
                    : verifiedProviders.map((entry) => {
                        const isOpen = editingProvider === entry.provider;
                        const active = entry.enabled !== false;
                        return react.createElement("div", { key: entry.provider, className: "dsh-dsm-routeCard" },
                            react.createElement("div", { className: "dsh-dsm-routeHeader" },
                                react.createElement("span", {
                                    className: "dsh-dsm-vendorDot",
                                    "data-state": active ? "connected" : "error",
                                    "aria-hidden": true
                                }),
                                react.createElement("span", { className: "dsh-dsm-routeTitle" }, entry.displayName),
                                react.createElement("span", { className: "dsh-dsm-routeId" }, entry.provider),
                                entry.customized
                                    ? react.createElement("span", { className: "dsh-dsm-routeTag" }, "自定义")
                                    : null,
                                react.createElement("span", { className: "dsh-dsm-routeSpacer" }),
                                react.createElement("button", {
                                    type: "button",
                                    className: "dsh-dsm-authButton",
                                    "data-active": isOpen,
                                    onClick: () => openEditor(entry)
                                }, isOpen ? "收起" : "编辑")),
                            isOpen ? renderProviderBody(entry) : null);
                    }),
                renderDiscoverModal());
        }

        function SubscriptionSettings({ rpc, remote, getRemote }) {
            const [activeTab, setActiveTab] = react.useState("vendors");
            return react.createElement("section", { className: "dsh-dsm-settings", "data-dsh-plugin": name },
                react.createElement("div", { className: "dsh-dsm-settingsHead" },
                    react.createElement("h2", null, "订阅管理"),
                    react.createElement("p", { className: "dsh-dsm-authHint" },
                        "管理订阅厂商认证，以及已认证直连订阅厂商的模型目录。")),
                react.createElement("div", { className: "dsh-dsm-tabs", role: "tablist", "aria-label": "订阅管理视图" },
                    react.createElement("button", {
                        type: "button",
                        role: "tab",
                        className: "dsh-dsm-tab",
                        "aria-selected": activeTab === "vendors",
                        onClick: () => setActiveTab("vendors")
                    }, "厂商管理"),
                    react.createElement("button", {
                        type: "button",
                        role: "tab",
                        className: "dsh-dsm-tab",
                        "aria-selected": activeTab === "models",
                        onClick: () => setActiveTab("models")
                    }, "模型管理")),
                activeTab === "vendors"
                    ? react.createElement(SubscriptionAuthSettings, { rpc, embedded: true })
                    : react.createElement(SubscriptionModelSettings, { rpc, remote, getRemote, embedded: true }));
        }
