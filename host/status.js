import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function storageDir() {
    const base = process.env.DSH_PROFILE_DIR ?? join(homedir(), ".dsh", "profiles", process.env.DSH_PROFILE ?? "desktop");
    return join(base, ".dsh-subscription-management");
}

export function cachePath() {
    return join(storageDir(), "probes.json");
}

/**
 * Tiny diagnostic breadcrumb in the profile (`<profile>/.dsh-subscription-management/status.json`).
 *
 * @param {string} scope diagnostic producer (e.g. "plugin").
 * @param {Record<string, unknown>} patch fields to merge into that scope.
 */
const lastStatusSignatures = new Map();
const MAX_STATUS_SIGNATURES = 16;
let statusCachePath;
let statusCacheDoc;
let statusWriteSeq = 0;

function readPreviousStatus(path) {
    if (statusCachePath === path && statusCacheDoc !== undefined) return statusCacheDoc;
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8"));
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            statusCachePath = path;
            statusCacheDoc = parsed;
            return parsed;
        }
    } catch {
        // first write or unreadable breadcrumb
    }
    return {};
}

export function recordStatus(scope, patch) {
    let tmp;
    try {
        const dir = storageDir();
        const path = join(dir, "status.json");
        const signature = `${scope}:${path}:${JSON.stringify(patch)}`;
        if (lastStatusSignatures.get(scope) === signature) return;
        mkdirSync(dir, { recursive: true });
        const previous = readPreviousStatus(path);
        const at = Date.now();
        const nextDoc = {
            ...previous,
            ...patch,
            [scope]: { ...patch, at, pid: process.pid },
            at,
            pid: process.pid
        };
        const body = JSON.stringify(nextDoc);
        tmp = `${path}.${process.pid}.${++statusWriteSeq}.tmp`;
        writeFileSync(tmp, body, "utf8");
        renameSync(tmp, path);
        tmp = undefined;
        statusCachePath = path;
        statusCacheDoc = nextDoc;
        if (lastStatusSignatures.has(scope)) lastStatusSignatures.delete(scope);
        lastStatusSignatures.set(scope, signature);
        while (lastStatusSignatures.size > MAX_STATUS_SIGNATURES) {
            const oldest = lastStatusSignatures.keys().next().value;
            if (oldest === undefined) break;
            lastStatusSignatures.delete(oldest);
        }
    } catch {
        if (tmp !== undefined) {
            try { unlinkSync(tmp); } catch { /* ignore */ }
        }
        // diagnostics must never cost the plugin
    }
}

export function log(ctx, level, message) {
    const logger = ctx?.logger;
    const write = logger?.[level];
    if (typeof write === "function") {
        try {
            write.call(logger, `dsh-subscription-management: ${message}`);
            return;
        } catch {
            // fall through to silence
        }
    }
    if (level === "warn") console.warn(`dsh-subscription-management: ${message}`);
}
