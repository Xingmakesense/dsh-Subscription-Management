import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { optionalSubscriptionVendor, requireSubscriptionVendor, subscriptionVendor, vendorSupports } from "./catalog.js";
import { jwtExpiry } from "./usage/common.js";

export const SUBSCRIPTION_CREDENTIAL_PREFIX = "DSH_SUBSCRIPTION_CREDENTIAL";

let credentialModule;
async function credentialRefFor(name) {
    try {
        credentialModule ??= await import("@deepseek-ai/dsh-credentials");
        return credentialModule.credentialRef(name);
    } catch {
        return name;
    }
}

export class SubscriptionCredentialError extends Error {
    constructor(message, code = "AUTH") {
        super(message);
        this.name = "SubscriptionCredentialError";
        this.code = code;
    }
}

export function vendorCredentialName(vendor) {
    const resolved = requireSubscriptionVendor(typeof vendor === "string" ? vendor : vendor?.id);
    return `${SUBSCRIPTION_CREDENTIAL_PREFIX}_${resolved.id.toUpperCase()}`;
}

function apiConfigCredentialName(vendor) {
    return `${vendorCredentialName(vendor)}_API_CONFIG`;
}

function nonEmpty(value) {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function expiryMs(value) {
    if (Number.isFinite(value)) return value > 10_000_000_000 ? value : value * 1000;
    if (typeof value === "string" && value.length > 0) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return expiryMs(numeric);
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
}

function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value !== null && typeof value === "object") {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

export function fingerprintCredential(record) {
    if (record === undefined || record === null) return undefined;
    return createHash("sha256").update(stableJson({ kind: record.kind, secret: record.secret })).digest("hex");
}

function oauthSecret({ access, refresh, expires, ...rest }) {
    const token = nonEmpty(access);
    if (token === undefined) throw new SubscriptionCredentialError("OAuth access token 缺失");
    return {
        access: token,
        ...(nonEmpty(refresh) ? { refresh: refresh.trim() } : {}),
        ...(expiryMs(expires) !== undefined ? { expires: expiryMs(expires) } : {}),
        ...rest
    };
}

export function normalizeStoredRecord(vendor, value) {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value === "string" && !value.trimStart().startsWith("{")) {
        if (vendorSupports(vendor, "api-key")) {
            return { version: 1, kind: "api-key", secret: value, source: "manual" };
        }
        return { version: 1, kind: "legacy", secret: value, source: "manual", needsReconnect: true };
    }
    let parsed;
    try {
        parsed = typeof value === "string" ? JSON.parse(value) : value;
    } catch {
        return { version: 1, kind: "legacy", secret: String(value), source: "manual", needsReconnect: true };
    }
    if (parsed?.type === "api_key" && nonEmpty(parsed.key) !== undefined) {
        return { version: 1, kind: "api-key", secret: parsed.key.trim(), source: "manual" };
    }
    if (parsed?.type === "oauth" && nonEmpty(parsed.access) !== undefined) {
        return {
            version: 1,
            kind: "oauth",
            secret: oauthSecret({
                access: parsed.access,
                refresh: parsed.refresh,
                expires: parsed.expires
            }),
            source: "manual"
        };
    }
    if (parsed?.kind === "cli-link" && nonEmpty(parsed.path) !== undefined) {
        return { ...parsed, version: 1, source: "cli" };
    }
    if (parsed?.version === 1 && ["api-key", "api-key-groups", "oauth", "session", "cookie", "api-config"].includes(parsed.kind)) {
        return { ...parsed, source: parsed.source === "cli" ? "cli" : "manual" };
    }
    return { version: 1, kind: "legacy", secret: String(value), source: "manual", needsReconnect: true };
}

const LEGACY_GOOGLE_CREDENTIAL_NAMES = Object.freeze([
    `${SUBSCRIPTION_CREDENTIAL_PREFIX}_ANTIGRAVITY`,
    `${SUBSCRIPTION_CREDENTIAL_PREFIX}_GEMINI`
]);

async function readStoredRecord(scope, vendor) {
    const ref = await credentialRefFor(vendorCredentialName(vendor));
    const hit = await scope.credentials.resolve(ref);
    if (hit?.value !== undefined && hit.value !== "") {
        return normalizeStoredRecord(vendor, hit.value);
    }
    if (vendor?.id === "google") {
        for (const legacyName of LEGACY_GOOGLE_CREDENTIAL_NAMES) {
            const legacyRef = await credentialRefFor(legacyName);
            const legacyHit = await scope.credentials.resolve(legacyRef);
            if (legacyHit?.value !== undefined && legacyHit.value !== "") {
                return normalizeStoredRecord(vendor, legacyHit.value);
            }
        }
    }
    return undefined;
}

async function writeStoredRecord(scope, vendor, record) {
    const ref = await credentialRefFor(vendorCredentialName(vendor));
    await scope.credentials.set(ref, JSON.stringify(record));
}

export async function writeVendorCredential(scope, vendor, record) {
    requireSubscriptionVendor(vendor.id);
    const stored = { ...record, version: 1 };
    if (stored.kind !== "cli-link") stored.fingerprint = fingerprintCredential(stored);
    await writeStoredRecord(scope, vendor, stored);
    return stored;
}

export async function clearVendorCredential(scope, vendor) {
    const ref = await credentialRefFor(vendorCredentialName(vendor));
    await scope.credentials.unset(ref);
    if (vendor?.id === "google") {
        for (const legacyName of LEGACY_GOOGLE_CREDENTIAL_NAMES) {
            const legacyRef = await credentialRefFor(legacyName);
            await scope.credentials.unset(legacyRef);
        }
    }
    await clearLastVerifiedVendor(scope, vendor);
}

const ACTIVE_VENDOR_REF = "DSH_SUBSCRIPTION_MANAGEMENT_ACTIVE_VENDOR";

export async function readLastVerifiedVendor(scope) {
    const ref = await credentialRefFor(ACTIVE_VENDOR_REF);
    const hit = await scope.credentials.resolve(ref);
    return optionalSubscriptionVendor(hit?.value);
}

async function writeLastVerifiedVendor(scope, vendor) {
    const active = await readLastVerifiedVendor(scope);
    if (active?.id === vendor.id) return;
    const ref = await credentialRefFor(ACTIVE_VENDOR_REF);
    await scope.credentials.set(ref, vendor.id);
}

async function clearLastVerifiedVendor(scope, vendor) {
    const active = await readLastVerifiedVendor(scope);
    if (active?.id !== vendor.id) return;
    const ref = await credentialRefFor(ACTIVE_VENDOR_REF);
    await scope.credentials.unset(ref);
}

export function cliCredentialCandidates(vendor, env = process.env, home = homedir()) {
    const kind = vendor?.cli?.kind;
    switch (kind) {
        case "codex": {
            const candidates = [];
            if (nonEmpty(env.CODEX_HOME)) candidates.push(join(env.CODEX_HOME, "auth.json"));
            candidates.push(join(home, ".config", "codex", "auth.json"), join(home, ".codex", "auth.json"));
            return candidates;
        }
        case "claude":
            return nonEmpty(env.CLAUDE_CONFIG_DIR)
                ? [join(env.CLAUDE_CONFIG_DIR, ".credentials.json"), join(home, ".claude", ".credentials.json")]
                : [join(home, ".claude", ".credentials.json")];
        case "google":
            return [
                nonEmpty(env.ANTIGRAVITY_TOKEN_FILE)
                    ?? join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
                nonEmpty(env.GEMINI_OAUTH_CREDS_PATH) ?? join(home, ".gemini", "oauth_creds.json")
            ];
        case "gemini":
            return [nonEmpty(env.GEMINI_OAUTH_CREDS_PATH) ?? join(home, ".gemini", "oauth_creds.json")];
        case "kilo":
            return [nonEmpty(env.KILO_AUTH_FILE) ?? join(home, ".local", "share", "kilo", "auth.json")];
        case "kiro":
            return [nonEmpty(env.KIRO_AUTH_TOKEN_FILE) ?? join(home, ".aws", "sso", "cache", "kiro-auth-token.json")];
        case "antigravity":
            // agy keeps its consumer OAuth document here. On Windows the live
            // credential normally lives in Credential Manager ("gemini:antigravity"),
            // which this plugin never reads; paste that JSON instead.
            return [nonEmpty(env.ANTIGRAVITY_TOKEN_FILE)
                ?? join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")];
        default:
            return [];
    }
}

export function parseCliCredential(vendor, document, path = "") {
    const kind = vendor?.cli?.kind;
    if (document === null || typeof document !== "object") {
        throw new SubscriptionCredentialError(`${vendor?.name ?? "厂商"} CLI 凭据格式无效`);
    }
    if (kind === "codex") {
        const tokens = document.tokens;
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: tokens?.access_token,
                refresh: tokens?.refresh_token,
                expires: jwtExpiry(tokens?.access_token),
                accountId: nonEmpty(tokens?.account_id)
            })
        };
    }
    if (kind === "claude") {
        const oauth = document.claudeAiOauth;
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: oauth?.accessToken,
                refresh: oauth?.refreshToken,
                expires: oauth?.expiresAt,
                scopes: Array.isArray(oauth?.scopes) ? oauth.scopes : undefined,
                subscriptionType: nonEmpty(oauth?.subscriptionType)
            })
        };
    }
    if (kind === "google") {
        const nested = document.token;
        const hasNestedToken = nested !== null && typeof nested === "object" && !Array.isArray(nested);
        const source = hasNestedToken ? nested : document;
        const isGemini = !hasNestedToken
            && !nonEmpty(document.auth_method)
            && (source.expiry_date !== undefined
                || nonEmpty(document.project_id) !== undefined
                || nonEmpty(document.cloudaicompanionProject) !== undefined
                || path.endsWith("oauth_creds.json"));
        const channel = isGemini ? "gemini" : "antigravity";
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: source.access_token ?? source.accessToken,
                refresh: source.refresh_token ?? source.refreshToken ?? document.refresh_token,
                expires: source.expiry_date ?? source.expiry ?? source.expiresAt ?? document.expiry,
                ...(nonEmpty(document.auth_method) ? { authMethod: nonEmpty(document.auth_method) } : {}),
                ...(nonEmpty(document.project_id ?? document.cloudaicompanionProject)
                    ? { projectId: nonEmpty(document.project_id ?? document.cloudaicompanionProject) }
                    : {}),
                channel
            })
        };
    }
        if (kind === "gemini") {
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: document.access_token,
                refresh: document.refresh_token,
                expires: document.expiry_date,
                projectId: nonEmpty(document.project_id ?? document.cloudaicompanionProject)
            })
        };
    }
    if (kind === "kilo") {
        const token = nonEmpty(document.kilo?.access ?? document.access);
        if (token === undefined) throw new SubscriptionCredentialError("Kilo CLI 会话缺少 kilo.access");
        return { version: 1, kind: "api-key", secret: token, source: "cli", path };
    }
    if (kind === "kiro") {
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: document.accessToken,
                refresh: document.refreshToken,
                expires: document.expiresAt,
                profileArn: nonEmpty(document.profileArn),
                authMethod: nonEmpty(document.authMethod)
            })
        };
    }
    if (kind === "antigravity") {
        // agy >= 1.1.15 writes {"token":{access_token,token_type,refresh_token,expiry},"auth_method":"consumer"};
        // older/third-party writers use a flat document. Reading the nested
        // object as a string produced "Bearer [object Object]" in the wild.
        const nested = document.token;
        const source = nested !== null && typeof nested === "object" && !Array.isArray(nested) ? nested : document;
        return {
            version: 1,
            kind: "oauth",
            source: "cli",
            path,
            secret: oauthSecret({
                access: source.access_token ?? source.accessToken,
                refresh: source.refresh_token ?? source.refreshToken ?? document.refresh_token,
                expires: source.expiry ?? source.expiresAt ?? document.expiry,
                authMethod: nonEmpty(document.auth_method)
            })
        };
    }
    throw new SubscriptionCredentialError(`${vendor?.name ?? "厂商"} 不支持 CLI 导入`, "UNSUPPORTED");
}

const cliFileCache = new Map();
const MAX_CLI_FILE_CACHE = 16;

function cloneCliRecord(record) {
    return {
        ...record,
        secret: record.secret !== null && typeof record.secret === "object"
            ? { ...record.secret }
            : record.secret
    };
}

function readCliCredential(vendor, path) {
    try {
        const stat = statSync(path);
        const cacheKey = `${vendor.id}\0${path}`;
        const cached = cliFileCache.get(cacheKey);
        if (cached !== undefined
            && cached.mtimeMs === stat.mtimeMs
            && cached.ctimeMs === stat.ctimeMs
            && cached.size === stat.size
            && cached.ino === stat.ino) {
            return cloneCliRecord(cached.record);
        }
        const record = parseCliCredential(vendor, JSON.parse(readFileSync(path, "utf8")), path);
        if (cliFileCache.has(cacheKey)) cliFileCache.delete(cacheKey);
        cliFileCache.set(cacheKey, {
            mtimeMs: stat.mtimeMs,
            ctimeMs: stat.ctimeMs,
            size: stat.size,
            ino: stat.ino,
            record
        });
        while (cliFileCache.size > MAX_CLI_FILE_CACHE) {
            const oldest = cliFileCache.keys().next().value;
            if (oldest === undefined) break;
            cliFileCache.delete(oldest);
        }
        return cloneCliRecord(record);
    } catch (error) {
        if (error instanceof SubscriptionCredentialError) throw error;
        throw new SubscriptionCredentialError(`${vendor.name} CLI 凭据不可读，请重新运行 ${vendor.cli?.command ?? "官方登录"}`);
    }
}

function resolveFromStored(vendor, stored) {
    if (stored === undefined) return undefined;
    if (stored.kind === "cli-link") {
        const resolved = readCliCredential(vendor, stored.path);
        return {
            ...resolved,
            verifiedFingerprint: stored.verifiedFingerprint,
            verifiedAt: stored.verifiedAt,
            plan: stored.plan,
            lastError: stored.lastError
        };
    }
    return stored;
}

export async function resolveVendorCredential(scope, vendor) {
    const stored = await readStoredRecord(scope, vendor);
    return resolveFromStored(vendor, stored);
}

export async function linkVendorCli(scope, vendor) {
    if (vendor?.cli === undefined) {
        throw new SubscriptionCredentialError(`${vendor?.name ?? "厂商"} 不支持 CLI 导入`, "UNSUPPORTED");
    }
    const candidates = cliCredentialCandidates(vendor);
    const path = candidates.find((candidate) => existsSync(candidate));
    if (path === undefined) {
        throw new SubscriptionCredentialError(`未找到 ${vendor.cli.label} 凭据，请先运行 ${vendor.cli.command}`);
    }
    readCliCredential(vendor, path);
    await writeVendorCredential(scope, vendor, { kind: "cli-link", source: "cli", path });
    return vendorAuthStatus(scope, vendor);
}

export async function saveManualCredential(scope, vendor, credential) {
    if (!vendorSupports(vendor, credential.kind) && !(vendor.id === "kimi" && credential.kind === "oauth")) {
        throw new SubscriptionCredentialError(`${vendor.name} 不支持 ${credential.kind} 认证`, "UNSUPPORTED");
    }
    await writeVendorCredential(scope, vendor, {
        kind: credential.kind,
        secret: credential.secret,
        source: "manual",
        label: nonEmpty(credential.label),
        endpoint: nonEmpty(credential.endpoint),
        region: nonEmpty(credential.region)
    });
    return vendorAuthStatus(scope, vendor);
}

function requireProtocomGroup(vendor, group) {
    if (vendor.id !== "protocom" || !vendor.groups?.some((entry) => entry.id === group)) {
        throw new SubscriptionCredentialError("未知 Protocom 分组", "UNSUPPORTED");
    }
    return group;
}

/** Save one Protocom group without replacing the other group keys. */
export async function saveGroupCredential(scope, vendor, group, credential) {
    requireProtocomGroup(vendor, group);
    if (credential.kind !== "api-key") {
        throw new SubscriptionCredentialError("Protocom 分组仅支持 API Key", "UNSUPPORTED");
    }
    const previous = await readStoredRecord(scope, vendor);
    const secrets = previous?.kind === "api-key-groups" && previous.secret !== null && typeof previous.secret === "object"
        ? { ...previous.secret }
        : previous?.kind === "api-key" && typeof previous.secret === "string"
            ? { aggregate: previous.secret }
            : {};
    secrets[group] = credential.secret;
    await writeVendorCredential(scope, vendor, {
        ...(previous?.kind === "api-key-groups" ? previous : {}),
        kind: "api-key-groups",
        secret: secrets,
        source: "manual",
        groupStates: {
            ...(previous?.kind === "api-key-groups" ? previous.groupStates : {}),
            [group]: { configured: true, verified: false }
        }
    });
    return vendorAuthStatus(scope, vendor);
}

/** Read a key only after the local user explicitly opens the credential card. */
export async function readApiKeyCredential(scope, vendor, group) {
    const resolved = await resolveVendorCredential(scope, vendor);
    if (resolved?.kind === "api-key") return resolved.secret;
    if (resolved?.kind === "api-key-groups") {
        requireProtocomGroup(vendor, group);
        const value = resolved.secret?.[group];
        if (typeof value === "string" && value.length > 0) return value;
    }
    throw new SubscriptionCredentialError(`${vendor.name} 没有可读取的 API Key`);
}

export function credentialFromInput(vendor, kind, input) {
    if (kind === "oauth") {
        let parsed = input;
        if (typeof input === "string") {
            const text = input.trim();
            if (text.length === 0) throw new SubscriptionCredentialError("OAuth 凭据不能为空");
            try {
                parsed = JSON.parse(text);
            } catch {
                if (vendor.id === "kiro") throw new SubscriptionCredentialError("Kiro 需要包含 profileArn 的 OAuth JSON");
                if ((vendor.id === "google" || vendor.id === "antigravity") && /^1\//u.test(text)) {
                    throw new SubscriptionCredentialError(
                        "Google / Antigravity 的裸 refresh token 无法单独使用；请粘贴完整 token JSON（含 access_token），或先用 agy / gemini 登录后导入文件");
                }
                parsed = { access_token: text };
            }
        }
        if (vendor.id === "chatgpt") {
            const tokens = parsed?.tokens ?? parsed;
            const secret = oauthSecret({
                access: tokens?.access_token,
                refresh: tokens?.refresh_token,
                expires: jwtExpiry(tokens?.access_token),
                accountId: nonEmpty(tokens?.account_id)
            });
            if (/^sk-/iu.test(secret.access)) {
                throw new SubscriptionCredentialError("ChatGPT 订阅需要 Codex OAuth，不能使用普通 OpenAI API Key");
            }
            return { kind: "oauth", secret };
        }
        if (vendor.id === "claude") {
            const oauth = parsed?.claudeAiOauth ?? parsed;
            return { kind: "oauth", secret: oauthSecret({
                access: oauth?.accessToken ?? oauth?.access_token,
                refresh: oauth?.refreshToken ?? oauth?.refresh_token,
                expires: oauth?.expiresAt ?? oauth?.expiry_date,
                scopes: Array.isArray(oauth?.scopes) ? oauth.scopes : undefined,
                subscriptionType: nonEmpty(oauth?.subscriptionType)
            }) };
        }
        if (vendor.id === "kiro") {
            return { kind: "oauth", secret: oauthSecret({
                access: parsed?.accessToken ?? parsed?.access_token,
                refresh: parsed?.refreshToken ?? parsed?.refresh_token,
                expires: parsed?.expiresAt ?? parsed?.expiry_date,
                profileArn: nonEmpty(parsed?.profileArn),
                authMethod: nonEmpty(parsed?.authMethod)
            }) };
        }
        if (vendor.id === "google") {
            const nested = parsed?.token;
            const hasNestedToken = nested !== null && typeof nested === "object" && !Array.isArray(nested);
            const source = hasNestedToken ? nested : parsed;
            const projectId = nonEmpty(parsed?.project_id ?? parsed?.cloudaicompanionProject);
            const authMethod = nonEmpty(parsed?.auth_method);
            const isGemini = !hasNestedToken
                && authMethod === undefined
                && (source?.expiry_date !== undefined || projectId !== undefined);
            return { kind: "oauth", secret: oauthSecret({
                access: source?.access_token ?? source?.accessToken,
                refresh: source?.refresh_token ?? source?.refreshToken ?? parsed?.refresh_token,
                expires: source?.expiry_date ?? source?.expiry ?? source?.expiresAt ?? parsed?.expiry,
                ...(authMethod ? { authMethod } : {}),
                ...(projectId ? { projectId } : {}),
                channel: isGemini ? "gemini" : "antigravity"
            }) };
        }
        if (vendor.id === "antigravity") {
            const nested = parsed?.token;
            const source = nested !== null && typeof nested === "object" && !Array.isArray(nested) ? nested : parsed;
            return { kind: "oauth", secret: oauthSecret({
                access: source?.access_token ?? source?.accessToken,
                refresh: source?.refresh_token ?? source?.refreshToken ?? parsed?.refresh_token,
                expires: source?.expiry ?? source?.expiresAt ?? parsed?.expiry,
                authMethod: nonEmpty(parsed?.auth_method)
            }) };
        }
        throw new SubscriptionCredentialError(`${vendor.name} 不支持手动 OAuth`, "UNSUPPORTED");
    }
    if (!["api-key", "session", "cookie"].includes(kind)) {
        throw new SubscriptionCredentialError("不支持的凭据类型", "UNSUPPORTED");
    }
    if (!vendorSupports(vendor, kind)) {
        throw new SubscriptionCredentialError(`${vendor.name} 不支持 ${kind} 认证`, "UNSUPPORTED");
    }
    const value = typeof input === "string" ? input.trim() : "";
    if (value.length === 0 || /[\r\n\0]/u.test(value)) {
        throw new SubscriptionCredentialError("凭据为空或包含非法换行");
    }
    if (kind !== "cookie" && !/^[\x21-\x7E]+$/u.test(value)) {
        throw new SubscriptionCredentialError("凭据只能包含可打印 ASCII 字符");
    }
    if (vendor.id === "devin" && !value.startsWith("devin-session-token$")) {
        throw new SubscriptionCredentialError("Devin 需要 devin-session-token$ 开头的会话 Token");
    }
    return { kind, secret: value };
}

export async function markVendorVerification(scope, vendor, resolved, { success, plan, error, verification }) {
    const stored = await readStoredRecord(scope, vendor);
    if (stored === undefined) return;
    const verified = success === true;
    const verifiedFingerprint = verified ? fingerprintCredential(resolved) : undefined;
    const nextPlan = verified ? nonEmpty(plan) : stored.plan;
    const nextVerification = verified ? nonEmpty(verification) ?? "subscription" : stored.verification;
    const nextError = verified ? undefined : nonEmpty(error) ?? "认证验证失败";
    const unchanged = stored.verifiedFingerprint === verifiedFingerprint
        && stored.plan === nextPlan
        && stored.verification === nextVerification
        && stored.lastError === nextError
        && (!verified || Number.isFinite(stored.verifiedAt));
    if (!unchanged) {
        const next = {
            ...stored,
            verifiedFingerprint,
            verifiedAt: verified ? Date.now() : undefined,
            plan: nextPlan,
            verification: nextVerification,
            lastError: nextError
        };
        await writeStoredRecord(scope, vendor, next);
    }
    if (verified) await writeLastVerifiedVendor(scope, vendor);
}

export async function markGroupVerification(scope, vendor, group, secret, { success, plan, accountName, error, verification }) {
    requireProtocomGroup(vendor, group);
    const stored = await readStoredRecord(scope, vendor);
    if (stored?.kind !== "api-key-groups") return;
    const fingerprint = fingerprintCredential({ kind: "api-key", secret });
    const previous = stored.groupStates?.[group] ?? {};
    const verified = success === true;
    const nextFingerprint = verified ? fingerprint : undefined;
    const nextPlan = verified ? nonEmpty(plan) : previous.plan;
    const nextAccountName = verified ? nonEmpty(accountName) : previous.accountName;
    const nextVerification = verified ? nonEmpty(verification) ?? "subscription" : previous.verification;
    const nextError = verified ? undefined : nonEmpty(error) ?? "认证验证失败";
    const nextRootPlan = verified ? nonEmpty(plan) : stored.plan;
    const unchanged = stored.lastGroup === group
        && stored.plan === nextRootPlan
        && previous.configured === true
        && previous.verified === verified
        && previous.verifiedFingerprint === nextFingerprint
        && previous.plan === nextPlan
        && previous.accountName === nextAccountName
        && previous.verification === nextVerification
        && previous.error === nextError
        && (!verified || Number.isFinite(previous.verifiedAt));
    if (!unchanged) {
        const state = {
            configured: true,
            verified,
            verifiedFingerprint: nextFingerprint,
            verifiedAt: verified ? Date.now() : undefined,
            plan: nextPlan,
            accountName: nextAccountName,
            verification: nextVerification,
            error: nextError
        };
        await writeStoredRecord(scope, vendor, {
            ...stored,
            lastGroup: group,
            plan: nextRootPlan,
            groupStates: { ...stored.groupStates, [group]: state }
        });
    }
    if (verified) await writeLastVerifiedVendor(scope, vendor);
}

function groupedAuthStatus(vendor, stored) {
    const groups = {};
    let verifiedCount = 0;
    for (const definition of vendor.groups ?? []) {
        const secret = stored.secret?.[definition.id];
        const configured = typeof secret === "string" && secret.length > 0;
        const state = stored.groupStates?.[definition.id] ?? {};
        const fingerprint = configured ? fingerprintCredential({ kind: "api-key", secret }) : undefined;
        const verified = configured && state.verifiedFingerprint === fingerprint;
        if (verified) verifiedCount += 1;
        groups[definition.id] = {
            configured,
            authenticated: verified,
            verified,
            plan: state.plan,
            accountName: state.accountName,
            verification: state.verification,
            verifiedAt: verified ? state.verifiedAt : undefined,
            error: state.error
        };
    }
    const configured = Object.values(groups).some((entry) => entry.configured);
    const verified = verifiedCount > 0;
    return {
        configured,
        authenticated: verified,
        verified,
        method: "api-key-groups",
        source: stored.source,
        group: stored.lastGroup,
        plan: stored.plan,
        groups
    };
}

export async function vendorAuthStatus(scope, vendor, { includeApiConfig = true } = {}) {
    const stored = await readStoredRecord(scope, vendor);
    if (stored === undefined) {
        return { configured: false, authenticated: false, verified: false };
    }
    if (stored.needsReconnect === true || stored.kind === "legacy") {
        return {
            configured: true,
            authenticated: false,
            verified: false,
            needsReconnect: true,
            error: "旧版凭据需要重新认证"
        };
    }
    if (stored.kind === "api-key-groups") return groupedAuthStatus(vendor, stored);
    let resolved;
    try {
        resolved = resolveFromStored(vendor, stored);
    } catch (error) {
        return {
            configured: true,
            authenticated: false,
            verified: false,
            source: stored.source,
            error: error.message
        };
    }
    const fingerprint = fingerprintCredential(resolved);
    const expired = credentialIsExpired(resolved);
    const verified = !expired && stored.verifiedFingerprint !== undefined && stored.verifiedFingerprint === fingerprint;
    const apiConfig = includeApiConfig ? await apiConfigStatus(scope, vendor) : undefined;
    return {
        configured: true,
        authenticated: verified,
        verified,
        method: resolved.kind,
        source: resolved.source,
        expiresAt: resolved.secret?.expires,
        expired,
        verifiedAt: verified ? stored.verifiedAt : undefined,
        plan: stored.plan,
        verification: stored.verification,
        error: expired ? "凭据已过期，请重新验证" : stored.lastError,
        apiConfigured: includeApiConfig && apiConfig !== undefined,
        apiConfig
    };
}

export async function apiConfigStatus(scope, vendor) {
    const ref = await credentialRefFor(apiConfigCredentialName(vendor));
    const hit = await scope.credentials.resolve(ref);
    if (hit?.value === undefined || hit.value === "") return undefined;
    try {
        const parsed = JSON.parse(hit.value);
        if (parsed?.kind !== "api-config") return undefined;
        return {
            label: nonEmpty(parsed.label),
            endpoint: nonEmpty(parsed.endpoint),
            configured: nonEmpty(parsed.secret?.apiKey) !== undefined || nonEmpty(parsed.endpoint) !== undefined
        };
    } catch {
        return undefined;
    }
}

export async function saveApiConfig(scope, vendor, input) {
    if (vendor.api !== "closed") {
        throw new SubscriptionCredentialError(`${vendor.name} 已提供官方 API 管理，无需此功能`, "UNSUPPORTED");
    }
    const label = nonEmpty(input?.label) ?? "";
    const endpoint = nonEmpty(input?.endpoint) ?? "";
    const apiKey = nonEmpty(input?.apiKey) ?? "";
    if (label.length === 0 && endpoint.length === 0 && apiKey.length === 0) {
        throw new SubscriptionCredentialError("API 名称、地址和 Key 不能全部为空");
    }
    if (endpoint.length > 0) {
        let url;
        try { url = new URL(endpoint); } catch { throw new SubscriptionCredentialError("API 地址无效"); }
        if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
            throw new SubscriptionCredentialError("API 地址必须是无用户信息的 HTTPS URL");
        }
    }
    const ref = await credentialRefFor(apiConfigCredentialName(vendor));
    let previous;
    try {
        const hit = await scope.credentials.resolve(ref);
        previous = hit?.value === undefined ? undefined : JSON.parse(hit.value);
    } catch {
        previous = undefined;
    }
    const retainedKey = apiKey.length > 0 ? apiKey : nonEmpty(previous?.secret?.apiKey) ?? "";
    await scope.credentials.set(ref, JSON.stringify({
        version: 1,
        kind: "api-config",
        label,
        endpoint,
        secret: { apiKey: retainedKey }
    }));
    return apiConfigStatus(scope, vendor);
}

export async function deleteApiConfig(scope, vendor) {
    const ref = await credentialRefFor(apiConfigCredentialName(vendor));
    await scope.credentials.unset(ref);
}

const vendorLocks = new Map();

/** Serialize save/refresh/validate/logout for one vendor. */
export function withVendorLock(vendor, operation) {
    const id = typeof vendor === "string" ? vendor : vendor.id;
    const previous = vendorLocks.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const tail = current.catch(() => undefined);
    vendorLocks.set(id, tail);
    tail.finally(() => {
        if (vendorLocks.get(id) === tail) vendorLocks.delete(id);
    });
    return current;
}

export function credentialIsExpired(record, now = Date.now(), leewayMs = 60_000) {
    const expires = record?.secret?.expires;
    return Number.isFinite(expires) && expires - leewayMs <= now;
}

export function parseSubscriptionCredential(value) {
    if (typeof value !== "string" || !value.trimStart().startsWith("{")) return undefined;
    const record = normalizeStoredRecord(subscriptionVendor("kimi"), value);
    if (record?.kind === "api-key") return { type: "api_key", key: record.secret };
    if (record?.kind === "oauth") {
        return {
            type: "oauth",
            access: record.secret.access,
            refresh: record.secret.refresh,
            expires: record.secret.expires
        };
    }
    return undefined;
}

export const credentialTest = Object.freeze({
    normalizeStoredRecord,
    parseCliCredential,
    credentialFromInput,
    cliCredentialCandidates,
    fingerprintCredential,
    credentialIsExpired,
    apiConfigCredentialName
});
