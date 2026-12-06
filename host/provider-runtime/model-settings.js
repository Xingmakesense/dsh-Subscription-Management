/**
 * Native-parity provider & model settings service exposed over Host RPC.
 *
 * Reads live configuration via `state.rawSection()`, discovers upstream models
 * using the registered provider discovery hooks, validates user edits, and
 * persists changes atomically through `ctx.get("settings").mutate(...)`.
 */
import { subscriptionVendor } from "../subscriptions/catalog.js";
import {
    DEFAULT_CUSTOM_CONTEXT_WINDOW,
    normalizeCustomModels,
    supportedProtocolsFor
} from "./custom-models.js";
import {
    groupCatalog,
    matchRegistry,
    resolveAdapterOptions,
    resolveBaseURL,
    stripVariantId
} from "./protocom-api.js";

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const VALID_REPLAY_MODES = new Set(["keep", "drop", "user"]);

function toEditableReasoning(reasoning) {
    if (reasoning === undefined || reasoning === false) {
        return { enabled: false, efforts: [] };
    }
    const efforts = Array.isArray(reasoning.efforts)
        ? reasoning.efforts.map((effort) => (typeof effort === "string"
            ? { id: effort, name: effort }
            : { id: String(effort.id), name: String(effort.name ?? effort.id) }))
        : [];
    const defaultEffort = typeof reasoning.defaultEffort === "string"
        ? reasoning.defaultEffort
        : efforts[0]?.id;
    return {
        enabled: efforts.length > 0,
        efforts,
        ...(defaultEffort !== undefined ? { defaultEffort } : {})
    };
}

function defaultModelsFor(state, groupKey) {
    const family = state.family;
    let resolved;
    try {
        resolved = state.options();
    } catch {
        resolved = resolveAdapterOptions({}, family);
    }
    const catalog = groupCatalog(groupKey, undefined, {
        hidden: resolved.hiddenModels,
        recommended: resolved.recommendedModels,
        vision: resolved.visionModels,
        family
    });
    return catalog.map((row) => ({
        id: row.upstreamId,
        name: row.displayName || row.upstreamId,
        contextWindow: Number.isSafeInteger(row.contextWindow) && row.contextWindow > 0
            ? row.contextWindow
            : DEFAULT_CUSTOM_CONTEXT_WINDOW,
        inputModalities: row.vision === false ? ["text"] : ["text", "image"],
        reasoning: toEditableReasoning(row.reasoning)
    }));
}

function normalizeBaseURLInput(raw) {
    if (typeof raw !== "string" || raw.trim().length === 0) {
        throw new Error("API 地址不能为空");
    }
    const trimmed = raw.trim().replace(/\/+$/u, "").replace(/\/v1$/u, "");
    return resolveBaseURL(trimmed);
}

function validateAndNormalizeModels(rawModels) {
    if (!Array.isArray(rawModels)) {
        throw new Error("模型目录必须是数组");
    }
    const seen = new Set();
    const normalized = [];
    for (let index = 0; index < rawModels.length; index += 1) {
        const item = rawModels[index];
        if (item === null || typeof item !== "object" || Array.isArray(item)) {
            throw new Error(`第 ${index + 1} 个模型配置格式无效`);
        }
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (id.length === 0) {
            throw new Error(`第 ${index + 1} 个模型的 ID 不能为空`);
        }
        if (seen.has(id)) {
            throw new Error(`模型 ID "${id}" 重复`);
        }
        seen.add(id);

        const name = typeof item.name === "string" && item.name.trim().length > 0
            ? item.name.trim()
            : id;
        const contextWindow = Number(item.contextWindow);
        if (!Number.isSafeInteger(contextWindow) || contextWindow < 1) {
            throw new Error(`模型 "${id}" 的上下文窗口必须是正整数`);
        }

        let maxTokens;
        if (item.maxTokens !== undefined && item.maxTokens !== null && item.maxTokens !== "") {
            const parsedMax = Number(item.maxTokens);
            if (!Number.isSafeInteger(parsedMax) || parsedMax < 1) {
                throw new Error(`模型 "${id}" 的最大输出 token 数必须是正整数`);
            }
            maxTokens = parsedMax;
        }

        const hasImage = Array.isArray(item.inputModalities) && item.inputModalities.includes("image");
        const inputModalities = hasImage ? ["text", "image"] : ["text"];

        let reasoning;
        if (item.reasoning !== undefined && item.reasoning !== null) {
            if (typeof item.reasoning !== "object" || Array.isArray(item.reasoning)) {
                throw new Error(`模型 "${id}" 的推理配置格式无效`);
            }
            const enabled = item.reasoning.enabled === true;
            const effortSeen = new Set();
            const efforts = [];
            if (Array.isArray(item.reasoning.efforts)) {
                for (const rawEffort of item.reasoning.efforts) {
                    if (rawEffort === null || typeof rawEffort !== "object" || Array.isArray(rawEffort)) continue;
                    const eid = typeof rawEffort.id === "string" ? rawEffort.id.trim() : "";
                    if (eid.length === 0) {
                        throw new Error(`模型 "${id}" 存在空的推理档位参数值`);
                    }
                    if (effortSeen.has(eid)) {
                        throw new Error(`模型 "${id}" 的推理档位 "${eid}" 重复`);
                    }
                    effortSeen.add(eid);
                    const ename = typeof rawEffort.name === "string" && rawEffort.name.trim().length > 0
                        ? rawEffort.name.trim()
                        : eid;
                    efforts.push({ id: eid, name: ename });
                }
            }
            if (enabled && efforts.length === 0) {
                throw new Error(`模型 "${id}" 已启用推理等级，但未配置任何档位`);
            }
            const rawDefault = typeof item.reasoning.defaultEffort === "string"
                ? item.reasoning.defaultEffort.trim()
                : "";
            const defaultEffort = efforts.some((entry) => entry.id === rawDefault)
                ? rawDefault
                : efforts[0]?.id;
            reasoning = {
                enabled,
                efforts,
                ...(defaultEffort !== undefined ? { defaultEffort } : {})
            };
        }

        normalized.push({
            id,
            name,
            contextWindow,
            ...(maxTokens !== undefined ? { maxTokens } : {}),
            inputModalities,
            ...(reasoning !== undefined ? { reasoning } : {})
        });
    }
    return normalized;
}

export function createModelSettingsService({
    ctx,
    states,
    secrets,
    discoverForState,
    sync,
    invalidateModels,
    refreshDirectory,
    settingsNs
}) {
    const findTarget = (provider) => {
        if (typeof provider !== "string" || provider.length === 0) {
            throw new Error("缺少提供方 ID");
        }
        for (const state of states.values()) {
            const groupKey = state.family.groupOf(provider);
            if (groupKey !== undefined) return { state, groupKey };
        }
        throw new Error(`未知的提供方路由：${provider}`);
    };

    const projectEntry = (state, groupKey) => {
        const family = state.family;
        const section = state.rawSection() ?? {};
        const rawGroup = section.groups?.[groupKey] ?? {};
        const defaults = family.defaults?.[groupKey] ?? {};
        const vendor = subscriptionVendor(state.vendorId);
        const configured = secrets.get(family.ns)?.has(groupKey) === true;
        const defaultDisplayName = defaults.displayName ?? groupKey;
        const displayName = typeof rawGroup.displayName === "string" && rawGroup.displayName.trim().length > 0
            ? rawGroup.displayName.trim()
            : defaultDisplayName;
        const supportedProtocols = [...supportedProtocolsFor(family)];
        const fallbackProtocol = supportedProtocols.includes(defaults.protocol)
            ? defaults.protocol
            : supportedProtocols[0];
        const protocol = typeof rawGroup.protocol === "string" && supportedProtocols.includes(rawGroup.protocol)
            ? rawGroup.protocol
            : fallbackProtocol;
        const customized = Array.isArray(rawGroup.models);
        const models = customized
            ? (normalizeCustomModels(rawGroup.models) ?? [])
            : defaultModelsFor(state, groupKey);
        const streamIdleTimeoutMs = Number.isFinite(Number(section.streamIdleTimeoutMs)) && Number(section.streamIdleTimeoutMs) > 0
            ? Number(section.streamIdleTimeoutMs)
            : 300_000;

        return {
            provider: family.providerOf(groupKey),
            familyNs: family.ns,
            sectionKey: family.sectionKey,
            groupKey,
            vendorId: state.vendorId,
            vendorName: vendor?.name ?? family.label,
            configured,
            enabled: rawGroup.enabled !== false,
            displayName,
            defaultDisplayName,
            baseURL: typeof section.baseURL === "string" && section.baseURL.length > 0 ? section.baseURL : family.baseURL,
            defaultBaseURL: family.baseURL,
            origin: family.origin,
            allowCustomBaseURL: section.allowCustomBaseURL === true,
            protocol,
            supportedProtocols,
            replayReasoning: rawGroup.replayReasoning === true,
            assistantTextReplay: VALID_REPLAY_MODES.has(rawGroup.assistantTextReplay) ? rawGroup.assistantTextReplay : "keep",
            streamIdleTimeoutMs,
            ...(family.ns === "mistral-subscription" ? {
                mistral: {
                    injectCallSource: section.injectCallSource !== false,
                    onUnknownEntitlement: section.onUnknownEntitlement === "inject" ? "inject" : "passthrough"
                }
            } : {}),
            customized,
            models
        };
    };

    const listModelSettings = () => {
        const entries = [];
        for (const state of states.values()) {
            for (const groupKey of state.family.keys) {
                entries.push(projectEntry(state, groupKey));
            }
        }
        return entries;
    };

    const discoverProviderModels = async (input) => {
        const { state } = findTarget(input?.provider);
        const request = {
            provider: input.provider,
            ...(typeof input?.baseURL === "string" && input.baseURL.trim().length > 0
                ? { baseURL: input.baseURL.trim() }
                : {})
        };
        const discovered = await discoverForState(state, request, undefined);
        const family = state.family;
        const groupKey = family.groupOf(input.provider);
        const groupReasoning = family.defaults?.[groupKey]?.reasoning;
        const seen = new Set();
        const models = [];
        for (const item of discovered) {
            const upstreamId = stripVariantId(item.id);
            if (!upstreamId || seen.has(upstreamId)) continue;
            seen.add(upstreamId);
            const entry = matchRegistry(upstreamId, family.registry);
            const contextWindow = Number.isSafeInteger(item.contextWindow) && item.contextWindow > 0
                ? item.contextWindow
                : (entry?.contextWindow ?? DEFAULT_CUSTOM_CONTEXT_WINDOW);
            const hasImage = Array.isArray(item.inputModalities)
                ? item.inputModalities.includes("image")
                : entry?.vision !== false;
            const reasoning = toEditableReasoning(entry?.reasoning ?? groupReasoning);
            models.push({
                id: upstreamId,
                name: (typeof item.name === "string" && item.name.trim().length > 0 ? item.name.trim() : undefined)
                    ?? entry?.displayName
                    ?? upstreamId,
                contextWindow,
                ...(Number.isSafeInteger(item.maxTokens) && item.maxTokens > 0 ? { maxTokens: item.maxTokens } : {}),
                inputModalities: hasImage ? ["text", "image"] : ["text"],
                reasoning
            });
        }
        return {
            provider: input.provider,
            models
        };
    };

    const saveModelSettings = async (input) => {
        const { state, groupKey } = findTarget(input?.provider);
        const settings = ctx.get("settings");
        if (settings === undefined || typeof settings.mutate !== "function") {
            throw new Error("DSH 设置服务不可用，无法写入配置");
        }
        const family = state.family;
        const sectionKey = family.sectionKey;
        const defaults = family.defaults?.[groupKey] ?? {};
        const defaultDisplayName = defaults.displayName ?? groupKey;
        const allowCustomBaseURL = input.allowCustomBaseURL === true;
        const baseURL = input.baseURL === undefined
            ? family.baseURL
            : normalizeBaseURLInput(input.baseURL);

        if (!allowCustomBaseURL && new URL(baseURL).origin !== family.origin) {
            throw new Error(`API 地址不属于官方域名 (${family.origin})，请勾选“允许非官方域名”后保存`);
        }

        const supported = supportedProtocolsFor(family);
        const protocol = input.protocol ?? defaults.protocol ?? supported[0];
        if (!supported.includes(protocol)) {
            throw new Error(`${family.label} 不支持协议 "${protocol}"`);
        }

        const ops = [
            { op: "set", path: ["providers", sectionKey, "baseURL"], value: baseURL },
            { op: "set", path: ["providers", sectionKey, "allowCustomBaseURL"], value: allowCustomBaseURL },
            { op: "set", path: ["providers", sectionKey, "groups", groupKey, "protocol"], value: protocol }
        ];

        if (input.enabled !== undefined) {
            ops.push({
                op: "set",
                path: ["providers", sectionKey, "groups", groupKey, "enabled"],
                value: Boolean(input.enabled)
            });
        }

        const rawDisplayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
        if (rawDisplayName.length === 0 || rawDisplayName === defaultDisplayName) {
            ops.push({ op: "unset", path: ["providers", sectionKey, "groups", groupKey, "displayName"] });
        } else {
            ops.push({
                op: "set",
                path: ["providers", sectionKey, "groups", groupKey, "displayName"],
                value: rawDisplayName
            });
        }

        if (input.streamIdleTimeoutMs !== undefined) {
            const timeout = Number(input.streamIdleTimeoutMs);
            if (!Number.isFinite(timeout) || timeout <= 0 || timeout > MAX_TIMER_DELAY_MS) {
                throw new Error("流空闲超时必须是正整数毫秒值");
            }
            ops.push({ op: "set", path: ["providers", sectionKey, "streamIdleTimeoutMs"], value: Math.round(timeout) });
        }

        if (input.replayReasoning !== undefined) {
            ops.push({
                op: "set",
                path: ["providers", sectionKey, "groups", groupKey, "replayReasoning"],
                value: Boolean(input.replayReasoning)
            });
        }

        if (input.assistantTextReplay !== undefined) {
            if (!VALID_REPLAY_MODES.has(input.assistantTextReplay)) {
                throw new Error(`无效的助手文本回放策略：${String(input.assistantTextReplay)}`);
            }
            ops.push({
                op: "set",
                path: ["providers", sectionKey, "groups", groupKey, "assistantTextReplay"],
                value: input.assistantTextReplay
            });
        }

        if (family.ns === "mistral-subscription" && input.mistral !== undefined && input.mistral !== null) {
            if (input.mistral.injectCallSource !== undefined) {
                ops.push({
                    op: "set",
                    path: ["providers", sectionKey, "injectCallSource"],
                    value: Boolean(input.mistral.injectCallSource)
                });
            }
            if (input.mistral.onUnknownEntitlement !== undefined) {
                const mode = input.mistral.onUnknownEntitlement;
                if (mode !== "passthrough" && mode !== "inject") {
                    throw new Error(`无效的探测失败策略：${String(mode)}`);
                }
                ops.push({
                    op: "set",
                    path: ["providers", sectionKey, "onUnknownEntitlement"],
                    value: mode
                });
            }
        }

        if (input.customized === false) {
            ops.push({ op: "unset", path: ["providers", sectionKey, "groups", groupKey, "models"] });
        } else if (input.models !== undefined) {
            const models = validateAndNormalizeModels(input.models);
            ops.push({
                op: "set",
                path: ["providers", sectionKey, "groups", groupKey, "models"],
                value: models
            });
        }

        await settings.mutate(settingsNs, ops);
        invalidateModels();
        await sync();
        refreshDirectory?.();
        return projectEntry(state, groupKey);
    };

    const resetModelSettings = async (input) => {
        const { state, groupKey } = findTarget(input?.provider);
        const settings = ctx.get("settings");
        if (settings === undefined || typeof settings.mutate !== "function") {
            throw new Error("DSH 设置服务不可用，无法重置配置");
        }
        await settings.mutate(settingsNs, [
            { op: "unset", path: ["providers", state.family.sectionKey, "groups", groupKey, "models"] }
        ]);
        invalidateModels();
        await sync();
        refreshDirectory?.();
        return projectEntry(state, groupKey);
    };

    return Object.freeze({
        listModelSettings,
        discoverProviderModels,
        saveModelSettings,
        resetModelSettings
    });
}
