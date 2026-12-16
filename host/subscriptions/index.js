import {
    SUBSCRIPTION_VENDORS,
    requireSubscriptionVendor,
    vendorAllowsAutoModelSetup,
    vendorSupports
} from "./catalog.js";
import {
    credentialFromInput,
    credentialIsExpired,
    deleteApiConfig,
    linkVendorCli,
    markGroupVerification,
    markVendorVerification,
    readApiKeyCredential,
    resolveVendorCredential,
    saveApiConfig,
    saveGroupCredential,
    saveManualCredential,
    clearVendorCredential,
    vendorAuthStatus,
    readLastVerifiedVendor,
    withVendorLock,
    writeVendorCredential
} from "./credentials.js";
import { fetchSubscriptionUsage } from "./usage.js";
import { startKimiLogin, pollKimiLogin, cancelKimiLogin } from "./kimi-oauth.js";
import { startMistralLogin, pollMistralLogin, cancelMistralLogin } from "./mistral-signin.js";

const USAGE_CACHE_TTL_MS = 30_000;
const MAX_USAGE_CACHE_ENTRIES = 24;

export const ok = (value) => ({ ok: true, value });
export const badRequest = (message) => ({
    ok: false,
    error: { code: "bad-request", message, details: { issues: [] } }
});

function safeError(error) {
    const message = String(error?.message ?? error ?? "订阅认证失败");
    if (/bearer\s+\S+|cookie\s*:|sk-[a-z0-9_-]{8,}|access[_-]?token/iu.test(message)) {
        return "订阅认证失败，请检查凭据后重试";
    }
    return message.slice(0, 300);
}

async function validateResolved(scope, vendor, resolved, { group, runtime, force } = {}) {
    if (resolved === undefined) {
        return { configured: false, authenticated: false, verified: false, vendor: vendor.id };
    }
    if (resolved.needsReconnect === true || resolved.kind === "legacy") {
        throw new Error(`${vendor.name} 旧版凭据需要重新认证`);
    }
    if (vendor.id === "protocom") {
        const secret = resolved.kind === "api-key-groups"
            ? resolved.secret?.[group]
            : group === "aggregate" && resolved.kind === "api-key" ? resolved.secret : undefined;
        if (typeof secret !== "string" || secret.length === 0) {
            throw new Error(`Protocom 分组 ${group ?? "未指定"} 尚未配置 API Key`);
        }
        try {
            const usage = await runtime.fetchUsage(vendor.id, group, force);
            await markGroupVerification(scope, vendor, group, secret, {
                success: true,
                plan: usage.plan,
                accountName: usage.accountName,
                verification: usage.verification
            });
            return { configured: true, authenticated: true, verified: true, vendor: vendor.id, group, usage };
        } catch (error) {
            await markGroupVerification(scope, vendor, group, secret, { success: false, error: safeError(error) });
            throw error;
        }
    }
    try {
        if (resolved.source === "cli" && credentialIsExpired(resolved)) {
            throw new Error(`${vendor.name} CLI 凭据已过期，请重新运行 ${vendor.cli?.command ?? "官方登录"}`);
        }
        let verifiedRecord = resolved;
        const usage = ["opencode-go", "commandcode"].includes(vendor.id)
            ? await runtime.fetchUsage(vendor.id, group, force)
            : await fetchSubscriptionUsage(vendor, resolved, {
                writeCredential: (record) => {
                    verifiedRecord = record;
                    return writeVendorCredential(scope, vendor, record);
                }
            });
        await markVendorVerification(scope, vendor, verifiedRecord, {
            success: true,
            plan: usage.plan,
            verification: usage.verification
        });
        return {
            configured: true,
            authenticated: true,
            verified: true,
            vendor: vendor.id,
            usage
        };
    } catch (error) {
        await markVendorVerification(scope, vendor, resolved, {
            success: false,
            error: safeError(error)
        });
        throw error;
    }
}

const validationInFlight = new Map();

async function validateCurrent(scope, vendor, group, runtime, force) {
    const key = `${vendor.id}:${group ?? ""}`;
    const existing = validationInFlight.get(key);
    if (existing !== undefined) return existing;
    const pending = withVendorLock(vendor, async () => {
        const resolved = await resolveVendorCredential(scope, vendor);
        return validateResolved(scope, vendor, resolved, { group, runtime, force });
    });
    validationInFlight.set(key, pending);
    try {
        return await pending;
    } finally {
        if (validationInFlight.get(key) === pending) validationInFlight.delete(key);
    }
}

async function saveAndValidate(scope, vendor, credential, group, runtime) {
    return withVendorLock(vendor, async () => {
        if (group !== undefined) await saveGroupCredential(scope, vendor, group, credential);
        else await saveManualCredential(scope, vendor, credential);
        await runtime?.sync();
        try {
            await validateResolved(scope, vendor, await resolveVendorCredential(scope, vendor), { group, runtime });
        } catch {
            // The credential remains saved with a sanitized verification error.
        }
        return vendorAuthStatus(scope, vendor);
    });
}

async function linkAndValidate(scope, vendor, runtime) {
    return withVendorLock(vendor, async () => {
        await linkVendorCli(scope, vendor);
        await runtime?.sync();
        try {
            await validateResolved(scope, vendor, await resolveVendorCredential(scope, vendor), { runtime });
        } catch {
            // Keep the CLI link so the user can repair the official login and retry.
        }
        return vendorAuthStatus(scope, vendor);
    });
}

async function validateAndReport(scope, vendor, group, runtime) {
    return withVendorLock(vendor, async () => {
        await runtime?.sync();
        try {
            await validateResolved(scope, vendor, await resolveVendorCredential(scope, vendor), { group, runtime });
        } catch {
            // Return the per-vendor state; the row displays the verification error.
        }
        return vendorAuthStatus(scope, vendor);
    });
}

async function automaticVendor(scope) {
    const recent = await readLastVerifiedVendor(scope);
    if (recent !== undefined) {
        const status = await vendorAuthStatus(scope, recent, { includeApiConfig: false });
        if (status.verified) return recent;
    }
    const statuses = await Promise.all(SUBSCRIPTION_VENDORS.map(async (vendor) => ({
        vendor,
        status: await vendorAuthStatus(scope, vendor, { includeApiConfig: false })
    })));
    return statuses.find((entry) => entry.status.verified && entry.status.verification !== "api")?.vendor
        ?? statuses.find((entry) => entry.status.verified)?.vendor
        ?? statuses.find((entry) => entry.status.configured && !entry.status.needsReconnect)?.vendor
        ?? SUBSCRIPTION_VENDORS[0];
}

function inputCredential(vendor, input) {
    if (input.kind !== undefined) return credentialFromInput(vendor, input.kind, input.token ?? input.apiKey);
    if (vendorSupports(vendor, "oauth")) return credentialFromInput(vendor, "oauth", input.token);
    if (vendorSupports(vendor, "session")) return credentialFromInput(vendor, "session", input.token);
    if (vendorSupports(vendor, "cookie")) return credentialFromInput(vendor, "cookie", input.token);
    if (vendorSupports(vendor, "api-key")) return credentialFromInput(vendor, "api-key", input.token ?? input.apiKey);
    throw new Error(`${vendor.name} 不支持手动凭据`);
}

async function preferredProtocomGroup(scope, vendor, runtime, requested) {
    if (vendor.groups?.some((entry) => entry.id === requested)) return requested;
    const recent = runtime?.currentGroup(vendor.id);
    if (vendor.groups?.some((entry) => entry.id === recent)) return recent;
    const status = await vendorAuthStatus(scope, vendor, { includeApiConfig: false });
    if (status.groups?.[status.group]?.configured) return status.group;
    return vendor.groups?.find((entry) => status.groups?.[entry.id]?.configured)?.id
        ?? vendor.groups?.[0]?.id;
}

export function createSubscriptionHandler(scope, runtime) {
    const usageCache = new Map();
    const pruneUsageCache = (now = Date.now()) => {
        for (const [key, entry] of usageCache) {
            if (now - entry.at >= USAGE_CACHE_TTL_MS) usageCache.delete(key);
        }
    };
    const invalidateUsage = (vendorId) => {
        for (const key of usageCache.keys()) {
            if (key.startsWith(`${vendorId}:`)) usageCache.delete(key);
        }
    };
    const readCachedUsage = async (vendor, group, force) => {
        const key = `${vendor.id}:${group ?? ""}`;
        const now = Date.now();
        if (!force) {
            const cached = usageCache.get(key);
            if (cached !== undefined) {
                if (now - cached.at < USAGE_CACHE_TTL_MS) return cached.value;
                usageCache.delete(key);
            }
        }
        const fresh = await validateCurrent(scope, vendor, group, runtime, force);
        if (fresh?.verified === true) {
            pruneUsageCache();
            if (usageCache.has(key)) usageCache.delete(key);
            usageCache.set(key, { value: fresh, at: Date.now() });
            while (usageCache.size > MAX_USAGE_CACHE_ENTRIES) {
                const oldest = usageCache.keys().next().value;
                if (oldest === undefined) break;
                usageCache.delete(oldest);
            }
        } else {
            usageCache.delete(key);
        }
        return fresh;
    };

    const handler = async (endpoint, payload) => {
        try {
            const input = payload !== null && typeof payload === "object" ? payload : {};
            if (endpoint === "usage") {
                const vendor = input.vendor === undefined
                    ? await automaticVendor(scope)
                    : requireSubscriptionVendor(input.vendor);
                const group = vendor.id === "protocom"
                    ? await preferredProtocomGroup(scope, vendor, runtime, input.group)
                    : undefined;
                const result = await readCachedUsage(vendor, group, input.force === true);
                return ok(result);
            }
            if (endpoint === "auth/status") {
                const entries = await Promise.all(SUBSCRIPTION_VENDORS.map(async (vendor) => [
                    vendor.id,
                    await vendorAuthStatus(scope, vendor)
                ]));
                return ok({ vendors: Object.fromEntries(entries) });
            }
            if (endpoint === "auth/api-key/set") {
                const vendor = requireSubscriptionVendor(input.vendor);
                if (!vendorSupports(vendor, "api-key")) throw new Error(`${vendor.name} 不支持订阅 API Key`);
                invalidateUsage(vendor.id);
                const status = await saveAndValidate(scope, vendor,
                    credentialFromInput(vendor, "api-key", input.apiKey), input.group, runtime);
                if (status.configured && vendorAllowsAutoModelSetup(vendor)) {
                    await runtime?.completeAuthentication(vendor.id, input.group);
                }
                return ok(status);
            }
            if (endpoint === "auth/api-key/get") {
                const vendor = requireSubscriptionVendor(input.vendor);
                return ok({
                    vendor: vendor.id,
                    group: input.group,
                    apiKey: await readApiKeyCredential(scope, vendor, input.group)
                });
            }
            if (endpoint === "auth/token/set") {
                const vendor = requireSubscriptionVendor(input.vendor);
                invalidateUsage(vendor.id);
                const status = await saveAndValidate(scope, vendor, inputCredential(vendor, input), undefined, runtime);
                if (status.configured && vendorAllowsAutoModelSetup(vendor)) {
                    await runtime?.completeAuthentication(vendor.id);
                }
                return ok(status);
            }
            if (endpoint === "auth/cli/import") {
                const vendor = requireSubscriptionVendor(input.vendor);
                if (vendor.cli === undefined) throw new Error(`${vendor.name} 不支持 CLI 导入`);
                invalidateUsage(vendor.id);
                const status = await linkAndValidate(scope, vendor, runtime);
                if (status.configured && vendorAllowsAutoModelSetup(vendor)) {
                    await runtime?.completeAuthentication(vendor.id);
                }
                return ok(status);
            }
            if (endpoint === "auth/validate") {
                const vendor = requireSubscriptionVendor(input.vendor);
                invalidateUsage(vendor.id);
                const status = await validateAndReport(scope, vendor, input.group, runtime);
                if (status.configured && vendorAllowsAutoModelSetup(vendor)) {
                    await runtime?.completeAuthentication(vendor.id, input.group);
                }
                return ok(status);
            }
            if (endpoint === "auth/api-config/set") {
                const vendor = requireSubscriptionVendor(input.vendor);
                return withVendorLock(vendor, async () => ok({
                    apiConfig: await saveApiConfig(scope, vendor, input),
                    status: await vendorAuthStatus(scope, vendor)
                }));
            }
            if (endpoint === "auth/api-config/delete") {
                const vendor = requireSubscriptionVendor(input.vendor);
                return withVendorLock(vendor, async () => {
                    await deleteApiConfig(scope, vendor);
                    return ok({ status: await vendorAuthStatus(scope, vendor) });
                });
            }
            if (endpoint === "auth/login/start") {
                const vendor = requireSubscriptionVendor(input.vendor);
                if (!vendorSupports(vendor, "device") || !["kimi", "mistral"].includes(vendor.id)) {
                    throw new Error(`${vendor.name} 不支持授权登录`);
                }
                return ok(vendor.id === "mistral" ? await startMistralLogin() : await startKimiLogin());
            }
            if (endpoint === "auth/login/poll") {
                const vendor = requireSubscriptionVendor(input.vendor);
                if (!["kimi", "mistral"].includes(vendor.id)) throw new Error(`${vendor.name} 不支持授权登录`);
                const polled = await withVendorLock(vendor, async () => (
                    vendor.id === "mistral"
                        ? await pollMistralLogin(scope, input.id)
                        : await pollKimiLogin(scope, input.id)
                ));
                if (polled?.phase === "authenticated") {
                    invalidateUsage(vendor.id);
                    await runtime?.sync();
                    try {
                        await validateCurrent(scope, vendor, undefined, runtime, true);
                    } catch {
                        // Exchanged credential remains valid even if usage probe lacks org billing permission.
                    }
                    if (vendorAllowsAutoModelSetup(vendor)) {
                        await runtime?.completeAuthentication(vendor.id);
                    }
                }
                return ok(polled);
            }
            if (endpoint === "auth/login/cancel") {
                const vendor = requireSubscriptionVendor(input.vendor);
                if (!["kimi", "mistral"].includes(vendor.id)) throw new Error(`${vendor.name} 不支持授权登录`);
                return ok(vendor.id === "mistral" ? cancelMistralLogin(input.id) : cancelKimiLogin(input.id));
            }
            if (endpoint === "auth/logout") {
                const vendor = requireSubscriptionVendor(input.vendor);
                invalidateUsage(vendor.id);
                return withVendorLock(vendor, async () => {
                    await clearVendorCredential(scope, vendor);
                    await runtime?.sync();
                    return ok({ configured: false, authenticated: false, verified: false, vendor: vendor.id });
                });
            }
            return badRequest("unknown subscription endpoint");
        } catch (error) {
            return badRequest(safeError(error));
        }
    };
    handler.dispose = () => {
        usageCache.clear();
    };
    return handler;
}

export const subscriptionHandlerTest = Object.freeze({
    automaticVendor,
    validateResolved,
    inputCredential,
    safeError
});
