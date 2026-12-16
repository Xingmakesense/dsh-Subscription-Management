/**
 * Custom per-group model catalog support and shared adapter base for all
 * plugin-mounted native providers.
 *
 * Keeps vendored `protocom-api.js` untouched while letting users add, reorder,
 * rename, or tune models (contextWindow, maxTokens, inputModalities, reasoning
 * efforts) directly from the plugin's "订阅模型" settings panel.
 */
import { LlmError, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import { ProtocomAdapter, stripVariantId } from "./protocom-api.js";

const FAMILY_PROTOCOLS = Object.freeze({
    "claude-subscription": Object.freeze(["messages"]),
    "codex-subscription": Object.freeze(["responses"]),
    "mistral-subscription": Object.freeze(["responses", "chat-completions"])
});

const DEFAULT_PROTOCOLS = Object.freeze(["chat-completions", "responses", "messages"]);

export const DEFAULT_CUSTOM_CONTEXT_WINDOW = 200_000;

export function supportedProtocolsFor(family) {
    return FAMILY_PROTOCOLS[family?.ns] ?? DEFAULT_PROTOCOLS;
}

export function hasImageBlock(messages) {
    return Array.isArray(messages) && messages.some((message) =>
        Array.isArray(message?.content) && message.content.some((block) => block?.type === "image"));
}

function normalizePositiveInt(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizeInputModalities(raw) {
    if (!Array.isArray(raw)) return ["text"];
    const hasImage = raw.includes("image");
    return hasImage ? ["text", "image"] : ["text"];
}

function normalizeReasoning(raw) {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const enabled = raw.enabled !== false;
    const seen = new Set();
    const efforts = [];
    if (Array.isArray(raw.efforts)) {
        for (const item of raw.efforts) {
            if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
            const id = typeof item.id === "string" ? item.id.trim() : "";
            if (id.length === 0 || seen.has(id)) continue;
            seen.add(id);
            const nameRaw = typeof item.name === "string" ? item.name.trim() : "";
            efforts.push({ id, name: nameRaw.length > 0 ? nameRaw : id });
        }
    }
    const defaultRaw = typeof raw.defaultEffort === "string" ? raw.defaultEffort.trim() : "";
    const defaultEffort = efforts.some((effort) => effort.id === defaultRaw)
        ? defaultRaw
        : efforts[0]?.id;
    return {
        enabled,
        efforts,
        ...(defaultEffort !== undefined ? { defaultEffort } : {})
    };
}

/** Normalize one custom model entry; returns `undefined` when missing an id. */
export function normalizeCustomModel(raw) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (id.length === 0) return undefined;
    const nameRaw = typeof raw.name === "string" ? raw.name.trim() : "";
    const contextWindow = normalizePositiveInt(raw.contextWindow) ?? DEFAULT_CUSTOM_CONTEXT_WINDOW;
    const maxTokens = normalizePositiveInt(raw.maxTokens);
    const inputModalities = normalizeInputModalities(raw.inputModalities);
    const reasoning = normalizeReasoning(raw.reasoning);
    return {
        id,
        name: nameRaw.length > 0 ? nameRaw : id,
        contextWindow,
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        inputModalities,
        ...(reasoning !== undefined ? { reasoning } : {})
    };
}

/** Normalize a custom model catalog array, deduplicating by model id in order. */
export function normalizeCustomModels(list) {
    if (!Array.isArray(list)) return undefined;
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const entry = normalizeCustomModel(item);
        if (entry === undefined || seen.has(entry.id)) continue;
        seen.add(entry.id);
        out.push(entry);
    }
    return out;
}

export function toResolvedReasoning(reasoning) {
    if (reasoning === undefined || reasoning.enabled === false) return undefined;
    if (!Array.isArray(reasoning.efforts) || reasoning.efforts.length === 0) return undefined;
    return {
        efforts: reasoning.efforts.map((effort) => ({
            id: ReasoningEffortId(effort.id),
            name: effort.name || effort.id
        })),
        ...(reasoning.defaultEffort !== undefined
            ? { defaultEffort: ReasoningEffortId(reasoning.defaultEffort) }
            : {})
    };
}

const CUSTOM_MODELS_CACHE = new WeakMap();

function cachedCustomModels(rawList) {
    let cached = CUSTOM_MODELS_CACHE.get(rawList);
    if (cached === undefined) {
        const list = normalizeCustomModels(rawList);
        const byId = new Map(list.map((entry) => [entry.id, entry]));
        cached = { list, byId };
        CUSTOM_MODELS_CACHE.set(rawList, cached);
    }
    return cached;
}

/**
 * Adapter base class adding per-group custom displayName & custom model catalogs
 * cleanly on top of ProtocomAdapter without mutating vendored protocom-api.js.
 */
export class ManagedProviderAdapter extends ProtocomAdapter {
    customModelsEntryForGroup(groupKey) {
        const section = this.config.rawSection?.() ?? {};
        const rawGroup = section.groups?.[groupKey];
        if (!Array.isArray(rawGroup?.models)) return undefined;
        return cachedCustomModels(rawGroup.models);
    }

    customModelsForGroup(groupKey) {
        return this.customModelsEntryForGroup(groupKey)?.list;
    }

    findCustomModel(groupKey, modelId) {
        const entry = this.customModelsEntryForGroup(groupKey);
        if (entry === undefined) return undefined;
        const raw = String(modelId ?? "");
        const direct = entry.byId.get(raw);
        if (direct !== undefined) return direct;
        const stripped = stripVariantId(raw);
        return stripped === raw ? undefined : entry.byId.get(stripped);
    }

    customInputModalitiesFor(upstreamId) {
        const section = this.config.rawSection?.() ?? {};
        for (const key of this.family().keys) {
            const hit = this.findCustomModel(key, upstreamId);
            if (hit !== undefined) return hit.inputModalities;
            if (Array.isArray(section.groups?.[key]?.models)) {
                // Group has a custom catalog, continue checking remaining groups.
                continue;
            }
        }
        return undefined;
    }

    providerInfo(provider) {
        const family = this.family();
        const key = family.groupOf(provider);
        const section = this.config.rawSection?.() ?? {};
        const customName = key === undefined ? undefined : section.groups?.[key]?.displayName;
        const name = typeof customName === "string" && customName.trim().length > 0
            ? customName.trim()
            : (key === void 0 ? provider : family.defaults[key]?.displayName ?? provider);
        return { id: provider, name };
    }

    inputModalitiesFor(upstreamId) {
        const custom = this.customInputModalitiesFor(upstreamId);
        if (custom !== undefined) return custom;
        return super.inputModalitiesFor(upstreamId);
    }

    async listModels(provider) {
        const group = this.groupFor(provider);
        const custom = this.customModelsForGroup(group.key);
        if (custom !== undefined) {
            return custom.map((entry) => ({
                provider,
                id: entry.id,
                name: entry.name || entry.id,
                inputModalities: entry.inputModalities
            }));
        }
        return super.listModels(provider);
    }

    async modelInfoFor(group, provider, model) {
        const hit = this.findCustomModel(group.key, model);
        if (hit !== undefined) {
            const reasoning = toResolvedReasoning(hit.reasoning);
            return {
                provider,
                id: model,
                name: hit.name || hit.id,
                inputModalities: hit.inputModalities,
                context: { contextWindow: hit.contextWindow },
                ...(hit.maxTokens !== undefined ? { defaultMaxTokens: hit.maxTokens } : {}),
                ...(reasoning !== undefined ? { reasoning } : {})
            };
        }
        return super.modelInfoFor(group, provider, model);
    }

    async resolveRequestImages(options, model) {
        if (hasImageBlock(options?.messages) && !this.inputModalitiesFor(model).includes("image")) {
            throw new LlmError(`${this.family().label} model "${model}" does not accept image input.`, "UNSUPPORTED_CONTENT");
        }
        return super.resolveRequestImages(options, model);
    }
}
