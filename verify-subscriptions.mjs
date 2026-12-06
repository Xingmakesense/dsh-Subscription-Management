import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHandler } from "./host/accounts.js";
import { subscriptionHandlerTest } from "./host/subscriptions/index.js";
import { SUBSCRIPTION_VENDORS, vendorAllowsAutoModelSetup } from "./host/subscriptions/catalog.js";
import {
    ENTITLEMENT,
    clearMistralEntitlementCache,
    recordMistralBudget,
    resolveMistralEntitlement
} from "./host/provider-runtime/mistral-gating.js";
import {
    credentialFromInput,
    credentialIsExpired,
    fingerprintCredential,
    normalizeStoredRecord,
    parseCliCredential,
    vendorCredentialName
} from "./host/subscriptions/credentials.js";
import {
    ensureFreshOAuth,
    fetchSubscriptionUsage,
    parseAntigravityUsage,
    parseClaudeUsage,
    parseCodexUsage,
    parseDevinUsage,
    parseGeminiUsage,
    parseGlmUsage,
    parseKiloUsage,
    parseKimiUsage,
    parseKiroUsage,
    parseMiniMaxUsage,
    parseMistralUsage,
    parseQwenUsage,
    parseTraeUsage
} from "./host/subscriptions/usage.js";

const root = join(process.cwd(), "tmp", "verify-subscriptions");
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
process.env.DSH_PROFILE_DIR = join(root, "profile");
process.env.CODEX_HOME = join(root, "codex");
mkdirSync(process.env.CODEX_HOME, { recursive: true });

const store = new Map();
const keyOf = (ref) => String(ref);
const scope = {
    credentials: {
        async resolve(ref) {
            return store.has(keyOf(ref)) ? { value: store.get(keyOf(ref)), source: "test" } : undefined;
        },
        async set(ref, value) { store.set(keyOf(ref), value); },
        async unset(ref) { store.delete(keyOf(ref)); }
    }
};
const ctx = { get: () => undefined };
const handler = createHandler(ctx, scope);
const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" }
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

// A. Parser semantics: remaining percentage, real windows, and no invented values.
{
    const kimi = parseKimiUsage({
        usage: { used: 10, limit: 100 },
        usages: {
            limit_5h: { used_ratio: 0.25, reset_time: "2026-10-27T05:00:00Z" },
            limit_7d: { used_ratio: 0.4, reset_time: "2026-10-30T00:00:00Z" }
        },
        limits: [{ window: { duration: 5, timeUnit: "TIME_UNIT_HOUR" }, detail: { used: 10, limit: 0 } }]
    });
    assert.equal(kimi.summary.window.unit, "week");
    assert.equal(kimi.summary.remainingPercent, 60);
    assert.equal(kimi.limits.find((row) => row.window?.duration === 5 && row.window?.unit === "hour").remainingPercent, 75);
    const zeroLimit = parseKimiUsage({ limits: [{ window: { duration: 5, timeUnit: "TIME_UNIT_HOUR" }, detail: { used: 10, limit: 0 } }] });
    assert.equal(zeroLimit.limits[0].remainingPercent, undefined);
    const noWeekly = parseKimiUsage({ usage: { used: 10, limit: 100 } });
    assert.notEqual(noWeekly.summary?.window?.unit, "week", "missing window must not be invented as a week");

    const codex = parseCodexUsage({
        plan_type: "plus",
        rate_limit: {
            primary_window: { used_percent: 6, limit_window_seconds: 18000, reset_at: 1738300000 },
            secondary_window: { used_percent: 24, limit_window_seconds: 604800, reset_at: 1738900000 }
        }
    });
    assert.deepEqual(codex.limits.map((row) => row.remainingPercent), [94, 76]);
    const claude = parseClaudeUsage({
        five_hour: { utilization: 25, resets_at: "2026-10-27T05:00:00Z" },
        seven_day: { utilization: 40, resets_at: "2026-10-30T00:00:00Z" }
    });
    assert.deepEqual(claude.limits.map((row) => row.remainingPercent), [75, 60]);
    const glm = parseGlmUsage({
        code: 200,
        data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, usage: 800, currentValue: 120, percentage: 15, nextResetTime: 1738300000000 }] }
    });
    assert.equal(glm.limits[0].remainingPercent, 85);
    const qwen = parseQwenUsage({
        codingPlanQuotaInfo: {
            per5HourUsedQuota: 10, per5HourTotalQuota: 100,
            perWeekUsedQuota: 20, perWeekTotalQuota: 100,
            perBillMonthUsedQuota: 30, perBillMonthTotalQuota: 100
        }
    });
    assert.deepEqual(qwen.limits.map((row) => row.remainingPercent), [90, 80, 70]);
    const minimax = parseMiniMaxUsage({
        model_remains: [{
            current_interval_total_count: 1000,
            current_interval_usage_count: 250,
            start_time: 1738300000,
            end_time: 1738318000
        }]
    });
    assert.equal(minimax.limits[0].remainingPercent, 25);
    const devin = parseDevinUsage({
        userStatus: {
            planStatus: {
                planInfo: { hideDailyQuota: true, planName: "Max" },
                dailyQuotaRemainingPercent: 100,
                weeklyQuotaResetAtUnix: 1738900000
            }
        }
    });
    assert.equal(devin.limits[0].remainingPercent, 0);
    const gemini = parseGeminiUsage({ buckets: [{ modelId: "gemini-pro", remainingFraction: 0.75, resetTime: "2026-10-28T00:00:00Z" }] });
    assert.equal(gemini.limits[0].remainingPercent, 75);
    assert.equal(gemini.limits[0].window, undefined, "Gemini bucket duration is not invented");
    const kiro = parseKiroUsage({
        nextDateReset: 1738900000,
        usageBreakdownList: [{ resourceType: "CREDIT", currentUsageWithPrecision: 25, usageLimitWithPrecision: 100 }]
    });
    assert.equal(kiro.limits[0].remainingPercent, 75);
    const trae = parseTraeUsage({
        is_credits_billing: true,
        usage_summary: { consumed_amount: 25, total_amount: 100 },
        user_entitlement_pack_list: [{ group_type: 0, status: 1, display_desc: "Pro" }]
    });
    assert.equal(trae.limits[0].remainingPercent, 75);
    assert.equal(trae.plan, "Pro");
    // Google Antigravity: 5h + weekly buckets per group. The binding (lowest)
    // bucket wins the row; multi-group plans also list every group.
    const agy = parseAntigravityUsage({
        description: "Antigravity",
        groups: [
            {
                displayName: "Gemini Models",
                description: "Models within this group: Gemini 4 Neon, Gemini 4 Argon",
                buckets: [
                    { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: "2026-10-27T05:00:00Z" },
                    { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, resetTime: "2026-10-30T00:00:00Z" }
                ]
            },
            {
                displayName: "Claude and GPT models",
                buckets: [
                    { bucketId: "3p-5h", window: "5h", remainingFraction: 0.25, resetTime: "2026-10-27T05:00:00Z" },
                    // proto3 omits a 0.0 fraction: a reset instant alone means exhausted.
                    { bucketId: "3p-weekly", window: "weekly", resetTime: "2026-10-30T00:00:00Z" }
                ]
            }
        ]
    });
    assert.equal(agy.summary.window.unit, "hour");
    assert.equal(agy.summary.window.duration, 5);
    assert.equal(agy.summary.remainingPercent, 25, "the binding 5h bucket across groups wins");
    assert.equal(agy.limits[0].window.unit, "week");
    assert.equal(agy.limits[0].remainingPercent, 0, "an omitted remainingFraction with a reset instant is exhausted");
    assert.equal(agy.details.length, 4, "every group is listed when several share a window");
    assert.equal(agy.plan, "Antigravity");
    const agyFallback = parseAntigravityUsage({
        models: {
            "gemini-3-pro": { quotaInfo: { remainingFraction: 0.6, resetTime: "2026-10-30T00:00:00Z" } },
            "claude-sonnet-4": { quotaInfo: { remainingFraction: 0.2 } },
            "gpt-oss-120b": { quotaInfo: { remainingFraction: 0.9 } },
            "unknown-model": { quotaInfo: { remainingFraction: 1 } }
        }
    });
    assert.equal(agyFallback.summary, null, "the per-model fallback has no window to report");
    assert.deepEqual(agyFallback.limits.map((row) => row.name), ["Gemini", "Claude", "GPT"],
        "the free-tier fallback keeps one row per model family and drops unknown models");
    // A shared Gemini group DESCRIBES its members (agy >= 1.5.12 lists "Gemini 4
    // Argon") but its name does not make it a dedicated Argon pool.
    const agyArgon = parseAntigravityUsage({
        groups: [
            {
                displayName: "Gemini Models",
                description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon",
                buckets: [{ bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.9 }]
            },
            {
                displayName: "Gemini 4 Argon",
                buckets: [{ bucketId: "gemini-argon-wtu-weekly", window: "weekly", remainingFraction: 0.4 }]
            }
        ]
    });
    assert.equal(agyArgon.summary, null);
    assert.equal(agyArgon.limits[0].remainingPercent, 40, "the dedicated Argon pool is the binding weekly bucket");
    assert.deepEqual(agyArgon.details.map((detail) => detail.label), ["Gemini 周", "Gemini Argon 周"],
        "only the group name or bucket ids prove a dedicated Argon pool");
    assert.throws(() => parseAntigravityUsage({ groups: [] }), /格式无效/);

    // Mistral: monthly EQUIVALENT AMOUNT (currency), preferring the Vibe Code pool when funded.
    const mistral = parseMistralUsage({
        api_budget: { usage_percentage: 25, initial_budget: 40, currency: "usd", reset_at: "2026-11-01T00:00:00Z" },
        vibe_budget: { usage_percentage: 10, initial_budget: 20, currency: "USD", reset_at: "2026-11-01T00:00:00Z", payg_enabled: false }
    }, { plan: "Mistral Pro" });
    assert.equal(mistral.summary.name, "Vibe Code 月度额度");
    assert.equal(mistral.summary.unit, "amount");
    assert.equal(mistral.summary.window.unit, "month");
    assert.equal(mistral.summary.limit, 20);
    assert.equal(mistral.summary.used, 2);
    assert.equal(mistral.summary.remainingPercent, 90);
    assert.equal(mistral.summary.currency, "USD");
    assert.equal(mistral.limits.length, 1);
    assert.equal(mistral.limits[0].name, "API 月度额度");
    assert.equal(mistral.limits[0].remainingPercent, 75);
    assert.equal(mistral.details.length, 2);
    assert.equal(mistral.plan, "Mistral Pro");
    const mistralApiOnly = parseMistralUsage({
        api_budget: { usage_percentage: 25, initial_budget: 40, currency: "usd", reset_at: "2026-11-01T00:00:00Z" },
        vibe_budget: { usage_percentage: 0, initial_budget: 0, currency: "USD" }
    });
    assert.equal(mistralApiOnly.summary.name, "API 月度额度");
    assert.equal(mistralApiOnly.summary.remainingPercent, 75);
    const vibeOnly = parseMistralUsage({ vibe_budget: { usage_percentage: 0, initial_budget: 15, currency: "EUR" } });
    assert.equal(vibeOnly.summary.name, "Vibe Code 月度额度");
    assert.equal(vibeOnly.limits.length, 0);
    assert.equal(vibeOnly.summary.remainingPercent, 100);
    const badPercent = parseMistralUsage({ vibe_budget: { initial_budget: 300, usage_percentage: "n/a", currency: "USD" } });
    assert.equal(badPercent.summary.used, undefined, "malformed usage_percentage must not fabricate 0 used");
    assert.equal(badPercent.summary.remainingPercent, undefined, "malformed usage_percentage must not fabricate 100%");
    const bothZero = parseMistralUsage({
        vibe_budget: { initial_budget: 0, usage_percentage: 0, currency: "USD" },
        api_budget: { initial_budget: 0, usage_percentage: 0, currency: "USD" }
    });
    assert.equal(bothZero.summary.name, "API 月度额度", "dual-zero budget falls back to API pool like gating");
    const vibeZeroOnly = parseMistralUsage({ vibe_budget: { initial_budget: 0, usage_percentage: 0, currency: "USD" } });
    assert.equal(vibeZeroOnly.summary.name, "Vibe Code 月度额度");
    assert.throws(() => parseMistralUsage({ vibe_budget: null }), /格式无效/);

    const kilo = parseKiloUsage([
        { result: { data: { json: { creditBlocks: [{ amount_mUsd: 100_000_000, balance_mUsd: 25_000_000 }] } } } },
        { result: { data: { json: null } } }
    ]);
    assert.equal(kilo.limits[0].remainingPercent, 25);
}

// B. Credential normalization and CLI document parsing.
{
    const chatgpt = SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "chatgpt");
    const glm = SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "glm");
    const legacy = normalizeStoredRecord(chatgpt, "raw-old-secret");
    assert.equal(legacy.needsReconnect, true, "legacy non-OAuth vendors must be re-authenticated");
    assert.equal(normalizeStoredRecord(glm, "raw-key").kind, "api-key");
    assert.throws(() => credentialFromInput(chatgpt, "oauth", "sk-normal-openai-key"), /Codex OAuth|OpenAI API Key/);
    const codex = parseCliCredential(chatgpt, {
        tokens: { access_token: "access", refresh_token: "refresh", account_id: "account" }
    }, "/fixture/auth.json");
    assert.equal(codex.kind, "oauth");
    assert.equal(codex.secret.accountId, "account");
    assert.notEqual(fingerprintCredential(codex), fingerprintCredential({ ...codex, secret: { ...codex.secret, access: "other" } }));
    assert.equal(credentialIsExpired({ secret: { expires: Date.now() - 1 } }), true);
    assert.throws(() => credentialFromInput(SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "devin"), "session", "wrong-token"), /devin-session-token/);
}

// C. Handler behavior with in-memory credentials and fixture HTTP.
const codexDocument = JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: { access_token: "codex-access", refresh_token: "codex-refresh", account_id: "account-1" }
});
writeFileSync(join(process.env.CODEX_HOME, "auth.json"), codexDocument, "utf8");

let kimiUsageCalls = 0;
globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const headers = init.headers ?? {};
    const bearer = headers.authorization ?? headers.Authorization;
    if (url === "https://api.kimi.com/coding/v1/usages") {
        kimiUsageCalls += 1;
        if (bearer !== "Bearer good") return json({ error: "unauthorized" }, 401);
        return json({
            usage: { used: 40, limit: 100 },
            usages: {
                limit_5h: { used_ratio: 0.25, reset_time: "2026-10-27T05:00:00Z" },
                limit_7d: { used_ratio: 0.4, reset_time: "2026-10-30T00:00:00Z" }
            },
            limits: []
        });
    }
    if (url === "https://auth.openai.com/oauth/token") {
        if (!String(init.body).includes("old-refresh")) return json({ error: "invalid_grant" }, 401);
        return json({ access_token: "new-codex-access", refresh_token: "new-codex-refresh", expires_in: 3600 });
    }
    if (url === "https://chatgpt.com/backend-api/wham/usage") {
        if (!["Bearer codex-access", "Bearer new-codex-access"].includes(bearer)) return json({ error: "unauthorized" }, 401);
        return json({
            plan_type: "plus",
            rate_limit: {
                primary_window: { used_percent: 6, limit_window_seconds: 18000, reset_at: 1738300000 },
                secondary_window: { used_percent: 24, limit_window_seconds: 604800, reset_at: 1738900000 }
            }
        });
    }
    if (url === "https://api.mistral.ai/v1/billing/budget") {
        if (bearer !== "Bearer mistral-good") return json({ message: "invalid api key" }, 401);
        return json({
            api_budget: { usage_percentage: 25, initial_budget: 40, currency: "USD", reset_at: "2026-11-01T00:00:00Z" },
            vibe_budget: { usage_percentage: 10, initial_budget: 20, currency: "USD", reset_at: "2026-11-01T00:00:00Z" }
        });
    }
    if (url === "https://api.mistral.ai/v1/billing/subscription") {
        if (bearer !== "Bearer mistral-good") return json({ message: "invalid api key" }, 401);
        return json({ plan_name: "Mistral Pro", payg_enabled: false, vibe_payg_enabled: false });
    }
    if (url.endsWith("/v1internal:retrieveUserQuotaSummary")) {
        if (bearer !== "Bearer agy-access") return json({ error: { status: "UNAUTHENTICATED" } }, 401);
        return json({
            description: "Antigravity",
            groups: [{
                displayName: "Gemini Models",
                buckets: [
                    { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: "2026-10-27T05:00:00Z" },
                    { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, resetTime: "2026-10-30T00:00:00Z" }
                ]
            }]
        });
    }
    throw new Error(`unexpected fixture URL: ${url}`);
};

{
    const bad = await handler("auth/api-key/set", { vendor: "kimi", apiKey: "bad" });
    assert.equal(bad.ok, true);
    assert.equal(bad.value.configured, true);
    assert.equal(bad.value.verified, false, "saving a rejected key must not verify it");
    assert.equal(typeof bad.value.error, "string");

    const good = await handler("auth/api-key/set", { vendor: "kimi", apiKey: "good" });
    assert.equal(good.value.verified, true, "a real usage response verifies the key");
    const usage = await handler("usage", { vendor: "kimi" });
    assert.equal(usage.value.verified, true);
    assert.equal(usage.value.usage.summary.remainingPercent, 60);
    // Non-forced reads within 30s reuse cached result; force=true bypasses cache.
    kimiUsageCalls = 0;
    await handler("usage", { vendor: "kimi" });
    assert.equal(kimiUsageCalls, 0, "non-forced usage within TTL should reuse cache");
    await Promise.all([
        handler("usage", { vendor: "kimi", force: true }),
        handler("usage", { vendor: "kimi", force: true })
    ]);
    assert.equal(kimiUsageCalls, 1, "concurrent forced validation of one vendor must share its upstream request");
    const automatic = await subscriptionHandlerTest.automaticVendor(scope);
    assert.equal(automatic.id, "kimi", "the last verified vendor must be selected through the fast path");

    const missing = await handler("usage", { vendor: "qwen" });
    assert.equal(missing.value.configured, false, "no credential must not produce fake success");
    assert.equal(missing.value.authenticated, false);

    const imported = await handler("auth/cli/import", { vendor: "chatgpt" });
    assert.equal(imported.value.verified, true);
    assert.equal(imported.value.source, "cli");
    assert.equal(readFileSync(join(process.env.CODEX_HOME, "auth.json"), "utf8"), codexDocument,
        "CLI file is never rewritten");
    const link = store.get(vendorCredentialName("chatgpt"));
    assert.equal(JSON.parse(link).kind, "cli-link");
    assert.equal(link.includes("codex-access"), false, "only the CLI link is persisted, not the token");
    const codexUsage = await handler("usage", { vendor: "chatgpt" });
    assert.deepEqual(codexUsage.value.usage.limits.map((row) => row.remainingPercent), [94, 76]);

    // An expired manual OAuth record refreshes before usage. Verification must
    // use the refreshed token fingerprint, otherwise the next status regresses.
    const refreshed = await handler("auth/token/set", {
        vendor: "chatgpt",
        kind: "oauth",
        token: JSON.stringify({ access_token: "old-codex-access", refresh_token: "old-refresh", expires: 1 })
    });
    assert.equal(refreshed.value.verified, true);
    const refreshedRecord = JSON.parse(store.get(vendorCredentialName("chatgpt")));
    assert.equal(refreshedRecord.secret.access, "new-codex-access");
    assert.equal(refreshedRecord.secret.refresh, "new-codex-refresh");
    const afterRefresh = await handler("auth/status");
    assert.equal(afterRefresh.value.vendors.chatgpt.verified, true,
        "verifiedFingerprint must be computed from the refreshed credential");
    refreshedRecord.secret.expires = 1;
    store.set(vendorCredentialName("chatgpt"), JSON.stringify(refreshedRecord));
    const expiredStatus = await handler("auth/status");
    assert.equal(expiredStatus.value.vendors.chatgpt.verified, false,
        "an expired OAuth record must not keep a green verified state");
    assert.equal(expiredStatus.value.vendors.chatgpt.expired, true);

    const invalid = await handler("auth/logout", { vendor: "not-a-vendor" });
    assert.equal(invalid.ok, false);
    const invalidSet = await handler("auth/api-key/set", { vendor: "not-a-vendor", apiKey: "bad" });
    assert.equal(invalidSet.ok, false, "invalid vendor cannot write credentials either");
    const status = await handler("auth/status");
    assert.equal(status.value.vendors.kimi.configured, true, "invalid vendor cannot delete Kimi");
    assert.equal(status.value.vendors.chatgpt.configured, true, "invalid vendor cannot delete Codex");

    const api = await handler("auth/api-config/set", {
        vendor: "chatgpt", label: "Fixture", endpoint: "https://example.com/v1", apiKey: "secret-key"
    });
    assert.equal(api.ok, true);
    assert.equal(api.value.status.apiConfigured, true);
    assert.equal(JSON.stringify(api.value).includes("secret-key"), false, "API secret never reaches Client");
    assert.equal(store.get(`${vendorCredentialName("chatgpt")}_API_CONFIG`).includes("secret-key"), true);
    const deleted = await handler("auth/api-config/delete", { vendor: "chatgpt" });
    assert.equal(deleted.value.status.apiConfigured, false);
}

// E. New vendors and the strict "no model configuration on the user's behalf"
//    contract for official subscriptions.
{
    assert.deepEqual(
        SUBSCRIPTION_VENDORS.filter((vendor) => vendor.modelSetup === "auto").map((vendor) => vendor.id).sort(),
        ["chatgpt", "claude", "clinepass", "commandcode", "mistral", "opencode-go", "protocom"],
        "auto covers the four relay families plus Claude/ChatGPT/Mistral Vibe native providers"
    );
    // The two OAuth subscriptions own exactly the route this plugin registers,
    // so a user-installed provider of the same brand never claims their quota.
    assert.deepEqual(SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "claude").providerIds, ["claude-subscription"]);
    assert.deepEqual(SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "chatgpt").providerIds, ["codex-subscription"]);
    for (const vendor of SUBSCRIPTION_VENDORS) {
        assert.ok(Array.isArray(vendor.providerIds) && vendor.providerIds.length > 0,
            `${vendor.id} must list its exact provider ids`);
        for (const id of vendor.providerIds) {
            assert.equal(id, id.toLowerCase(), `${vendor.id} provider id ${id} must be lowercase`);
        }
        assert.equal(vendorAllowsAutoModelSetup(vendor), vendor.modelSetup === "auto");
    }
    assert.equal(vendorAllowsAutoModelSetup(SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "mistral")), true);
    assert.equal(vendorAllowsAutoModelSetup(SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "google")), false);
    assert.equal(SUBSCRIPTION_VENDORS.some((vendor) => vendor.id === "gemini" || vendor.id === "antigravity"), false,
        "gemini and antigravity must be merged into one google entry");

    // Mistral quotes an equivalent monthly amount, preferring Vibe Code pool when active.
    const mistralSet = await handler("auth/api-key/set", { vendor: "mistral", apiKey: "mistral-good" });
    assert.equal(mistralSet.value.verified, true, "the billing budget verifies the Mistral key");
    const mistralUsage = await handler("usage", { vendor: "mistral" });
    assert.equal(mistralUsage.value.usage.summary.name, "Vibe Code 月度额度");
    assert.equal(mistralUsage.value.usage.summary.unit, "amount");
    assert.equal(mistralUsage.value.usage.summary.currency, "USD");
    assert.equal(mistralUsage.value.usage.summary.limit, 20);
    assert.equal(mistralUsage.value.usage.summary.remainingPercent, 90);
    assert.equal(mistralUsage.value.usage.plan, "Mistral Pro");
    const mistralRejected = await handler("auth/api-key/set", { vendor: "mistral", apiKey: "mistral-bad" });
    assert.equal(mistralRejected.value.verified, false, "a rejected Mistral key must not verify");

    // Merged Google / Antigravity accepts agy's NESTED token document and reports both windows,
    // and also accepts Gemini CLI oauth_creds.json and legacy "antigravity" / "gemini" aliases.
    const agySet = await handler("auth/token/set", {
        vendor: "google",
        kind: "oauth",
        token: JSON.stringify({
            token: { access_token: "agy-access", refresh_token: "agy-refresh", expiry: "2099-01-01T00:00:00Z" },
            auth_method: "consumer"
        })
    });
    assert.equal(agySet.value.verified, true, "the nested agy token document verifies under unified google vendor");
    const agyUsage = await handler("usage", { vendor: "google" });
    assert.equal(agyUsage.value.usage.summary.remainingPercent, 80);
    assert.equal(agyUsage.value.usage.limits[0].remainingPercent, 50);
    const aliasUsage = await handler("usage", { vendor: "antigravity" });
    assert.equal(aliasUsage.value.vendor, "google", "legacy antigravity vendor id resolves to unified google");
    const agyStatus = await handler("auth/status");
    assert.equal(agyStatus.value.vendors.google.configured, true);
    const agyKey = await handler("auth/api-key/get", { vendor: "google" });
    assert.equal(agyKey.ok, false, "an OAuth vendor never exposes an API key");

    // Gemini CLI format via unified google vendor.
    const geminiSavedFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        const url = String(input);
        if (url === "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist") {
            return json({ currentTier: { id: "standard-tier" }, cloudaicompanionProject: "proj-1" });
        }
        if (url === "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota") {
            return json({ buckets: [{ modelId: "gemini-2.5-pro", remainingFraction: 0.9, resetTime: "2099-01-01T00:00:00Z" }] });
        }
        throw new Error(`unexpected Gemini CLI fixture URL: ${url}`);
    };
    const geminiSet = await handler("auth/token/set", {
        vendor: "gemini",
        kind: "oauth",
        token: JSON.stringify({
            access_token: "gem-access",
            refresh_token: "gem-refresh",
            expiry_date: Date.now() + 3_600_000,
            project_id: "proj-1"
        })
    });
    assert.equal(geminiSet.value.verified, true, "Gemini CLI oauth_creds JSON verifies under unified google vendor");
    const gemUsage = await handler("usage", { vendor: "google", force: true });
    assert.equal(gemUsage.value.usage.limits[0].remainingPercent, 90);
    globalThis.fetch = geminiSavedFetch;

    // models/list, models/save, models/reset attach live `verified` status per vendor/group.
    store.set(vendorCredentialName("mistral"), JSON.stringify({
        version: 1,
        kind: "api-key",
        secret: "mistral-good",
        source: "manual",
        verifiedFingerprint: fingerprintCredential({ kind: "api-key", secret: "mistral-good" })
    }));
    store.set(vendorCredentialName("protocom"), JSON.stringify({
        version: 1,
        kind: "api-key-groups",
        secret: { aggregate: "agg-key", codex: "codex-key" },
        source: "manual",
        groupStates: {
            aggregate: {
                configured: true,
                verified: true,
                verifiedFingerprint: fingerprintCredential({ kind: "api-key", secret: "agg-key" })
            },
            codex: {
                configured: true,
                verified: false
            }
        }
    }));
    const modelRuntimeStub = {
        listModelSettings: () => [
            { provider: "mistral-subscription", vendorId: "mistral", groupKey: "mistral" },
            { provider: "codex-subscription", vendorId: "chatgpt", groupKey: "codex" },
            { provider: "protocom-aggregate", vendorId: "protocom", groupKey: "aggregate" },
            { provider: "protocom-codex", vendorId: "protocom", groupKey: "codex" }
        ],
        saveModelSettings: async () => ({ provider: "mistral-subscription", vendorId: "mistral", groupKey: "mistral" }),
        resetModelSettings: async () => ({ provider: "protocom-codex", vendorId: "protocom", groupKey: "codex" })
    };
    const modelHandler = createHandler(ctx, scope, modelRuntimeStub);
    const listedModels = await modelHandler("models/list", {});
    assert.equal(listedModels.ok, true);
    assert.deepEqual(
        listedModels.value.providers.map((entry) => [entry.provider, entry.verified]),
        [
            ["mistral-subscription", true],
            ["codex-subscription", false],
            ["protocom-aggregate", true],
            ["protocom-codex", false]
        ],
        "models/list must attach accurate per-vendor and per-group verified flags"
    );
    const savedModel = await modelHandler("models/save", { provider: "mistral-subscription" });
    assert.equal(savedModel.value.provider.verified, true);
    const resetModel = await modelHandler("models/reset", { provider: "protocom-codex" });
    assert.equal(resetModel.value.provider.verified, false);

    // The provider runtime asks for a token per request; a stale manual record
    // is refreshed once and persisted, a fresh one is reused untouched, and an
    // official CLI file is never rewritten.
    const chatgpt = SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "chatgpt");
    const written = [];
    const fresh = await ensureFreshOAuth(chatgpt, {
        kind: "oauth", source: "manual",
        secret: { access: "codex-access", refresh: "old-refresh", expires: Date.now() + 3_600_000 }
    }, { writeCredential: (record) => written.push(record) });
    assert.equal(fresh.access, "codex-access");
    assert.equal(written.length, 0, "a fresh token is not refreshed");
    const stale = await ensureFreshOAuth(chatgpt, {
        kind: "oauth", source: "manual",
        secret: { access: "old-codex-access", refresh: "old-refresh", expires: Date.now() - 1000 }
    }, { writeCredential: (record) => written.push(record) });
    assert.equal(stale.access, "new-codex-access");
    assert.equal(written.length, 1, "a stale manual token is refreshed and persisted");
    assert.equal(written[0].secret.expires > Date.now(), true);
    await assert.rejects(
        () => ensureFreshOAuth(chatgpt, {
            kind: "oauth", source: "cli", path: "/fixture/auth.json",
            secret: { access: "old-codex-access", refresh: "old-refresh", expires: Date.now() - 1000 }
        }, { writeCredential: () => {} }),
        /重新运行/,
        "an official CLI credential must be re-logged in, never rewritten"
    );
}

// D. Kimi device flow: complete pending DTO, slow_down backoff, and cancel race.
{
    await handler("auth/logout", { vendor: "kimi" });
    let releaseToken;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url === "https://api.kimi.com/coding/v1/usages") {
            if (init.headers?.authorization !== "Bearer new-access") return json({ error: "unauthorized" }, 401);
            return json({ usages: { limit_5h: { used_ratio: 0.2 }, limit_7d: { used_ratio: 0.4 } }, limits: [] });
        }
        if (url === "https://auth.kimi.com/api/oauth/device_authorization") {
            return json({
                device_code: "device-secret",
                user_code: "ABCD",
                verification_uri_complete: "https://www.kimi.com/code/device?code=ABCD",
                expires_in: 60,
                interval: 1
            });
        }
        if (url === "https://auth.kimi.com/api/oauth/token") {
            if (!releaseToken) {
                releaseToken = { phase: "pending" };
                return json({ error: "authorization_pending" }, 400);
            }
            if (releaseToken.phase === "pending") {
                releaseToken.phase = "slow";
                return json({ error: "slow_down" }, 400);
            }
            if (releaseToken.phase === "slow") {
                releaseToken.phase = "wait";
                return new Promise((resolve) => {
                    releaseToken.resolve = () => resolve(json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));
                });
            }
            return json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
        }
        throw new Error(`unexpected device fixture URL: ${url}`);
    };

    const started = await handler("auth/login/start", { vendor: "kimi" });
    const id = started.value.id;
    const pending = await handler("auth/login/poll", { vendor: "kimi", id });
    assert.equal(pending.value.phase, "waiting_device");
    assert.equal(pending.value.vendor, "kimi");
    assert.equal(pending.value.deviceCode.userCode, "ABCD");
    const slowed = await handler("auth/login/poll", { vendor: "kimi", id });
    assert.equal(slowed.value.phase, "waiting_device");
    assert.equal(slowed.value.intervalSeconds, 6, "slow_down increases the client interval");
    assert.equal(slowed.value.deviceCode.userCode, "ABCD");

    const inFlight = handler("auth/login/poll", { vendor: "kimi", id });
    await tick();
    const cancelled = await handler("auth/login/cancel", { vendor: "kimi", id });
    assert.equal(cancelled.value.phase, "cancelled");
    releaseToken.resolve();
    const completed = await inFlight;
    assert.equal(completed.value.phase, "cancelled", "a late token response cannot win over cancel");
    const status = await handler("auth/status");
    assert.equal(status.value.vendors.kimi.configured, false, "cancelled login must not store OAuth credentials");

    const successStart = await handler("auth/login/start", { vendor: "kimi" });
    const succeeded = await handler("auth/login/poll", { vendor: "kimi", id: successStart.value.id });
    assert.equal(succeeded.value.phase, "authenticated");
    const validated = await handler("auth/validate", { vendor: "kimi" });
    assert.equal(validated.value.verified, true, "device OAuth must pass a real usage validation");
    const expired = await handler("auth/login/poll", { vendor: "kimi", id: "missing-flow" });
    assert.equal(expired.value.phase, "expired");
}

// E2. Mistral PKCE browser login flow & automatic runtime setup.
{
    const runtimeCalls = [];
    const mockRuntime = {
        async sync() { runtimeCalls.push("sync"); },
        async completeAuthentication(vendorId) { runtimeCalls.push(`complete:${vendorId}`); }
    };
    const mistralHandler = createHandler(ctx, scope, mockRuntime);
    let pollStep = 0;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url === "https://console.mistral.ai/api/vibe/sign-in") {
            const body = JSON.parse(init.body);
            assert.equal(body.code_challenge_method, "S256");
            assert.ok(typeof body.code_challenge === "string" && body.code_challenge.length > 20);
            return json({
                process_id: "proc-1",
                sign_in_url: "https://console.mistral.ai/codestral/cli/authenticate?id=proc-1",
                poll_url: "https://console.mistral.ai/api/vibe/sign-in/proc-1/poll",
                expires_at: new Date(Date.now() + 300_000).toISOString()
            });
        }
        if (url === "https://console.mistral.ai/api/vibe/sign-in/proc-1/poll") {
            pollStep += 1;
            if (pollStep === 1) return json({ status: "pending" });
            return json({ status: "completed", exchange_token: "ex-tok-1" });
        }
        if (url === "https://console.mistral.ai/api/vibe/sign-in/proc-1/exchange") {
            const body = JSON.parse(init.body);
            assert.equal(body.exchange_token, "ex-tok-1");
            assert.ok(typeof body.code_verifier === "string" && body.code_verifier.length > 20);
            return json({ api_key: "mistral-vibe-pkce-key-1234567890" });
        }
        if (url === "https://api.mistral.ai/v1/billing/budget") {
            assert.equal(init.headers?.authorization, "Bearer mistral-vibe-pkce-key-1234567890");
            return json({
                vibe_budget: { usage_percentage: 5, initial_budget: 300, currency: "USD", reset_at: "2027-01-01T00:00:00Z" }
            });
        }
        if (url === "https://api.mistral.ai/v1/billing/subscription") {
            return json({ plan_name: "INDIVIDUAL" });
        }
        throw new Error(`unexpected Mistral PKCE fixture URL: ${url}`);
    };

    const started = await mistralHandler("auth/login/start", { vendor: "mistral" });
    assert.equal(started.ok, true);
    assert.equal(started.value.phase, "waiting_browser");
    assert.equal(started.value.vendor, "mistral");
    assert.ok(started.value.deviceCode.verificationUri.startsWith("https://console.mistral.ai/"));
    assert.equal("signInUrl" in started.value, false, "login DTO matches Kimi deviceCode.verificationUri contract");

    const pending = await mistralHandler("auth/login/poll", { vendor: "mistral", id: started.value.id });
    assert.equal(pending.value.phase, "waiting_browser");

    const done = await mistralHandler("auth/login/poll", { vendor: "mistral", id: started.value.id });
    assert.equal(done.value.phase, "authenticated");
    assert.deepEqual(runtimeCalls, ["sync", "complete:mistral"]);
    const mistralStatus = await mistralHandler("auth/status");
    assert.equal(mistralStatus.value.vendors.mistral.verified, true);
    assert.equal(mistralStatus.value.vendors.mistral.plan, "INDIVIDUAL");

    const cancelStart = await mistralHandler("auth/login/start", { vendor: "mistral" });
    const cancelled = await mistralHandler("auth/login/cancel", { vendor: "mistral", id: cancelStart.value.id });
    assert.equal(cancelled.value.phase, "cancelled");

    // Regression: HTTP 500 JSON from /v1/billing/budget must throw UPSTREAM and preserve cached VIBE entitlement (H1).
    clearMistralEntitlementCache();
    const mistralVendor = SUBSCRIPTION_VENDORS.find((vendor) => vendor.id === "mistral");
    recordMistralBudget("sk-mistral-h1-guard", {
        vibe_budget: { usage_percentage: 5, initial_budget: 300, currency: "USD" }
    }, 200);
    globalThis.fetch = async (input) => {
        if (String(input) === "https://api.mistral.ai/v1/billing/budget") {
            return json({ error: "temporary outage" }, 500);
        }
        throw new Error(`unexpected URL in H1 regression: ${input}`);
    };
    await assert.rejects(
        () => fetchSubscriptionUsage(mistralVendor, { kind: "api-key", secret: "sk-mistral-h1-guard" }),
        (err) => err?.code === "UPSTREAM"
    );
    const preserved = await resolveMistralEntitlement("sk-mistral-h1-guard");
    assert.equal(preserved.state, ENTITLEMENT.VIBE);
}

rmSync(root, { recursive: true, force: true });
console.log("subscription authentication and usage checks passed");
