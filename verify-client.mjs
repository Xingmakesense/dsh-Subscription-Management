import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Context, Service } from "@deepseek-ai/cordis";

globalThis.__DSH_DSM_TEST__ = true;
let captured;
globalThis.window = {
    __ModuleLoader__: {
        load(spec) { captured = spec; }
    }
};
await import("./client.js");
assert.ok(captured !== undefined, "client.js must register a module factory");
const module = captured.factory((id) => ({}));
const {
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
    vendorEntries,
    activeVendors,
    mergeUsageCache,
    formatQuotaPercent,
    formatCurrencyAmount,
    safeVendorLoginUrl,
    vendorOrder,
    readActiveVendor,
    reorderVendor,
    SUBSCRIPTION_VENDORS,
    vendorForModel,
    vendorForProvider,
    activeModelLabel,
    activeModelSelection,
    activeModelProvider,
    activeSessionIdOf,
    vendorForHost,
    providerWords,
    providerRouteTable,
    createProviderRouteResolver,
    vendorForProviderRoute,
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
} = module.__test;

// G. Independent enable switch and registration without unrelated features.
{
    assert.deepEqual(normalizeOptions(undefined).value, { enabled: true });
    assert.deepEqual(normalizeOptions({ enabled: false }).value, { enabled: false });
    assert.ok(Array.isArray(normalizeOptions({ enabled: "yes" }).issues));
    const capture = (options, { connection = true } = {}) => {
        const injected = [];
        const slotKeys = [];
        const registrations = [];
        const slots = {
            inject(key, callback) { slotKeys.push(key); callback(); return () => {}; },
            register(options) { registrations.push(options); return () => {}; }
        };
        const ctx = {
            effect: (fn) => fn(),
            get: (service) => service === "connection" && connection
                ? { rpc: { call: async () => ({ ok: true, value: {} }) } }
                : undefined,
            inject(services, callback) {
                injected.push(services);
                callback({
                    get(service) {
                        if (service === "slots") return slots;
                        if (service === "connection" && connection) return { rpc: { call: async () => ({ ok: true, value: {} }) } };
                        return undefined;
                    }
                });
                return { dispose() {} };
            }
        };
        module.apply(ctx, options);
        return { injected, slotKeys, registrations };
    };
    const disabled = capture({ enabled: false });
    assert.deepEqual(disabled.injected, []);
    assert.deepEqual(disabled.slotKeys, []);
    const full = capture({ enabled: true });
    assert.deepEqual(full.injected, [["slots", "connection"]]);
    assert.deepEqual(full.slotKeys, ["sidebar.footer.action", "settings.section"]);
    assert.ok(full.registrations.some((entry) => entry.id === "dsh-subscription-management-balance"));
    const auth = full.registrations.find((entry) => entry.id === "dsh-subscription-management-auth");
    assert.equal(auth.label, "订阅管理");
    assert.equal(full.registrations.some((entry) => entry.id === "dsh-subscription-management-models"), false,
        "vendor management and model management must live under one unified settings section");
    const disconnected = capture({ enabled: true }, { connection: false });
    assert.deepEqual(disconnected.injected, []);
    assert.deepEqual(disconnected.slotKeys, []);
}

// H. Subscription windows, layout, model aliases, and explicit missing values.
{
    const usage = {
        summary: { window: { duration: 1, unit: "week" }, used: 30, limit: 100, remainingPercent: 70 },
        limits: [
            { window: { duration: 5, unit: "hour" }, used: 0, limit: 100, remainingPercent: 0, resetAt: "2026-10-27T00:00:00.000Z" },
            { window: { duration: 24, unit: "hour" }, used: 25, limit: 100, remainingPercent: 75 },
            { window: { duration: 30, unit: "day" }, used: 10, limit: 200, remainingPercent: 95 },
            { window: { duration: 1, unit: "month" }, used: 1, limit: 2, remainingPercent: 50 }
        ],
        extraUsage: {
            balanceCents: 0,
            totalCents: 1200,
            monthlyChargeLimitEnabled: true,
            monthlyChargeLimitCents: 5000,
            monthlyUsedCents: 0,
            currency: "USD"
        }
    };
    const selected = selectQuotaWindows(usage);
    assert.equal(selected.today.window.duration, 24);
    assert.equal(selected.fiveHour.window.duration, 5);
    assert.equal(selected.sevenDay.window.unit, "week", "a real weekly window is preserved");
    assert.equal(selected.thirtyDay.window.duration, 30);
    assert.equal(selected.month.window.unit, "month");
    assert.equal(remainingPercentOf(selected.fiveHour), 0, "explicit zero remains zero");
    assert.equal(remainingPercentOf({ used: 0, limit: 0 }), undefined, "zero limit is unknown");
    assert.equal(remainingPercentOf({ used: 0 }), undefined, "missing limit is unknown");
    assert.equal(remainingPercentOf({ remainingPercent: 0 }), 0);
    assert.equal(formatResetAt("not-a-date"), "未提供");
    assert.notEqual(formatResetAt("2026-10-27T00:00:00.000Z"), "未提供");
    assert.deepEqual(unwrapSubscriptionRpc({ ok: true, value: 3 }), 3);
    assert.deepEqual(unwrapSubscriptionRpc({ authenticated: true }), { authenticated: true });
    assert.throws(() => unwrapSubscriptionRpc({ ok: false, error: { message: "denied" } }), /denied/);

    const month = monthQuotaInfo(usage);
    assert.equal(month.percent, 50);
    assert.equal(month.source, "window");
    const boosterMonth = monthQuotaInfo({
        limits: [],
        extraUsage: {
            monthlyChargeLimitEnabled: true,
            monthlyUsedCents: 1000,
            monthlyChargeLimitCents: 5000,
            currency: "CNY"
        }
    });
    assert.equal(boosterMonth.percent, 80);
    assert.equal(boosterMonth.source, "booster");
    assert.equal(monthQuotaInfo({ limits: [] }).percent, undefined);
    assert.equal(formatQuotaPercent(0), "0%");
    assert.equal(formatQuotaPercent(undefined), "—");
    assert.equal(formatCurrencyAmount(0, "CNY").includes("0"), true);
    assert.equal(formatCurrencyAmount(undefined, "CNY"), undefined);

    const slots = quotaSlots(usage);
    assert.deepEqual(slots.map((slot) => slot.id), ["five", "week", "month"],
        "short windows are inner and long windows outer");
    assert.deepEqual(slots.map((slot) => slot.depth), [0, 1, 2]);
    assert.equal(slots.find((slot) => slot.id === "month").bar, true);
    assert.equal(quotaSlots({ limits: [selected.month] })[0].bar, true,
        "a single named limit uses the bar layout");

    const deepData = normalizeDeepSeekBalance({
        ok: true,
        totalBalance: 0,
        todayUsage: 0,
        currency: "CNY",
        usageLabel: "余额差",
        rechargeBalance: 0,
        bonusBalance: 0
    });
    assert.equal(deepData.totalBalance, 0);
    assert.equal(deepData.todayUsage, 0);
    const nullDeep = normalizeDeepSeekBalance({ ok: true, totalBalance: null, todayUsage: null });
    assert.equal(nullDeep.totalBalance, undefined);
    assert.equal(nullDeep.todayUsage, undefined);
    assert.throws(() => normalizeDeepSeekBalance({ ok: false, error: "no route" }), /no route/);
    assert.equal(classifyDeepSeekError(new Error("DeepSeek balance service is unavailable")), "unavailable");

    const card = balanceCardView({ status: "ready", vendor: "kimi", usage }, { status: "ready", data: deepData });
    assert.equal(card.slots.find((slot) => slot.id === "five").text, "0%");
    assert.equal(card.slots.find((slot) => slot.id === "month").text, "50%");
    assert.deepEqual(card.renderedSlots.map((slot) => slot.id), ["month", "week", "five"]);
    assert.equal(card.balanceText.includes("0"), true);
    assert.equal(card.todayText.includes("0"), true);
    assert.equal(card.accountState, "ready");
    assert.equal(card.title.includes("DeepSeek 余额"), true);
    assert.equal(card.title.includes("周额度"), true, "a real weekly window appears in the tooltip");
    const emptyCard = balanceCardView({ status: "ready", usage: {} }, { status: "error" });
    assert.deepEqual(emptyCard.slots, []);
    assert.deepEqual(emptyCard.renderedSlots, []);
    assert.equal(balanceCardView({ status: "ready", usage }, { status: "error" }).accountState, "partial");

    // A subscription is selected strictly by its provider route. Model names
    // are never evidence: a third-party relay serving glm-4.6 must not switch
    // the card to the Z.ai subscription plan.
    assert.equal(vendorForModel("gpt-5-codex"), undefined, "a bare model name never selects a subscription");
    assert.equal(vendorForModel("glm-4.6", "my-third-party-relay"), undefined,
        "a relay that serves a GLM model is not the GLM coding plan");
    assert.equal(vendorForModel("zhipu/glm-4.6", "openrouter"), undefined);
    assert.equal(vendorForModel("glm-4.6", "z.ai"), "glm", "the exact provider route still selects the plan");
    assert.equal(vendorForModel("glm-4.6", "ZAI"), "glm", "provider matching is case-insensitive");
    assert.equal(vendorForModel("anything", "dashscope"), "qwen");
    assert.equal(vendorForModel("kimi-k2", "moonshot"), "kimi");
    assert.equal(vendorForModel(undefined, "protocom-codex"), "protocom");
    assert.equal(vendorForModel("deepseek-flash", "deepseek"), undefined);
    // A deployment may name the same subscription differently; the provider id
    // is matched word by word so no per-deployment mapping is needed.
    assert.equal(vendorForProvider("mistral-vibecode"), "mistral", "a compound provider id still resolves");
    assert.equal(vendorForProvider("mistralApi"), "mistral", "camelCase provider id resolves");
    assert.equal(vendorForProvider("MistralVibe"), "mistral");
    assert.equal(vendorForProvider("mistral-subscription"), "mistral");
    assert.equal(vendorForProvider("vibe"), "mistral");
    assert.equal(vendorForProvider("my-custom-provider", { baseURL: "https://api.mistral.ai/v1" }), "mistral",
        "unambiguous official host resolves custom provider ids");
    assert.equal(vendorForProvider("my-custom-provider", { displayName: "Mistral API" }), "mistral");
    assert.equal(vendorForHost("https://api.mistral.ai/v1"), "mistral");
    assert.equal(vendorForHost("https://openrouter.ai/api/v1"), undefined);
    assert.equal(vendorForModel("mistral-large-4"), undefined, "bare Mistral model id must never match without provider");
    assert.equal(vendorForProvider("zai-glm"), "glm");
    assert.equal(vendorForProvider("google-gemini"), "google");
    assert.equal(vendorForProvider("antigravity"), "google");
    assert.equal(vendorForProvider("agy"), "google");
    assert.equal(vendorForProvider("google-antigravity"), "google");
    assert.equal(vendorForProvider("anthropic-claude"), "claude");
    assert.equal(vendorForProvider("kimi-k3"), "kimi");
    assert.equal(vendorForProvider("opencode-go-sub"), "opencode-go");
    assert.equal(vendorForProvider("my-relay"), undefined, "an unknown provider stays unknown");
    assert.equal(vendorForProvider("openrouter"), undefined);
    assert.equal(vendorForProvider("deepseek"), undefined);
    assert.equal(vendorForModel("deepseek-v4-1-flash-1017", "mistral-vibecode"), "mistral",
        "the provider decides even when the model id names another brand");
    assert.equal(vendorForProvider("openai"), undefined, "a plain OpenAI key is not a ChatGPT subscription");
    assert.equal(vendorForProvider("chatgpt"), "chatgpt");
    assert.equal(vendorForProvider(""), undefined);
    assert.equal(vendorForProvider(undefined), undefined);
    assert.equal(activeModelLabel({
        byId: { a: { id: "a", retainedBy: { mainView: 1 } } },
        projectionsBySession: { a: { values: { modelSelection: { next: { provider: "openai", model: "gpt-5" } } } } }
    }), "openai gpt-5");
    assert.equal(activeModelProvider({
        byId: { a: { id: "a", retainedBy: { mainView: 1 } } },
        projectionsBySession: { a: { values: { modelSelection: { next: { provider: "z.ai", model: "glm-4.6" } } } } }
    }), "z.ai");
    // Session store `.current` / `.effective` and modelDirectories snapshot fallback.
    assert.equal(activeModelProvider({
        byId: { a: { id: "a", active: true } },
        projectionsBySession: { a: { values: { modelSelection: { current: { provider: "mistral", model: "mistral-large-4" } } } } }
    }), "mistral");
    const dirSelection = activeModelSelection(undefined, {
        current: { provider: "custom-mistral", model: "mistral-large-4" },
        groups: [{ id: "custom-mistral", displayName: "Mistral API", baseURL: "https://api.mistral.ai/v1" }]
    });
    assert.equal(dirSelection.provider, "custom-mistral");
    assert.equal(dirSelection.providerMeta.baseURL, "https://api.mistral.ai/v1");
    assert.equal(vendorForModel(dirSelection.model, dirSelection.provider, dirSelection.providerMeta), "mistral");
    assert.equal(activeSessionIdOf({ activeSessionId: "s-main", byId: {} }), "s-main");
    // Equivalent amounts (Mistral) render money, not a percentage.
    assert.equal(quotaRowText({ used: 10, limit: 40, unit: "amount", currency: "USD" }).includes("30"), true);
    assert.equal(quotaRowText({ used: 25, limit: 100 }), "75%");
    assert.deepEqual(reorderVendor(["kimi", "glm", "qwen"], "qwen", "kimi"), ["qwen", "kimi", "glm"]);
    assert.equal(vendorOrder([]).length, SUBSCRIPTION_VENDORS.length);
    const localValues = new Map();
    window.localStorage = {
        getItem: (key) => localValues.get(key) ?? null,
        setItem: (key, value) => localValues.set(key, String(value)),
        removeItem: (key) => localValues.delete(key)
    };
    localValues.set("dsh-subscription-management:subscription-active", JSON.stringify("glm"));
    assert.equal(readActiveVendor(), "glm", "stored JSON active vendor must load");
    localValues.set("dsh-subscription-management:subscription-active", "deepseek");
    assert.equal(readActiveVendor(), undefined, "non-subscription models never become a vendor");
    const kimi = SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "kimi");
    assert.equal(safeVendorLoginUrl("https://www.kimi.com/code", kimi), "https://www.kimi.com/code");
    assert.equal(safeVendorLoginUrl("http://www.kimi.com/code", kimi), undefined);
    assert.equal(safeVendorLoginUrl("https://kimi.com.evil.example/login", kimi), undefined);
}

// I. Account state: verified Host RPC, vendor isolation, latest-promise-wins,
//    turn-end trigger, and no publication after disposal.
{
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const response = (value) => ({ ok: true, value });
    const readyUsage = (marker) => ({ summary: { name: marker }, limits: [], extraUsage: null });

    const unauthenticatedCalls = [];
    const unauthenticated = createQuotaController({
        rpc: { call: async (channel, endpoint, payload) => {
            unauthenticatedCalls.push([channel, endpoint, payload]);
            return response({ configured: false, authenticated: false });
        } }
    });
    unauthenticated.start();
    await tick();
    assert.equal(unauthenticated.getState().status, "unauthenticated");
    assert.deepEqual(unauthenticatedCalls, [["/dsh-subscription-management", "usage", { force: false }]],
        "unauthenticated Kimi must use this plugin's independent Host route");
    unauthenticated.dispose();

    const pending = [];
    const states = [];
    const controller = createQuotaController({
        rpc: {
            call(_channel, _endpoint, payload) {
                return new Promise((resolve) => pending.push({ resolve, payload }));
            }
        },
        onChange: (state) => states.push(state)
    });
    controller.start();
    await tick();
    assert.equal(states[0].status, "loading");
    assert.equal(pending.length, 1);
    assert.deepEqual(pending[0].payload, { force: false });

    const manual = controller.refresh(true);
    await tick();
    assert.equal(pending.length, 2);
    assert.deepEqual(pending[1].payload, { force: true }, "manual refresh must force Kimi usage");
    pending[1].resolve(response({ configured: true, authenticated: true, verified: true, vendor: "kimi", usage: readyUsage("new") }));
    await manual;
    pending[0].resolve(response({ configured: true, authenticated: true, verified: true, vendor: "kimi", usage: readyUsage("stale") }));
    await tick();
    assert.equal(controller.getState().usage.summary.name, "new", "stale promise must not overwrite newer data");

    const background = controller.refresh(false);
    await tick();
    assert.equal(pending.length, 3);
    assert.deepEqual(pending[2].payload, { force: false, vendor: "kimi" },
        "later refreshes must retain the current vendor");
    assert.equal(controller.getState().status, "refreshing",
        "a turn-end refresh must not replace existing data with loading");
    assert.equal(controller.getState().usage.summary.name, "new",
        "refreshing must keep the last good rows visible");
    const publishedBeforeDispose = states.length;
    controller.dispose();
    pending[2].resolve(response({ configured: true, authenticated: true, verified: true, vendor: "kimi", usage: readyUsage("after-dispose") }));
    await background;
    await tick();
    assert.equal(states.length, publishedBeforeDispose, "disposal must suppress late promise state");
    assert.notEqual(controller.getState().usage.summary.name, "after-dispose");

    const failed = createQuotaController({
        rpc: { call: async () => response({ configured: true, authenticated: true, usage: null }) }
    });
    await failed.refresh(false);
    assert.equal(failed.getState().status, "error", "a null usage payload must not become a blank ready panel");
    failed.dispose();

    for (const [message, status] of [
        ["connection unavailable", "unavailable"],
        ["Kimi Code subscription is not connected", "unauthenticated"],
        ["Could not read Kimi Code subscription usage", "error"]
    ]) {
        assert.equal(classifyQuotaError(new Error(message)), status);
        const failed = createQuotaController({
            rpc: { call: async () => { throw new Error(message); } }
        });
        await failed.refresh(false);
        assert.equal(failed.getState().status, status);
        failed.dispose();
    }

    // DeepSeek values also come directly from this plugin's Host route.
    const deepStates = [];
    const read = await readDeepSeekBalance({
        rpc: {
            call: async (channel, endpoint, payload) => {
                assert.equal(channel, "/dsh-subscription-management");
                assert.equal(endpoint, "deepseek");
                assert.deepEqual(payload, { force: true });
                return response({ ok: true, totalBalance: 2, todayUsage: 1, currency: "CNY" });
            }
        },
        force: true
    });
    assert.equal(read.totalBalance, 2);
    assert.equal(read.todayUsage, 1);

    let deepPending;
    const deepController = createDeepSeekController({
        rpc: {
            call: () => new Promise((resolve) => { deepPending = resolve; })
        },
        onChange: (state) => deepStates.push(state)
    });
    deepController.start();
    await tick();
    deepPending(response({ ok: true, totalBalance: 12.5, todayUsage: 1.25, currency: "CNY" }));
    await tick();
    assert.equal(deepController.getState().status, "ready");
    assert.equal(deepController.getState().data.totalBalance, 12.5);
    const deepRefresh = deepController.refresh(true);
    await tick();
    assert.equal(deepController.getState().status, "refreshing");
    assert.equal(deepController.getState().data.totalBalance, 12.5,
        "a refresh must retain the previous DeepSeek data");
    deepPending(response({ ok: true, totalBalance: 10, todayUsage: 2, currency: "CNY" }));
    await deepRefresh;
    assert.equal(deepController.getState().data.totalBalance, 10);
    deepController.dispose();

    const missingDeep = createDeepSeekController({
        rpc: { call: async () => { throw new Error("DeepSeek account is not connected"); } }
    });
    await missingDeep.refresh(false);
    assert.equal(missingDeep.getState().status, "unavailable");
    missingDeep.dispose();

    // Switching vendors must not relabel the previous vendor's quota. Later
    // manual refresh keeps the newly selected vendor in the RPC payload.
    const switchCalls = [];
    let finishGlm;
    let deferGlm = true;
    const switching = createQuotaController({
        rpc: {
            call: async (_channel, _endpoint, payload) => {
                switchCalls.push(payload);
                const vendor = payload.vendor ?? "kimi";
                const value = {
                    configured: true,
                    authenticated: true,
                    verified: true,
                    vendor,
                    usage: { summary: { name: vendor }, limits: [], extraUsage: null }
                };
                if (vendor === "glm" && deferGlm) {
                    deferGlm = false;
                    return new Promise((resolve) => {
                        finishGlm = () => resolve(response(value));
                    });
                }
                return response(value);
            }
        }
    });
    await switching.refresh(false);
    assert.equal(switching.getState().usage.summary.name, "kimi");
    const changed = switching.refresh(true, "glm");
    await tick();
    assert.equal(switching.getState().vendor, "glm");
    assert.equal(switching.getState().usage, undefined,
        "a vendor that has never been read starts empty instead of borrowing another vendor's rows");
    finishGlm();
    await changed;
    assert.equal(switching.getState().usage.summary.name, "glm");
    assert.equal(switching.getState().usageByVendor.kimi.summary.name, "kimi",
        "every vendor keeps its own entry for the multi-vendor card");
    await switching.refresh(true);
    assert.deepEqual(switchCalls.at(-1), { force: true, vendor: "glm" });
    switching.dispose();

    // A background sweep must not steal the selected vendor: only the primary
    // read decides what the card shows, and a later background request must not
    // discard the primary result still in flight.
    const sweepCalls = [];
    let finishPrimary;
    const sweeping = createQuotaController({
        rpc: {
            call: async (_channel, _endpoint, payload) => {
                sweepCalls.push(payload.vendor);
                const value = {
                    configured: true, authenticated: true, verified: true,
                    vendor: payload.vendor,
                    usage: { summary: { name: payload.vendor }, limits: [], extraUsage: null }
                };
                if (payload.vendor === "kimi" && finishPrimary === undefined) {
                    return new Promise((resolve) => { finishPrimary = () => resolve(response(value)); });
                }
                return response(value);
            }
        }
    });
    const primaryPending = sweeping.refresh(true, "kimi");
    await tick();
    assert.equal(sweeping.getState().vendor, "kimi");
    await sweeping.refresh(true, "mistral", { primary: false });
    await sweeping.refresh(true, "google", { primary: false });
    assert.equal(sweeping.getState().vendor, "kimi", "background reads must not change the selected vendor");
    assert.equal(sweeping.getState().usage, undefined, "the selected vendor keeps its loading state");
    assert.equal(sweeping.getState().usageByVendor.mistral.summary.name, "mistral",
        "background reads still fill their own entry");
    finishPrimary();
    await primaryPending;
    assert.equal(sweeping.getState().usage.summary.name, "kimi",
        "a primary result in flight must survive later background requests");
    assert.equal(sweeping.getState().status, "ready");
    await sweeping.refresh(true, "mistral", { primary: false });
    assert.equal(sweeping.getState().vendor, "kimi", "a background sweep never moves the card");
    assert.equal(sweeping.getState().status, "ready");
    assert.equal(typeof sweeping.getState().error, "undefined");
    sweeping.dispose();

    // A failing background read stays silent and keeps the other rows intact.
    const failing = createQuotaController({
        rpc: {
            call: async (_channel, _endpoint, payload) => {
                if (payload.vendor === "glm") throw new Error("glm upstream down");
                return response({ configured: true, authenticated: true, verified: true, vendor: payload.vendor, usage: readyUsage(payload.vendor) });
            }
        }
    });
    await failing.refresh(true, "kimi");
    await failing.refresh(true, "glm", { primary: false });
    assert.equal(failing.getState().status, "ready", "a background failure must not turn the card into an error");
    assert.equal(typeof failing.getState().error, "undefined");
    assert.equal(failing.getState().usage.summary.name, "kimi");
    assert.equal(Object.hasOwn(failing.getState().usageByVendor, "glm"), false,
        "a vendor that failed has no entry of its own");
    failing.dispose();

    assert.equal(runningSessionIds({ byId: { a: { running: true }, b: { running: false } } }), "a");
    assert.equal(endedRunningSessions("a,b", "b"), true, "a stopped session must trigger refresh");
    assert.equal(endedRunningSessions("a", "a"), false, "an unchanged running set must not refresh");
    assert.equal(endedRunningSessions("a", ""), true, "the final turn end must trigger refresh");
}

// J. Five-minute auto refresh: the ticker's decision function.
{
    assert.equal(AUTO_REFRESH_INTERVAL_MS, 5 * 60 * 1000, "the card refreshes every five minutes");
    assert.equal(AUTO_REFRESH_TICK_MS, 60 * 1000, "the ticker wakes once a minute");
    assert.ok(AUTO_REFRESH_INTERVAL_MS > AUTO_REFRESH_TICK_MS, "a tick must not be longer than the interval");

    const base = Date.parse("2026-11-05T12:00:00.000Z");
    assert.equal(shouldAutoRefresh({ now: base, lastAt: base }), false, "no refresh right after a request");
    assert.equal(shouldAutoRefresh({ now: base + 1000, lastAt: base }), false, "one second is not five minutes");
    assert.equal(shouldAutoRefresh({ now: base + AUTO_REFRESH_INTERVAL_MS - 1, lastAt: base }), false,
        "one millisecond short of the interval must not refresh");
    assert.equal(shouldAutoRefresh({ now: base + AUTO_REFRESH_INTERVAL_MS, lastAt: base }), true,
        "the exact interval boundary refreshes");
    assert.equal(shouldAutoRefresh({ now: base + 3 * AUTO_REFRESH_INTERVAL_MS, lastAt: base }), true,
        "a throttled background tab refreshes once it returns");
    assert.equal(shouldAutoRefresh({ now: base + 10 * AUTO_REFRESH_INTERVAL_MS, lastAt: base, hidden: true }), false,
        "a hidden page never polls");
    assert.equal(shouldAutoRefresh({ now: base, hidden: false }), false,
        "without a baseline the first request owns the window");
    assert.equal(shouldAutoRefresh({ now: Number.NaN, lastAt: base }), false, "an unreadable clock does not refresh");
    assert.equal(shouldAutoRefresh({ now: base - 60_000, lastAt: base }), true,
        "a backwards clock jump still retries rather than stalling forever");
}

// J2. Multi-vendor card: every configured vendor keeps its own entry, and the
//     card lists them all instead of only the selected one.
{
    const usageOf = (name) => ({
        summary: { window: { duration: 1, unit: "month" }, used: 25, limit: 100, remainingPercent: 75 },
        limits: [],
        plan: name
    });
    const entries = vendorEntries({
        vendor: "glm",
        usage: usageOf("glm"),
        usageByVendor: { glm: usageOf("glm"), mistral: usageOf("mistral"), google: usageOf("google") }
    }, { mistral: true, google: true });
    assert.deepEqual(entries.map((entry) => entry.id), ["glm", "google", "mistral"],
        "the selected vendor leads and the rest follow in catalog order");
    assert.equal(entries.every((entry) => entry.pending === false), true);
    const configuredOnly = vendorEntries({ vendor: "glm", usageByVendor: { glm: usageOf("glm") } }, { claude: true });
    assert.deepEqual(configuredOnly.map((entry) => [entry.id, entry.pending]), [["glm", false], ["claude", true]],
        "a configured vendor without data still appears so the card never hides a subscription");

    const multi = balanceCardView(
        { vendor: "glm", usage: usageOf("glm"), usageByVendor: { glm: usageOf("glm"), mistral: usageOf("mistral") } },
        { status: "error" },
        "z.ai glm-4.6",
        { mistral: true }
    );
    assert.deepEqual(multi.entries.map((entry) => entry.id), ["glm", "mistral"]);
    assert.equal(multi.title.includes("GLM"), true);
    assert.equal(multi.title.includes("Mistral"), true, "the tooltip lists every vendor, not only the selected one");
    const single = balanceCardView({ vendor: "kimi", usage: usageOf("kimi"), usageByVendor: { kimi: usageOf("kimi") } }, { status: "error" });
    assert.equal(single.entries.length, 1);
}

// K. Both slot components render without throwing, including an expanded
//    account panel with per-group details and an amount-valued budget.
{
    const fakeReactBase = (created, stateOverrides) => {
        let stateIndex = 0;
        return {
            Fragment: Symbol.for("fragment"),
            createElement(type, props, ...children) {
                created.push({ type, props, children });
                return { type, props, children };
            },
            useState: (initial) => {
                stateIndex += 1;
                const override = stateOverrides[stateIndex];
                return [override === undefined ? (typeof initial === "function" ? initial() : initial) : override, () => {}];
            },
            useRef: (value) => ({ current: value }),
            useMemo: (factory) => factory(),
            useCallback: (callback) => callback,
            useEffect: () => {},
            useLayoutEffect: () => {}
        };
    };
    const mount = (stateOverrides = {}) => {
        const created = [];
        const instance = captured.factory((id) => (id === "react" ? fakeReactBase(created, stateOverrides) : {}));
        const registrations = [];
        const slots = {
            inject(_key, callback) { callback(); return () => {}; },
            register(options, component) { registrations.push({ options, component }); return () => {}; }
        };
        const rpc = { call: async () => ({ ok: true, value: { vendors: {} } }) };
        const ctx = {
            effect: (fn) => fn(),
            get: (service) => service === "connection" ? { rpc } : undefined,
            inject(_services, callback) {
                callback({ get: (service) => service === "slots" ? slots : service === "connection" ? { rpc } : undefined });
                return { dispose() {} };
            }
        };
        instance.apply(ctx, { enabled: true });
        return { created, registrations };
    };

    const empty = mount();
    assert.equal(empty.registrations.length, 2, "the plugin must register the card and unified settings section");
    const card = empty.registrations.find((entry) => entry.options.id === "dsh-subscription-management-balance");
    const settings = empty.registrations.find((entry) => entry.options.id === "dsh-subscription-management-auth");
    assert.ok(card !== undefined && typeof card.component === "function");
    assert.ok(settings !== undefined && typeof settings.component === "function");
    card.component({ ...card.options.inject(true), useSessions: undefined });
    settings.component({ ...settings.options.inject() });
    assert.ok(empty.created.some((node) => node.type === "section"), "components must render a section root");
    const settingsText = JSON.stringify(empty.created.map((node) => node.children));
    assert.equal(settingsText.includes("厂商管理"), true, "unified settings page must include vendor management tab");
    assert.equal(settingsText.includes("模型管理"), true, "unified settings page must include model management tab");

    // Verify SubscriptionSettings switches into SubscriptionModelSettings when activeTab === "models".
    const modelsTabCreated = [];
    const modelsTabInstance = captured.factory((id) => (id === "react" ? fakeReactBase(modelsTabCreated, { 1: "models" }) : {}));
    modelsTabInstance.__test.SubscriptionSettings({
        rpc: { call: async () => ({ ok: true, value: { vendors: {} } }) },
        getRemote: () => undefined
    });
    assert.equal(
        modelsTabCreated.some((node) => node.type === modelsTabInstance.__test.SubscriptionModelSettings && node.props?.embedded === true),
        true,
        "models tab must render SubscriptionModelSettings in embedded mode"
    );

    // SubscriptionAuthSettings state order: 1 order, 2 hidden, 3 draftOrder,
    // 4 draftHidden, 5 managing, 6 expanded, 7 pinned, 8 accounts, 9 summaries.
    const agyUsage = {
        summary: { window: { duration: 5, unit: "hour" }, used: 20, limit: 100, remainingPercent: 80, resetAt: "2026-10-27T05:00:00Z" },
        limits: [{ name: "周额度", window: { duration: 1, unit: "week" }, used: 50, limit: 100, remainingPercent: 50 }],
        details: [{ label: "Gemini 5小时", text: "80%" }, { label: "Claude / GPT 5小时", text: "20%" }]
    };
    const expandedGoogleCreated = [];
    const expandedGoogleInstance = captured.factory((id) => (id === "react" ? fakeReactBase(expandedGoogleCreated, {
        6: "google",
        8: { google: { configured: true, verified: true, method: "oauth" } },
        9: { google: { usage: agyUsage } }
    }) : {}));
    expandedGoogleInstance.__test.SubscriptionAuthSettings({ rpc: { call: async () => ({ ok: true, value: {} }) }, embedded: true });
    const agyText = JSON.stringify(expandedGoogleCreated.map((node) => node.children));
    assert.equal(agyText.includes("Gemini 5小时"), true, "an expanded Google / Antigravity panel lists every group");
    assert.equal(agyText.includes("社区逆向"), true, "reverse-engineered quotas are labelled as such");
    assert.equal(agyText.includes("不会替你配置模型"), true,
        "the panel states that models are configured by the user");

    const mistralUsage = {
        summary: {
            name: "API 月度额度", window: { duration: 1, unit: "month" },
            used: 10, limit: 40, remainingPercent: 75, unit: "amount", currency: "USD",
            resetAt: "2026-11-01T00:00:00Z"
        },
        limits: [],
        plan: "Mistral Pro"
    };
    const expandedMistralCreated = [];
    const expandedMistralInstance = captured.factory((id) => (id === "react" ? fakeReactBase(expandedMistralCreated, {
        6: "mistral",
        8: { mistral: { configured: true, verified: true, method: "api-key" } },
        9: { mistral: { usage: mistralUsage } }
    }) : {}));
    expandedMistralInstance.__test.SubscriptionAuthSettings({ rpc: { call: async () => ({ ok: true, value: {} }) } });
    const mistralText = JSON.stringify(expandedMistralCreated.map((node) => node.children));
    assert.equal(mistralText.includes("等价额度"), true, "an amount-valued subscription is labelled as equivalent quota");
    assert.equal(mistralText.includes("Mistral Pro"), true, "the panel shows the vendor plan");

    // Model management only renders verified vendors, and renders the centered discovery modal when open.
    const modelModalCreated = [];
    const modelModalInstance = captured.factory((id) => (id === "react" ? fakeReactBase(modelModalCreated, {
        1: [
            { provider: "claude-subscription", vendorId: "claude", vendorName: "Claude", displayName: "Claude", configured: false, verified: false, enabled: true, customized: false, supportedProtocols: ["messages"], models: [] },
            { provider: "codex-subscription", vendorId: "chatgpt", vendorName: "ChatGPT", displayName: "Codex", configured: true, verified: true, enabled: true, customized: false, supportedProtocols: ["responses"], models: [] }
        ],
        2: false,
        10: {
            provider: "codex-subscription",
            models: [
                { id: "gpt-5-codex", name: "GPT-5 Codex" },
                { id: "gpt-5-mini", name: "GPT-5 Mini" }
            ]
        },
        11: "codex",
        12: new Set(["gpt-5-codex"])
    }) : {}));
    modelModalInstance.__test.SubscriptionModelSettings({
        rpc: { call: async () => ({ ok: true, value: { vendors: {} } }) },
        getRemote: () => undefined,
        embedded: true
    });
    const modelModalText = JSON.stringify(modelModalCreated.map((node) => node.children));
    assert.equal(modelModalText.includes("claude-subscription"), false, "unverified providers must be hidden in model management");
    assert.equal(modelModalText.includes("codex-subscription"), true, "verified providers must be rendered in model management");
    assert.equal(modelModalText.includes("选择模型"), true, "discovery modal title must render when open");
    assert.equal(modelModalText.includes("更新列表"), true, "discovery modal confirm button must render");
    assert.equal(modelModalText.includes("gpt-5-codex"), true, "matching discovered model must render");
    assert.equal(modelModalText.includes("gpt-5-mini"), false, "non-matching discovered model must be filtered out");

    // The card renders one row per configured vendor, not just the selected one.
    const cardUsage = (name) => ({
        summary: { window: { duration: 1, unit: "month" }, used: 10, limit: 40, remainingPercent: 75, unit: "amount", currency: "USD" },
        limits: [],
        plan: name
    });
    const multi = balanceCardView(
        {
            status: "ready",
            vendor: "mistral",
            usage: cardUsage("Mistral"),
            usageByVendor: { mistral: cardUsage("Mistral"), google: cardUsage("Google / Antigravity"), glm: cardUsage("GLM") }
        },
        { status: "ready", data: { totalBalance: 1.63, todayUsage: 0.24, currency: "CNY" } },
        "z.ai glm-4.6",
        { mistral: true, google: true, glm: true }
    );
    assert.deepEqual(multi.entries.map((entry) => entry.id), ["mistral", "glm", "google"]);
    assert.equal(multi.entries.length, 3, "every configured vendor is known to the card");
    assert.equal(multi.title.includes("Mistral") && multi.title.includes("Google") && multi.title.includes("GLM"), true);

    // The card LAYOUT must not change when other vendors are configured: the
    // slot ids, their order and the ring order of the active vendor stay
    // identical, and the other vendors only extend the hover text.
    const activeUsage = {
        summary: { window: { duration: 1, unit: "week" }, used: 30, limit: 100, remainingPercent: 70 },
        limits: [
            { window: { duration: 5, unit: "hour" }, used: 0, limit: 100, remainingPercent: 100 },
            { window: { duration: 1, unit: "month" }, used: 1, limit: 2, remainingPercent: 50 }
        ]
    };
    const alone = balanceCardView({ status: "ready", vendor: "kimi", usage: activeUsage }, { status: "error" }, "moonshot/kimi-k2");
    const crowded = balanceCardView(
        { status: "ready", vendor: "kimi", usage: activeUsage, usageByVendor: { kimi: activeUsage, mistral: cardUsage("Mistral") } },
        { status: "error" },
        "moonshot/kimi-k2",
        { mistral: true }
    );
    assert.deepEqual(crowded.slots.map((slot) => slot.id), alone.slots.map((slot) => slot.id),
        "extra vendors must not add or reorder slots");
    assert.deepEqual(crowded.renderedSlots.map((slot) => slot.id), alone.renderedSlots.map((slot) => slot.id),
        "extra vendors must not change the ring layout");
    assert.deepEqual(crowded.slots.map((slot) => slot.label), alone.slots.map((slot) => slot.label));
    assert.equal(alone.title.includes("其他订阅"), false, "with a single vendor the hover text is unchanged");
    assert.equal(crowded.title.includes("其他订阅"), true, "other vendors are listed in the hover text");
}

// K. Native-parity subscription model editor pure helpers & DSH native remote projection.
{
    const sampleProvider = {
        provider: "mistral-subscription",
        sectionKey: "mistralSubscription",
        groupKey: "mistral",
        enabled: true,
        displayName: "Mistral Vibe",
        defaultDisplayName: "Mistral Vibe",
        baseURL: "https://api.mistral.ai",
        defaultBaseURL: "https://api.mistral.ai",
        origin: "https://api.mistral.ai",
        allowCustomBaseURL: false,
        protocol: "responses",
        supportedProtocols: ["responses", "chat-completions"],
        replayReasoning: false,
        assistantTextReplay: "keep",
        streamIdleTimeoutMs: 300_000,
        customized: false,
        models: [
            {
                id: "mistral-large-4",
                name: "Mistral Large 4",
                contextWindow: 1_048_576,
                inputModalities: ["text", "image"],
                reasoning: { enabled: true, efforts: [{ id: "low", name: "low" }, { id: "high", name: "high" }], defaultEffort: "high" }
            }
        ]
    };
    const draft = modelDraftFromProvider(sampleProvider);
    assert.equal(draft.provider, "mistral-subscription");
    assert.equal(draft.models[0].image, true);
    assert.equal(draft.models[0].reasoningEnabled, true);
    assert.equal(validateModelDraft(draft, sampleProvider), undefined);

    // Project native DSH remote.settings + remote.llm + auth/status into provider rows.
    const projected = projectNativeModelProviders({
        configurableProviders: [
            { provider: "mistral-subscription", displayName: "Mistral Custom", settingsNs: "dsh-subscription-management", settingsPath: ["providers", "mistralSubscription", "groups", "mistral"] },
            { provider: "claude-subscription", displayName: "Claude Pro / Max", settingsNs: "dsh-subscription-management", settingsPath: ["providers", "claudeSubscription", "groups", "claude"] },
            { provider: "protocom-aggregate", displayName: "Protocom Aggregate", settingsNs: "dsh-subscription-management", settingsPath: ["providers", "protocom", "groups", "aggregate"] },
            { provider: "unrelated-provider", displayName: "Other", settingsNs: "other-plugin", settingsPath: [] }
        ],
        settingsView: {
            ns: "dsh-subscription-management",
            revision: 3,
            value: {
                providers: {
                    mistralSubscription: {
                        baseURL: "https://api.mistral.ai",
                        groups: {
                            mistral: {
                                enabled: true,
                                displayName: "Mistral Custom",
                                protocol: "chat-completions",
                                models: [{ id: "mistral-large-4", name: "Mistral Large 4", contextWindow: 1_048_576, inputModalities: ["text", "image"] }]
                            }
                        }
                    }
                }
            }
        },
        authVendors: {
            mistral: { configured: true, verified: true, method: "api-key" },
            claude: { configured: false, verified: false },
            protocom: { configured: true, verified: true, method: "api-key-groups", groups: { aggregate: { configured: true, verified: true } } }
        }
    });
    assert.equal(projected.length, 3, "only dsh-subscription-management configurable providers are projected");
    assert.equal(projected[0].verified, true);
    assert.equal(projected[0].customized, true);
    assert.equal(projected[0].protocol, "chat-completions");
    assert.equal(projected[1].verified, false);
    assert.equal(projected[2].verified, true);

    const mutateOps = buildSettingsMutateOps({ ...draft, customized: true }, sampleProvider);
    assert.equal(mutateOps.some((op) => op.op === "unset" && op.path.join(".") === "providers.mistralSubscription.groups.mistral.displayName"), true,
        "default displayName must emit unset");
    assert.equal(mutateOps.some((op) => op.op === "set" && op.path.join(".") === "providers.mistralSubscription.groups.mistral.models"), true);
    const resetOps = buildSettingsMutateOps({ ...draft, displayName: "Custom Name", customized: false }, sampleProvider);
    assert.equal(resetOps.some((op) => op.op === "set" && op.path.join(".") === "providers.mistralSubscription.groups.mistral.displayName" && op.value === "Custom Name"), true);
    assert.equal(resetOps.some((op) => op.op === "unset" && op.path.join(".") === "providers.mistralSubscription.groups.mistral.models"), true);

    assert.deepEqual(unwrapRemoteResult({ ok: true, value: [1, 2] }), [1, 2]);
    assert.throws(() => unwrapRemoteResult({ ok: false, error: { message: "conflict" } }), /conflict/);

    const reordered = reorderList(["a", "b", "c"], 2, 0);
    assert.deepEqual(reordered, ["c", "a", "b"]);

    const merged = mergeDiscoveredModels(draft.models, [
        { id: "mistral-large-4", name: "Large 4 Raw", contextWindow: 1_048_576, inputModalities: ["text", "image"] },
        { id: "codestral-latest", name: "Codestral", contextWindow: 262_144, inputModalities: ["text"] }
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].name, "Mistral Large 4", "existing model customization stays preserved during merge");
    assert.equal(merged[1].id, "codestral-latest");

    const serialized = serializeModelDraft({ ...draft, customized: true, models: merged });
    assert.equal(serialized.models[0].reasoning.defaultEffort, "high");
    assert.deepEqual(serialized.models[1].inputModalities, ["text"]);

    assert.match(validateModelDraft({ ...draft, baseURL: "https://evil.example" }, sampleProvider), /非官方域名/);
    assert.equal(validateModelDraft({ ...draft, allowCustomBaseURL: true, baseURL: "https://evil.example" }, sampleProvider), undefined);

    // Verified provider filter + discovery modal search/selection helpers.
    const filteredVerified = filterVerifiedModelProviders([
        { provider: "claude-subscription", verified: false },
        { provider: "codex-subscription", verified: true },
        { provider: "mistral-subscription" }
    ]);
    assert.deepEqual(filteredVerified.map((p) => p.provider), ["codex-subscription"]);

    const discoveredPool = [
        { id: "mistral-large-4", name: "Mistral Large 4", contextWindow: 1_048_576, inputModalities: ["text", "image"] },
        { id: "codestral-latest", name: "Codestral", contextWindow: 262_144, inputModalities: ["text"] },
        { id: "devstral-2", name: "Devstral 2", contextWindow: 131_072, inputModalities: ["text"] }
    ];
    assert.deepEqual(filterDiscoveredModels(discoveredPool, "STRAL").map((m) => m.id), ["mistral-large-4", "codestral-latest", "devstral-2"]);
    assert.deepEqual(filterDiscoveredModels(discoveredPool, "code").map((m) => m.id), ["codestral-latest"]);
    const picked = applySelectedDiscoveredModels(draft.models, discoveredPool, new Set(["mistral-large-4", "devstral-2"]));
    assert.deepEqual(picked.map((m) => m.id), ["mistral-large-4", "devstral-2"]);
    assert.equal(picked[0].name, "Mistral Large 4", "existing model customization stays preserved after modal selection");
    assert.equal(picked[0].reasoningEnabled, true);

    // Enriching native remote.llm.discoverModels output restores built-in reasoning tiers and friendly displayNames.
    const enrichedGlm54 = enrichDiscoveredModel("mistral-subscription", {
        id: "zai-glm-5-4",
        name: "zai-glm-5-4",
        contextWindow: 1_048_576,
        inputModalities: ["text", "image"]
    });
    assert.equal(enrichedGlm54.name, "GLM-5.4");
    assert.equal(enrichedGlm54.reasoningEnabled, true);
    assert.deepEqual(enrichedGlm54.efforts.map((item) => item.id), ["low", "high", "max"]);
    assert.equal(enrichedGlm54.defaultEffort, "high");

    const enrichedGlm53 = enrichDiscoveredModel("mistral-subscription", {
        id: "zai-glm-5-3",
        name: "zai-glm-5-3",
        contextWindow: 1_048_576,
        inputModalities: ["text"]
    });
    assert.equal(enrichedGlm53.name, "GLM-5.3");
    assert.equal(enrichedGlm53.reasoningEnabled, true);
    assert.deepEqual(enrichedGlm53.efforts.map((item) => item.id), ["low", "high", "max"]);

    const enrichedCodestral = enrichDiscoveredModel("mistral-subscription", {
        id: "codestral-latest",
        name: "codestral-latest",
        contextWindow: 262_144,
        inputModalities: ["text"]
    });
    assert.equal(enrichedCodestral.reasoningEnabled, false);
    assert.deepEqual(enrichedCodestral.efforts, []);

    const enrichedProtocomUnknown = enrichDiscoveredModel("protocom-codex", {
        id: "gpt-custom-preview",
        contextWindow: 256_000
    });
    assert.equal(enrichedProtocomUnknown.reasoningEnabled, true);
    assert.deepEqual(enrichedProtocomUnknown.efforts.map((item) => item.id), ["minimal", "low", "medium", "high", "xhigh"]);
    assert.equal(enrichedProtocomUnknown.defaultEffort, "medium");

    const enrichedClaude = enrichDiscoveredModel("claude-subscription", {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        contextWindow: 200_000,
        inputModalities: ["text", "image"]
    });
    assert.equal(enrichedClaude.reasoningEnabled, true);
    assert.deepEqual(enrichedClaude.efforts.map((item) => item.id), ["low", "medium", "high"]);
    assert.equal(enrichedClaude.defaultEffort, "high");

    // Regression: first-load permission/usage error must surface in card tooltip even when usage is undefined (M2).
    const deniedMistralCard = balanceCardView(
        { status: "error", vendor: "mistral", usage: undefined, error: "Mistral 接受了 API Key，但账号没有 see_org_inference_usage 权限" },
        { status: "error" }
    );
    assert.deepEqual(deniedMistralCard.slots, []);
    assert.equal(deniedMistralCard.title.includes("see_org_inference_usage"), true);
}

// Regression: real Cordis 4.1 nested-service inject guard for remote.settings & remote.llm.
{
    class RemoteGateway extends Service {
        constructor(ctx) {
            super(ctx, "remote", true);
        }
        get settings() {
            return this.ctx["remote.settings"];
        }
        get llm() {
            return this.ctx["remote.llm"];
        }
    }

    const mountWithCordis = async ({ includeLlm = true, delaySettingsMs = 0 } = {}) => {
        const root = new Context();
        const registrations = [];
        const slots = {
            inject(_key, callback) { callback(); return () => {}; },
            register(options) { registrations.push(options); return () => {}; }
        };
        let providerCtx;
        root.plugin({
            name: "test-host-providers",
            apply(pctx) {
                providerCtx = pctx;
                pctx.plugin(RemoteGateway);
                pctx.provide("slots", slots);
                pctx.provide("connection", { rpc: { call: async () => ({ ok: true, value: {} }) } });
                if (delaySettingsMs === 0) {
                    pctx.provide("remote.settings", {
                        describe: async () => ({ ok: true, value: { namespaces: [{ ns: "dsh-subscription-management", revision: 7, value: {} }] } }),
                        mutate: async () => ({ ok: true, value: { ns: "dsh-subscription-management", revision: 8, value: {} } })
                    });
                }
                if (includeLlm) {
                    pctx.provide("remote.llm", {
                        listConfigurableProviders: async () => ({ ok: true, value: [{ provider: "claude-subscription", displayName: "Claude", settingsNs: "dsh-subscription-management", settingsPath: [] }] }),
                        discoverModels: async () => ({ ok: true, value: [{ id: "claude-sonnet-4-6" }] })
                    });
                }
            }
        });

        const remoteEvents = [];
        const prevDispatch = globalThis.window.dispatchEvent;
        globalThis.window.dispatchEvent = (event) => {
            remoteEvents.push(event?.type);
            return true;
        };
        try {
            const pluginFiber = root.plugin({
                name: module.name,
                inject: module.inject,
                apply: module.apply
            }, { enabled: true });
            await new Promise((resolve) => setTimeout(resolve, 25));

            const authReg = registrations.find((entry) => entry.id === "dsh-subscription-management-auth");
            const balanceReg = registrations.find((entry) => entry.id === "dsh-subscription-management-balance");
            assert.ok(authReg, "settings section must register under real Cordis runtime");
            assert.ok(balanceReg, "balance card must register under real Cordis runtime");

            const injectedProps = authReg.inject();
            assert.equal(typeof injectedProps.getRemote, "function");
            const balanceProps = balanceReg.inject({ wide: true });
            assert.equal(typeof balanceProps.rpc?.call, "function");
            assert.equal(typeof balanceProps.getRemote, "function",
                "the balance card must receive getRemote to resolve hand-declared provider endpoints");

            if (delaySettingsMs === 0) {
                const liveRemote = injectedProps.getRemote();
                assert.ok(liveRemote?.settings, "remote.settings must resolve without throwing without-inject error");
                const described = await liveRemote.settings.describe();
                assert.equal(described.ok, true);
                assert.equal(described.value.namespaces[0].revision, 7);
                const mutated = await liveRemote.settings.mutate("dsh-subscription-management", [], 7);
                assert.equal(mutated.value.revision, 8);
                if (includeLlm) {
                    assert.ok(liveRemote.llm, "remote.llm must resolve cleanly when provided");
                    const listed = await liveRemote.llm.listConfigurableProviders();
                    assert.equal(listed.value[0].provider, "claude-subscription");
                    const discovered = await liveRemote.llm.discoverModels("dsh-subscription-management", { provider: "claude-subscription" });
                    assert.equal(discovered.value[0].id, "claude-sonnet-4-6");
                } else {
                    assert.equal(liveRemote.llm, undefined, "missing optional remote.llm must yield undefined instead of throwing");
                }
            } else {
                const beforeSettings = injectedProps.getRemote();
                assert.equal(beforeSettings?.settings, undefined, "delayed remote.settings starts undefined without throwing");
                providerCtx.provide("remote.settings", {
                    describe: async () => ({ ok: true, value: { namespaces: [{ ns: "dsh-subscription-management", revision: 9, value: {} }] } }),
                    mutate: async () => ({ ok: true, value: { ns: "dsh-subscription-management", revision: 10, value: {} } })
                });
                await new Promise((resolve) => setTimeout(resolve, 25));
                const afterSettings = injectedProps.getRemote();
                assert.ok(afterSettings?.settings, "delayed remote.settings must attach asynchronously");
                const described = await afterSettings.settings.describe();
                assert.equal(described.value.namespaces[0].revision, 9);
                assert.ok(remoteEvents.includes("dsh-subscription-management:remote"), "async remote readiness must notify model settings listener");
            }

            await pluginFiber.dispose();
            assert.equal(injectedProps.getRemote(), undefined, "disposing plugin fiber must clear captured remote services");
        } finally {
            globalThis.window.dispatchEvent = prevDispatch;
        }
    };

    await mountWithCordis({ includeLlm: true });
    await mountWithCordis({ includeLlm: false });
    await mountWithCordis({ includeLlm: false, delaySettingsMs: 1 });
}

// M. Real React 19 runtime: the rebuilt client factory must work with the
//    React version the DSH 0.3 Web shell supplies (no bundled React copy).
{
    const React = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    assert.equal(React.version.startsWith("19."), true, `expected React 19, got ${React.version}`);
    const realReact = captured.factory((id) => (id === "react" ? React : {}));
    const rpc = { async call() { return { ok: true, value: { vendors: {} } }; } };
    const markup = renderToStaticMarkup(React.createElement(realReact.__test.SubscriptionSettings, {
        rpc, getRemote: () => undefined
    }));
    assert.equal(markup.includes("订阅管理"), true, "real React 19 must render the settings heading");
    assert.equal(markup.includes("厂商管理") && markup.includes("模型管理"), true,
        "real React 19 must render both subscription settings tabs");
    assert.equal(markup.includes('data-dsh-plugin="dsh-subscription-management"'), true);
}

// N. Hand-declared provider routes: a provider the id alone cannot place is
//    resolved from the endpoint DSH has configured for it. The lookup is
//    read-only, uses the native remote services the model settings page
//    already uses, and the endpoint is the only evidence it contributes.
{
    const described = {
        namespaces: [
            { ns: "llm-pi-ai", revision: 3, value: { providers: {
                mistral1017: {
                    displayName: "mistral-1017", apiKeyEnv: "HAND_FILLED_API_KEY",
                    api: "openai-responses", baseURL: "https://api.mistral.ai/v1"
                },
                relay: { displayName: "relay", baseURL: "https://openrouter.ai/api/v1" },
                bare: { displayName: "bare" }
            } } },
            { ns: "include:llm-team-gateway", revision: 1, value: {
                provider: "team-gateway", displayName: "Team Gateway",
                baseURL: "https://gateway.team.example/v1"
            } },
            { ns: "dsh-subscription-management", revision: 7, value: {} }
        ]
    };
    const configurable = [
        { provider: "mistral1017", displayName: "mistral-1017", settingsNs: "llm-pi-ai", settingsPath: ["providers", "mistral1017"], declared: false },
        { provider: "relay", displayName: "relay", settingsNs: "llm-pi-ai", settingsPath: ["providers", "relay"], declared: false },
        { provider: "bare", displayName: "bare", settingsNs: "llm-pi-ai", settingsPath: ["providers", "bare"], declared: false },
        { provider: "team-gateway", displayName: "Team Gateway", settingsNs: "llm-team-gateway", settingsPath: [], declared: false },
        { provider: "openai", displayName: "OpenAI", settingsNs: "llm-pi-ai", settingsPath: ["providers", "openai"], declared: true }
    ];
    const table = providerRouteTable(described, configurable);
    assert.deepEqual(table.get("mistral1017"), { baseURL: "https://api.mistral.ai/v1" },
        "a provider inside a settings document resolves through its settings path");
    assert.deepEqual(table.get("team-gateway"), { baseURL: "https://gateway.team.example/v1" },
        "a provider row addressed by its include namespace resolves without a settings path");
    assert.deepEqual(table.get("relay"), { baseURL: "https://openrouter.ai/api/v1" });
    assert.equal(table.has("bare"), false, "a provider without an endpoint has no route entry");
    assert.equal(table.has("openai"), false, "a provider whose settings section is absent has no route entry");
    assert.deepEqual([...table.keys()].sort(), ["mistral1017", "relay", "team-gateway"]);
    assert.equal(providerRouteTable(undefined, configurable).size, 0);
    assert.equal(providerRouteTable(described, undefined).size, 0);

    // The endpoint is the only new evidence: an unambiguous official host
    // selects the vendor; relays, shared consumer hosts, and model names never do.
    assert.equal(vendorForProvider("mistral1017"), undefined, "the provider id alone still does not resolve");
    assert.deepEqual(providerWords("mistral1017"), ["mistral1017"],
        "digit-glued ids are not split into vendor words");
    assert.equal(vendorForProvider("mistral1017", table.get("mistral1017")), "mistral");
    assert.equal(vendorForModel("zai-glm-5-4", "mistral1017", table.get("mistral1017")), "mistral");
    assert.equal(vendorForProvider("relay", table.get("relay")), undefined,
        "a relay endpoint never selects a subscription");
    assert.equal(vendorForModel("mistral-large-4", "relay", table.get("relay")), undefined,
        "the model name never selects a subscription");
    assert.equal(vendorForProvider("team-gateway", table.get("team-gateway")), undefined);
    for (const baseURL of [
        "https://claude.ai/api",
        "https://chatgpt.com/backend-api/codex",
        "https://google.com/v1",
        "ftp://api.mistral.ai/v1",
        "api.mistral.ai"
    ]) {
        assert.equal(vendorForProvider("hand-filled", { baseURL }), undefined, baseURL);
    }

    // Resolver: one fetch for concurrent lookups, a TTL cache, no caching
    // while the remote services are unavailable, and no retry after a failure.
    let now = 1_000;
    let fetches = 0;
    const resolver = createProviderRouteResolver({
        fetch: async (getRemote) => {
            if (getRemote() === undefined) return undefined;
            fetches += 1;
            return providerRouteTable(described, configurable);
        },
        ttlMs: 5 * 60_000,
        now: () => now
    });
    assert.equal(await resolver.resolve("mistral1017", () => undefined), undefined,
        "no remote services means no route");
    assert.equal(fetches, 0, "an unavailable remote must not be fetched or cached");
    const getRemote = () => ({ settings: {}, llm: {} });
    const [first, second, third] = await Promise.all([
        resolver.resolve("mistral1017", getRemote),
        resolver.resolve("relay", getRemote),
        resolver.resolve("unknown-provider", getRemote)
    ]);
    assert.equal(fetches, 1, "concurrent lookups share one fetch");
    assert.deepEqual(first, { baseURL: "https://api.mistral.ai/v1" });
    assert.deepEqual(second, { baseURL: "https://openrouter.ai/api/v1" });
    assert.equal(third, undefined);
    now += 60_000;
    assert.deepEqual(await resolver.resolve("mistral1017", getRemote), { baseURL: "https://api.mistral.ai/v1" });
    assert.equal(fetches, 1, "a fresh table is reused within the TTL");
    now += 5 * 60_000;
    await resolver.resolve("mistral1017", getRemote);
    assert.equal(fetches, 2, "an expired table is fetched again");
    resolver.clear();
    await resolver.resolve("mistral1017", getRemote);
    assert.equal(fetches, 3, "clear() makes the next lookup fetch again");

    let failedFetches = 0;
    const failing = createProviderRouteResolver({
        fetch: async () => { failedFetches += 1; throw new Error("settings describe failed"); },
        now: () => now
    });
    assert.equal(await failing.resolve("mistral1017", getRemote), undefined,
        "a failed lookup resolves to no route instead of throwing");
    assert.equal(await failing.resolve("mistral1017", getRemote), undefined);
    assert.equal(failedFetches, 1, "a failed fetch is not retried until the TTL expires or the cache is cleared");

    // Composition: a provider the id cannot place sends no quota read until
    // its endpoint resolves; the existing primary read then names the vendor.
    const usageCalls = [];
    const quota = createQuotaController({
        rpc: { call: async (channel, endpoint, payload) => {
            usageCalls.push([channel, endpoint, payload]);
            return { ok: true, value: {
                configured: true, authenticated: true, verified: true,
                vendor: payload.vendor,
                usage: { summary: { name: "API 月度额度" }, limits: [], extraUsage: null }
            } };
        } }
    });
    const selection = { provider: "mistral1017", model: "zai-glm-5-4" };
    const byId = vendorForModel(selection.model, selection.provider);
    assert.equal(byId, undefined);
    assert.equal(usageCalls.length, 0);
    const byRoute = await vendorForProviderRoute(byId, selection.provider, resolver, getRemote);
    assert.equal(byRoute, "mistral");
    await quota.refresh(true, byRoute);
    assert.deepEqual(usageCalls, [["/dsh-subscription-management", "usage", { force: true, vendor: "mistral" }]]);
    quota.dispose();

    let idleFetches = 0;
    const idle = createProviderRouteResolver({
        fetch: async () => { idleFetches += 1; return new Map(); }
    });
    assert.equal(await vendorForProviderRoute("glm", "glm", idle, getRemote), undefined,
        "a vendor already chosen by the provider id never consults the route table");
    assert.equal(await vendorForProviderRoute(undefined, "", idle, getRemote), undefined);
    assert.equal(await vendorForProviderRoute(undefined, undefined, idle, getRemote), undefined);
    assert.equal(idleFetches, 0, "an id match or an empty provider never fetches");
    assert.equal(await vendorForProviderRoute(undefined, "relay", resolver, getRemote), undefined,
        "a provider whose endpoint is not an official host stays unknown");
}

console.log("client subscription checks passed");
