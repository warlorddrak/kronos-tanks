export interface Tank {
    boss_name: string;
    guid: string;
    realm: string;
    name: string;
    class: string;
    avg_item_lvl: string;
    dmg_done: string;
    dmg_taken: string;
    dmg_absorbed: string;
    dps: string;
    deaths?: number;
}

export interface StoredBosskill {
    id: number;
    boss_name: string;
    raid: string;
    guild: string;
    realm: string;
    time: string;
    fight_length?: string;
    tanks: Tank[];
    error?: string;
}

export type DayBosskillResult = StoredBosskill;

export interface BosskillListItem {
    id: number;
    entry: number;
    bossname: string;
    raid: string;
    guildrealm: string;
    map: string;
    realm: string;
    realmid: string;
    mode: number;
    guild: string;
    hasDetail: number;
    time: string;
    length: number;
    sourceUrl?: string;
}

export const BOSS_KILLS_FILE = "bosskills.json";
export const BASE_URL = "https://bosskills.twinstar-wow.com";
export const DEFAULT_REALM = "KronosV";
export const DEFAULT_REALM_ID = "26";
export const DEFAULT_PAGES_TO_SCAN = 11; // page 0 to 10 inclusive
export const DEFAULT_CONCURRENCY = 1;
export const DEFAULT_REQUEST_DELAY_MS = 1000;
export const BROWSER_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0";
export const BROWSER_ACCEPT_LANGUAGE = "en-US,en;q=0.5";
export const MAX_REDIRECTS = 5;
export const IGNORED_RAIDS = new Set(["blackrock spire"]);

export function sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitteredDelayMs(delayMs: number): number {
    if (delayMs <= 0) return 0;
    return Math.round(delayMs * (0.8 + Math.random() * 0.5));
}

export function catalogPageUrl(realm: string, page: number): string {
    return page === 0
        ? `${BASE_URL}/${realm}/boss-kills`
        : `${BASE_URL}/${realm}/boss-kills?page=${page}`;
}

/**
 * Runs an async worker pool over items with staggered starts and jittered inter-request delays.
 * Aborts scheduling further work immediately if any invocation throws.
 */
async function runWithRateLimit<T>(
    items: T[],
    concurrency: number,
    delayMs: number,
    fn: (item: T, index: number) => Promise<void>
): Promise<void> {
    if (items.length === 0) return;
    const workerCount = Math.max(1, Math.min(concurrency, items.length));
    let currentIndex = 0;
    let fatalError: unknown = null;
    let hasFatalError = false;

    async function worker(workerIndex: number) {
        if (workerIndex > 0 && delayMs > 0) {
            await sleep(Math.round((delayMs / workerCount) * workerIndex));
        }
        while (!hasFatalError && currentIndex < items.length) {
            const idx = currentIndex++;
            try {
                await fn(items[idx], idx);
            } catch (err) {
                if (!hasFatalError) {
                    fatalError = err;
                    hasFatalError = true;
                }
                break;
            }
            if (!hasFatalError && currentIndex < items.length && delayMs > 0) {
                await sleep(jitteredDelayMs(delayMs));
            }
        }
    }

    const workers = Array.from({ length: workerCount }, (_, i) => worker(i));
    await Promise.all(workers);

    if (hasFatalError) {
        throw fatalError;
    }
}

const CLASS_NAME_TO_ID: Record<string, string> = {
    warrior: "1",
    paladin: "2",
    hunter: "3",
    rogue: "4",
    priest: "5",
    "death knight": "6",
    deathknight: "6",
    shaman: "7",
    mage: "8",
    warlock: "9",
    druid: "11",
};

export function decodeHtmlEntities(str: string): string {
    if (!str) return "";
    return str
        .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function stripTags(html: string): string {
    return decodeHtmlEntities(html.replace(/<[^>]*>/g, "")).trim();
}

export function isIgnoredRaid(raid: string | undefined | null): boolean {
    if (!raid) return false;
    const cleaned = decodeHtmlEntities(raid)
        .replace(/\s*\(\d+\)\s*$/, "")
        .trim()
        .toLowerCase();
    return IGNORED_RAIDS.has(cleaned);
}

export interface CloudflareChallengeDetails {
    url: string;
    status: number;
    cfMitigated?: string | null;
    cfRay?: string | null;
    server?: string | null;
    reason: string;
}

export class CloudflareChallengeError extends Error {
    readonly url: string;
    readonly status: number;
    readonly cfMitigated: string | null;
    readonly cfRay: string | null;
    readonly server: string | null;
    readonly reason: string;

    constructor(details: CloudflareChallengeDetails) {
        const meta: string[] = [];
        if (details.status) meta.push(`HTTP ${details.status}`);
        if (details.cfMitigated) meta.push(`cf-mitigated=${details.cfMitigated}`);
        if (details.cfRay) meta.push(`cf-ray=${details.cfRay}`);
        const suffix = meta.length > 0 ? ` [${meta.join(", ")}]` : "";
        super(`Cloudflare challenge blocked request to ${details.url}${suffix}: ${details.reason}`);
        this.name = "CloudflareChallengeError";
        this.url = details.url;
        this.status = details.status;
        this.cfMitigated = details.cfMitigated ?? null;
        this.cfRay = details.cfRay ?? null;
        this.server = details.server ?? null;
        this.reason = details.reason;
    }
}

export function isCloudflareChallengeError(err: unknown): err is CloudflareChallengeError {
    return (
        err instanceof CloudflareChallengeError ||
        (typeof err === "object" &&
            err !== null &&
            (err as { name?: string }).name === "CloudflareChallengeError")
    );
}

export function formatCloudflareChallengeReport(stage: string, err: CloudflareChallengeError): string {
    const lines = [
        `Cloudflare challenge blocked ${stage}:`,
        `  URL:          ${err.url}`,
        `  HTTP Status:  ${err.status || "unknown"}`,
        `  Reason:       ${err.reason}`,
    ];
    if (err.cfMitigated) lines.push(`  cf-mitigated: ${err.cfMitigated}`);
    if (err.cfRay) lines.push(`  cf-ray:       ${err.cfRay}`);
    if (err.server) lines.push(`  server:       ${err.server}`);
    return lines.join("\n");
}

function readHeader(
    headers: Headers | Record<string, string | null | undefined> | undefined,
    name: string
): string | null {
    if (!headers) return null;
    if (headers instanceof Headers) {
        return headers.get(name);
    }
    const lowerName = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === lowerName) {
            return value ?? null;
        }
    }
    return null;
}

const CLOUDFLARE_HTML_SIGNATURES: Array<{ pattern: RegExp; reason: string }> = [
    { pattern: /<title>\s*Just a moment\.{3}\s*<\/title>/i, reason: "HTML challenge title ('Just a moment...')" },
    { pattern: /<title>\s*Attention Required!\s*\|\s*Cloudflare\s*<\/title>/i, reason: "Cloudflare WAF block page ('Attention Required!')" },
    { pattern: /\/cdn-cgi\/challenge-platform\//i, reason: "Cloudflare challenge-platform script" },
    { pattern: /challenges\.cloudflare\.com\/turnstile/i, reason: "Cloudflare Turnstile widget" },
    { pattern: /\bcf-turnstile\b/i, reason: "Cloudflare Turnstile element" },
    { pattern: /window\._cf_chl_opt\b/i, reason: "Cloudflare challenge options payload" },
    { pattern: /\bcf-browser-verification\b/i, reason: "Cloudflare browser verification markup" },
    { pattern: /id=["']challenge-(?:running|error-text|stage|form)["']/i, reason: "Cloudflare challenge container" },
    { pattern: /\bcf-mitigated\b/i, reason: "cf-mitigated marker in response body" },
];

const CLOUDFLARE_STATUS_COPY_SIGNATURES: Array<{ pattern: RegExp; reason: string }> = [
    { pattern: /Enable JavaScript and cookies to continue/i, reason: "Cloudflare JS/cookie gate" },
    { pattern: /Checking if the site connection is secure/i, reason: "Cloudflare connection security check" },
    { pattern: /Please stand by, while we are checking your browser/i, reason: "Cloudflare browser check" },
    { pattern: /Sorry, you have been blocked/i, reason: "Cloudflare WAF access block" },
    { pattern: /Verify you are human/i, reason: "Cloudflare human verification challenge" },
];

/**
 * Inspects an HTTP response (status, headers, and HTML body) for Cloudflare bot challenges or WAF blocks.
 */
export function detectCloudflareChallenge(params: {
    url: string;
    status: number;
    headers?: Headers | Record<string, string | null | undefined>;
    html: string;
}): CloudflareChallengeDetails | null {
    const cfMitigated = readHeader(params.headers, "cf-mitigated");
    const cfRay = readHeader(params.headers, "cf-ray");
    const server = readHeader(params.headers, "server");

    if (cfMitigated) {
        return {
            url: params.url,
            status: params.status,
            cfMitigated,
            cfRay,
            server,
            reason: `Response header cf-mitigated=${cfMitigated}`,
        };
    }

    const html = params.html ?? "";
    for (const sig of CLOUDFLARE_HTML_SIGNATURES) {
        if (sig.pattern.test(html)) {
            return {
                url: params.url,
                status: params.status,
                cfMitigated,
                cfRay,
                server,
                reason: sig.reason,
            };
        }
    }

    const isCloudflareServer = Boolean(
        (server && /cloudflare/i.test(server)) || cfRay || /cloudflare/i.test(html)
    );
    const isChallengeStatus = params.status === 403 || params.status === 429 || params.status === 503;

    if (isCloudflareServer && isChallengeStatus) {
        for (const sig of CLOUDFLARE_STATUS_COPY_SIGNATURES) {
            if (sig.pattern.test(html)) {
                return {
                    url: params.url,
                    status: params.status,
                    cfMitigated,
                    cfRay,
                    server,
                    reason: sig.reason,
                };
            }
        }
    }

    return null;
}

interface StoredCookie {
    name: string;
    value: string;
    domain: string;
    hostOnly: boolean;
    path: string;
    secure: boolean;
    expiresAt?: number;
}

type SecFetchSite = "none" | "same-origin" | "same-site" | "cross-site";

const SEC_FETCH_SITE_RANK: Record<SecFetchSite, number> = {
    none: 0,
    "same-origin": 1,
    "same-site": 2,
    "cross-site": 3,
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function getSiteKey(hostname: string): string {
    const clean = hostname.toLowerCase().replace(/\.$/, "");
    if (!clean.includes(".") || /^\d+(?:\.\d+){3}$/.test(clean) || clean.includes(":")) {
        return clean;
    }
    const labels = clean.split(".");
    return labels.length >= 2 ? labels.slice(-2).join(".") : clean;
}

function computeSecFetchSite(targetUrl: URL, referrer?: string): SecFetchSite {
    if (!referrer) return "none";
    let refUrl: URL;
    try {
        refUrl = new URL(referrer);
    } catch {
        return "none";
    }
    if (targetUrl.origin === refUrl.origin) {
        return "same-origin";
    }
    if (
        targetUrl.protocol === refUrl.protocol &&
        getSiteKey(targetUrl.hostname) === getSiteKey(refUrl.hostname)
    ) {
        return "same-site";
    }
    return "cross-site";
}

function formatReferrerHeader(targetUrl: URL, referrer?: string): string | undefined {
    if (!referrer) return undefined;
    let refUrl: URL;
    try {
        refUrl = new URL(referrer);
    } catch {
        return undefined;
    }
    if (refUrl.protocol === "https:" && targetUrl.protocol === "http:") {
        return undefined;
    }
    if (refUrl.origin === targetUrl.origin) {
        refUrl.hash = "";
        return refUrl.toString();
    }
    return `${refUrl.origin}/`;
}

function defaultCookiePath(pathname: string): string {
    if (!pathname || !pathname.startsWith("/")) return "/";
    const lastSlash = pathname.lastIndexOf("/");
    return lastSlash <= 0 ? "/" : pathname.slice(0, lastSlash);
}

function domainMatches(hostname: string, cookieDomain: string, hostOnly: boolean): boolean {
    const host = hostname.toLowerCase();
    if (hostOnly) return host === cookieDomain;
    return host === cookieDomain || host.endsWith(`.${cookieDomain}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
    if (requestPath === cookiePath) return true;
    if (!requestPath.startsWith(cookiePath)) return false;
    return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

function extractSetCookieHeaders(headers: Headers): string[] {
    const maybeGetSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof maybeGetSetCookie === "function") {
        return maybeGetSetCookie.call(headers);
    }
    const combined = headers.get("set-cookie");
    if (!combined) return [];
    return combined.split(/,\s*(?=[^;\s]+=)/);
}

/**
 * In-memory RFC 6265 session cookie jar mimicking a browser tab's cookie storage.
 */
export class BrowserCookieJar {
    private cookies = new Map<string, StoredCookie>();

    get size(): number {
        this.pruneExpired();
        return this.cookies.size;
    }

    clear(): void {
        this.cookies.clear();
    }

    private pruneExpired(now = Date.now()): void {
        for (const [key, cookie] of this.cookies) {
            if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
                this.cookies.delete(key);
            }
        }
    }

    storeFromHeaders(url: string | URL, headers: Headers): void {
        for (const rawCookie of extractSetCookieHeaders(headers)) {
            this.storeCookie(url, rawCookie);
        }
    }

    storeCookie(url: string | URL, setCookieHeader: string): void {
        const parsedUrl = typeof url === "string" ? new URL(url) : url;
        const parts = setCookieHeader.split(";");
        const nameValue = parts[0]?.trim() ?? "";
        const eqIdx = nameValue.indexOf("=");
        if (eqIdx <= 0) return;

        const name = nameValue.slice(0, eqIdx).trim();
        const value = nameValue.slice(eqIdx + 1).trim();
        if (!name) return;

        const requestHost = parsedUrl.hostname.toLowerCase();
        let domain = requestHost;
        let hostOnly = true;
        let path = defaultCookiePath(parsedUrl.pathname);
        let secure = false;
        let maxAge: number | undefined;
        let expiresAt: number | undefined;

        for (let i = 1; i < parts.length; i++) {
            const attr = parts[i].trim();
            if (!attr) continue;
            const attrEq = attr.indexOf("=");
            const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
            const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

            if (attrName === "domain" && attrVal) {
                const candidate = attrVal.replace(/^\.+/, "").toLowerCase();
                if (!candidate || !domainMatches(requestHost, candidate, false)) {
                    return;
                }
                domain = candidate;
                hostOnly = false;
            } else if (attrName === "path" && attrVal.startsWith("/")) {
                path = attrVal;
            } else if (attrName === "secure") {
                secure = true;
            } else if (attrName === "max-age" && /^-?\d+$/.test(attrVal)) {
                maxAge = Number(attrVal);
            } else if (attrName === "expires" && attrVal) {
                const parsedDate = Date.parse(attrVal);
                if (!Number.isNaN(parsedDate)) {
                    expiresAt = parsedDate;
                }
            }
        }

        const now = Date.now();
        if (maxAge !== undefined) {
            expiresAt = maxAge <= 0 ? 0 : now + maxAge * 1000;
        }

        const key = `${domain}\0${path}\0${name}`;
        if (expiresAt !== undefined && expiresAt <= now) {
            this.cookies.delete(key);
            return;
        }

        this.cookies.set(key, {
            name,
            value,
            domain,
            hostOnly,
            path,
            secure,
            expiresAt,
        });
    }

    getCookieHeader(url: string | URL): string | undefined {
        const parsedUrl = typeof url === "string" ? new URL(url) : url;
        const now = Date.now();
        this.pruneExpired(now);

        const isHttps = parsedUrl.protocol === "https:";
        const requestHost = parsedUrl.hostname.toLowerCase();
        const requestPath = parsedUrl.pathname || "/";

        const matching: StoredCookie[] = [];
        for (const cookie of this.cookies.values()) {
            if (cookie.secure && !isHttps) continue;
            if (!domainMatches(requestHost, cookie.domain, cookie.hostOnly)) continue;
            if (!pathMatches(requestPath, cookie.path)) continue;
            matching.push(cookie);
        }

        if (matching.length === 0) return undefined;
        matching.sort((a, b) => b.path.length - a.path.length);
        return matching.map((c) => `${c.name}=${c.value}`).join("; ");
    }
}

export interface BrowserSessionOptions {
    userAgent?: string;
    acceptLanguage?: string;
    timeoutMs?: number;
}

/**
 * Stateful browser-like HTTP navigation session:
 * maintains session cookies across requests and redirects, and sends standard
 * browser document navigation headers (including W3C Fetch Metadata headers).
 */
export class BrowserSession {
    readonly cookieJar = new BrowserCookieJar();
    readonly userAgent: string;
    readonly acceptLanguage: string;
    readonly timeoutMs: number;
    lastUrl?: string;

    constructor(options: BrowserSessionOptions = {}) {
        this.userAgent = options.userAgent ?? BROWSER_USER_AGENT;
        this.acceptLanguage = options.acceptLanguage ?? BROWSER_ACCEPT_LANGUAGE;
        this.timeoutMs = options.timeoutMs ?? 20_000;
    }

    buildNavigationHeaders(
        targetUrl: URL,
        options: { referrer?: string; secFetchSite?: SecFetchSite } = {}
    ): Record<string, string> {
        const referrer = options.referrer;
        const secFetchSite = options.secFetchSite ?? computeSecFetchSite(targetUrl, referrer);

        const headers: Record<string, string> = {
            "User-Agent": this.userAgent,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": this.acceptLanguage,
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": secFetchSite,
            "Sec-Fetch-User": "?1",
            "Priority": "u=0, i",
        };

        const formattedReferrer = formatReferrerHeader(targetUrl, referrer);
        if (formattedReferrer) {
            headers["Referer"] = formattedReferrer;
        }

        const cookieHeader = this.cookieJar.getCookieHeader(targetUrl);
        if (cookieHeader) {
            headers["Cookie"] = cookieHeader;
        }

        return headers;
    }

    async navigate(
        url: string,
        options: { referrer?: string; timeoutMs?: number } = {}
    ): Promise<string> {
        let currentUrl = new URL(url);
        const referrer = options.referrer;
        let secFetchSite = computeSecFetchSite(currentUrl, referrer);
        const signal = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);

        for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
            const headers = this.buildNavigationHeaders(currentUrl, {
                referrer,
                secFetchSite,
            });

            const res = await fetch(currentUrl.toString(), {
                method: "GET",
                headers,
                redirect: "manual",
                signal,
            });

            this.cookieJar.storeFromHeaders(currentUrl, res.headers);

            const location = res.headers.get("location");
            if (REDIRECT_STATUSES.has(res.status) && location) {
                const redirectChallenge = detectCloudflareChallenge({
                    url: currentUrl.toString(),
                    status: res.status,
                    headers: res.headers,
                    html: "",
                });
                if (redirectChallenge) {
                    await res.body?.cancel().catch(() => {});
                    throw new CloudflareChallengeError(redirectChallenge);
                }

                await res.body?.cancel().catch(() => {});

                if (redirectCount === MAX_REDIRECTS) {
                    throw new Error(`Too many redirects (${MAX_REDIRECTS}) while fetching ${url}`);
                }

                const nextUrl = new URL(location, currentUrl);
                const hopSite = computeSecFetchSite(nextUrl, currentUrl.toString());
                if (
                    !(secFetchSite === "none" && hopSite === "same-origin") &&
                    SEC_FETCH_SITE_RANK[hopSite] > SEC_FETCH_SITE_RANK[secFetchSite]
                ) {
                    secFetchSite = hopSite;
                }
                currentUrl = nextUrl;
                continue;
            }

            const html = await res.text();
            const challenge = detectCloudflareChallenge({
                url: currentUrl.toString(),
                status: res.status,
                headers: res.headers,
                html,
            });
            if (challenge) {
                throw new CloudflareChallengeError(challenge);
            }

            if (!res.ok) {
                throw new Error(
                    `Failed to fetch HTML from ${currentUrl.toString()} (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""})`
                );
            }

            if (!html.trim()) {
                throw new Error(
                    `Received empty HTML response from ${currentUrl.toString()} (HTTP ${res.status})`
                );
            }

            this.lastUrl = currentUrl.toString();
            return html;
        }

        throw new Error(`Too many redirects (${MAX_REDIRECTS}) while fetching ${url}`);
    }
}

export function createBrowserSession(options?: BrowserSessionOptions): BrowserSession {
    return new BrowserSession(options);
}

const defaultBrowserSession = createBrowserSession();

export async function fetchHtml(
    url: string,
    referrer?: string,
    session: BrowserSession = defaultBrowserSession
): Promise<string> {
    return session.navigate(url, { referrer });
}

export function parseDurationToMs(durStr: string): number {
    if (!durStr) return 0;
    const trimmed = durStr.trim();
    const colonParts = trimmed.split(":").map(Number);
    if (colonParts.length >= 2 && !colonParts.some(isNaN)) {
        if (colonParts.length === 2) {
            return (colonParts[0] * 60 + colonParts[1]) * 1000;
        }
        if (colonParts.length === 3) {
            return (colonParts[0] * 3600 + colonParts[1] * 60 + colonParts[2]) * 1000;
        }
    }
    const minMatch = trimmed.match(/(\d+)\s*min/i);
    const secMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*sec/i);
    if (minMatch || secMatch) {
        const mins = minMatch ? Number(minMatch[1]) : 0;
        const secs = secMatch ? Number(secMatch[1]) : 0;
        return Math.round((mins * 60 + secs) * 1000);
    }
    return 0;
}

export function formatFightLength(msOrStr: number | string | undefined | null): string | undefined {
    if (msOrStr === undefined || msOrStr === null || msOrStr === "") return undefined;
    if (typeof msOrStr === "string") {
        const parsedMs = parseDurationToMs(msOrStr);
        if (parsedMs > 0) {
            return formatFightLength(parsedMs);
        }
        return msOrStr.trim();
    }
    const ms = Number(msOrStr);
    if (isNaN(ms) || ms <= 0) return undefined;
    const totalSec = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec % 60;
    if (minutes > 0) {
        return `${minutes}min ${seconds}sec`;
    }
    const secWithDec = (ms / 1000).toFixed(1);
    return secWithDec.endsWith(".0") ? `${Math.round(ms / 1000)}sec` : `${secWithDec}sec`;
}

/**
 * Normalizes user-provided date strings (e.g. "2026-09-26" or "2026/9/26")
 * into "YYYY/MM/DD" format used by Twinhead timestamps.
 */
export function normalizeDate(dateStr: string): string {
    const parts = dateStr.replace(/-/g, "/").split("/");
    if (parts.length === 3) {
        const year = parts[0].padStart(4, "0");
        const month = parts[1].padStart(2, "0");
        const day = parts[2].padStart(2, "0");
        return `${year}/${month}/${day}`;
    }
    return dateStr;
}

/**
 * Parses a single bosskills list HTML page into BosskillListItem records.
 * Returns both raw row count (before raid filtering) and filtered items.
 */
export function parseBosskillsListPage(
    html: string,
    defaultRealm = DEFAULT_REALM
): { rawRowCount: number; items: BosskillListItem[] } {
    const tbodyMatch = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
    if (!tbodyMatch) {
        if (!html.includes("kills-table") && !html.includes("Latest kills")) {
            throw new Error(
                `Could not find bosskills table on page. HTML snippet: ${html.slice(0, 300)}`
            );
        }
        return { rawRowCount: 0, items: [] };
    }

    const tbody = tbodyMatch[1];
    const items: BosskillListItem[] = [];
    let rawRowCount = 0;

    // Determine column indices from thead (with fallback to 8-column layout)
    let colBoss = 0;
    let colRaid = 1;
    let colDiff = 2;
    let colGuild = 3;
    let colLength = 4;
    let colKilled = 6;
    let colDetails = 7;
    let hasThead = false;

    const theadMatch = html.match(/<thead[^>]*>([\s\S]*?)<\/thead>/i);
    if (theadMatch) {
        const ths = [...theadMatch[1].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
            stripTags(m[1]).toLowerCase()
        );
        if (ths.length >= 7) {
            hasThead = true;
            ths.forEach((h, idx) => {
                if (h.startsWith("boss")) colBoss = idx;
                else if (h.startsWith("raid")) colRaid = idx;
                else if (h.startsWith("difficulty") || h.startsWith("mode")) colDiff = idx;
                else if (h.startsWith("guild")) colGuild = idx;
                else if (h.startsWith("length")) colLength = idx;
                else if (h.startsWith("killed") || h.startsWith("time")) colKilled = idx;
                else if (h.startsWith("detail")) colDetails = idx;
            });
        }
    }

    for (const rowMatch of tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const rowHtml = rowMatch[1];
        const tds = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
        if (tds.length < 7) continue;

        // Fallback if no thead was found and row uses legacy 7-column layout
        const rowColKilled = !hasThead && tds.length === 7 ? 5 : colKilled;
        const rowColDetails = !hasThead && tds.length === 7 ? 6 : colDetails;
        if (tds.length <= Math.max(colBoss, colRaid, colDiff, colGuild, colLength, rowColKilled, rowColDetails)) {
            continue;
        }

        rawRowCount++;

        const bossname = stripTags(tds[colBoss]);
        const entryMatch = tds[colBoss].match(/\/boss\/(\d+)/i);
        const entry = entryMatch ? Number(entryMatch[1]) : 0;

        const raidCell = tds[colRaid];
        const raidTipMatch = raidCell.match(/data-tip="([^"]+)"/i);
        const raidSrMatch = raidCell.match(/<span[^>]*class="[^"]*sr-only[^"]*"[^>]*>\s*\(([^)]+)\)\s*<\/span>/i);
        const rawRaid = raidTipMatch
            ? decodeHtmlEntities(raidTipMatch[1])
            : raidSrMatch
                ? decodeHtmlEntities(raidSrMatch[1])
                : stripTags(raidCell);
        const raid = rawRaid.replace(/\s*\(\d+\)\s*$/, "").trim();
        if (isIgnoredRaid(raid)) {
            continue;
        }

        const mode = Number(stripTags(tds[colDiff])) || 0;
        const rawGuild = stripTags(tds[colGuild]);
        const guild = rawGuild === "-" ? "" : rawGuild;
        const length = parseDurationToMs(stripTags(tds[colLength]));

        const killedCell = tds[rowColKilled];
        const datetimeMatch = killedCell.match(/datetime="(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/i)
            ?? killedCell.match(/title="(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/i);
        const time = datetimeMatch
            ? `${datetimeMatch[1].replace(/-/g, "/")} ${datetimeMatch[2]}`
            : stripTags(killedCell).replace(/-/g, "/");

        const detailMatch = tds[rowColDetails].match(/href="\/([^/]+)\/boss-kills\/(?:(\d+)_)?(\d+)"/i)
            ?? tds[rowColDetails].match(/boss-kill=(\d+)/i);
        if (!detailMatch) continue;

        let realm = defaultRealm;
        let realmid = DEFAULT_REALM_ID;
        let id = 0;

        if (detailMatch.length >= 4) {
            realm = decodeHtmlEntities(detailMatch[1]) || defaultRealm;
            realmid = detailMatch[2] || DEFAULT_REALM_ID;
            id = Number(detailMatch[3]);
        } else {
            id = Number(detailMatch[1]);
        }

        if (!id || isNaN(id)) continue;

        items.push({
            id,
            entry,
            bossname,
            raid,
            guildrealm: realm,
            map: raid,
            realm,
            realmid,
            mode,
            guild,
            hasDetail: 1,
            time,
            length,
        });
    }

    return { rawRowCount, items };
}

/**
 * Fetches the latest bosskills catalog list from bosskills.twinstar-wow.com.
 * Scans at least pages 0 to 10 (11 pages) by default and filters out ignored raids (e.g. Blackrock Spire).
 */
export async function fetchBosskillsList(
    options: {
        startPage?: number;
        endPage?: number;
        realm?: string;
        concurrency?: number;
        delayMs?: number;
        session?: BrowserSession;
    } = {}
): Promise<BosskillListItem[]> {
    const startPage = options.startPage ?? 0;
    const endPage = options.endPage ?? (DEFAULT_PAGES_TO_SCAN - 1);
    const realm = options.realm ?? DEFAULT_REALM;
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    const delayMs = options.delayMs ?? DEFAULT_REQUEST_DELAY_MS;
    const session = options.session ?? defaultBrowserSession;

    const pages: number[] = [];
    for (let p = startPage; p <= endPage; p++) {
        pages.push(p);
    }

    const pageResults = new Array<BosskillListItem[]>(pages.length);
    let succeededPages = 0;
    let failedPages = 0;

    await runWithRateLimit(pages, concurrency, delayMs, async (page, idx) => {
        const url = catalogPageUrl(realm, page);
        const referrer = page === startPage
            ? undefined
            : catalogPageUrl(realm, page - 1);

        try {
            const html = await fetchHtml(url, referrer, session);
            const { items } = parseBosskillsListPage(html, realm);
            for (const item of items) {
                item.sourceUrl = url;
            }
            pageResults[idx] = items;
            succeededPages++;
        } catch (err: any) {
            if (isCloudflareChallengeError(err)) {
                throw err;
            }
            failedPages++;
            pageResults[idx] = [];
            console.warn(`Warning: Skipping catalog page ${page} (${url}): ${err?.message ?? err}`);
        }
    });

    if (succeededPages === 0 && pages.length > 0) {
        throw new Error(`All ${pages.length} catalog page(s) failed to fetch.`);
    }
    if (failedPages > 0) {
        console.warn(`Catalog fetch completed with ${succeededPages}/${pages.length} page(s) succeeded (${failedPages} skipped).`);
    }

    const allItems: BosskillListItem[] = [];
    const seenIds = new Set<number>();
    for (const items of pageResults) {
        if (!items) continue;
        for (const item of items) {
            if (!seenIds.has(item.id)) {
                seenIds.add(item.id);
                allItems.push(item);
            }
        }
    }

    return allItems;
}

/**
 * Fetches and extracts surviving primary tanks for a single bosskill encounter.
 */
export async function getTanks(
    bosskillId: number | string,
    realm = DEFAULT_REALM,
    realmId = DEFAULT_REALM_ID,
    options: {
        referrer?: string;
        session?: BrowserSession;
    } = {}
): Promise<Tank[]> {
    const rawId = String(bosskillId).trim();
    const slug = rawId.includes("_") ? rawId : `${realmId}_${rawId}`;
    const html = await fetchHtml(
        `${BASE_URL}/${realm}/boss-kills/${slug}`,
        options.referrer,
        options.session
    );

    // Check raid and filter out ignored raids (e.g. Blackrock Spire)
    const raidMatch = html.match(/<dt[^>]*>\s*Raid\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
    if (raidMatch) {
        const raidName = stripTags(raidMatch[1]);
        if (isIgnoredRaid(raidName)) {
            return [];
        }
    }

    const bossMatch = html.match(/<dt[^>]*>\s*Boss\s*<\/dt>\s*<dd[^>]*>\s*<a[^>]*>([^<]+)<\/a>/i)
        ?? html.match(/<title>([^<]+?)\s+kill\s+-/i)
        ?? html.match(/<td>Boss<\/td>\s*<td><a[^>]*\?npc=[^>]*>([^<]+)<\/a><\/td>/i);
    const bossName = bossMatch ? decodeHtmlEntities(bossMatch[1]).trim() : "Unknown";

    const realmMatch = html.match(/<dt[^>]*>\s*Realm\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
    const defaultRealm = realmMatch ? stripTags(realmMatch[1]) || realm : realm;

    // Extract deaths per player from <bk-chart data-config="..."> (or legacy var chart_data)
    const deathCounts = new Map<string, number>();
    const chartAttrMatch = html.match(/<bk-chart[^>]*data-config="([^"]+)"/i);
    if (chartAttrMatch) {
        try {
            const decodedJson = decodeHtmlEntities(chartAttrMatch[1]);
            const chartConfig = JSON.parse(decodedJson);
            const series = Array.isArray(chartConfig?.series) ? chartConfig.series : [];
            const deathsSeries = series.find((s: any) => s?.name === "Deaths") ?? series[4];
            const deathsData = Array.isArray(deathsSeries?.data) ? deathsSeries.data : [];
            for (const entry of deathsData) {
                const rawName = typeof entry === "object" && entry !== null
                    ? (entry.name ?? entry[2])
                    : undefined;
                if (rawName) {
                    const deadNames = String(rawName)
                        .split(",")
                        .map((s) => s.trim().toLowerCase())
                        .filter(Boolean);
                    for (const deadName of deadNames) {
                        deathCounts.set(deadName, (deathCounts.get(deadName) ?? 0) + 1);
                    }
                }
            }
        } catch (_) {}
    }

    // Parse participant stats from #stats-table
    const statsSectionMatch = html.match(/<div id="stats-table">([\s\S]*?)<\/table>/i);
    if (!statsSectionMatch) {
        throw new Error(`Could not find '#stats-table' for bosskill ${bosskillId}`);
    }

    const tableHtml = statsSectionMatch[1];
    const tbodyMatch = tableHtml.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
    if (!tbodyMatch) {
        throw new Error(`Could not find stats tbody for bosskill ${bosskillId}`);
    }

    // Determine column indices from thead (with standard fallback indices)
    let colName = 0;
    let colClass = 2;
    let colDps = 3;
    let colDmgDone = 5;
    let colDmgTaken = 6;
    let colDmgAbsorb = 7;
    let colIlvl = 16;

    const theadMatch = tableHtml.match(/<thead[^>]*>([\s\S]*?)<\/thead>/i);
    if (theadMatch) {
        const ths = [...theadMatch[1].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
            stripTags(m[1]).toLowerCase()
        );
        ths.forEach((h, idx) => {
            if (h.startsWith("name")) colName = idx;
            else if (h.startsWith("class")) colClass = idx;
            else if (/^dps(?:\s*[↑↓▲▼])?$/.test(h)) colDps = idx;
            else if (h.startsWith("dmg done") || h.startsWith("damage done")) colDmgDone = idx;
            else if (h.startsWith("dmg taken") || h.startsWith("damage taken")) colDmgTaken = idx;
            else if (h.startsWith("dmg absorb") || h.startsWith("damage absorb")) colDmgAbsorb = idx;
            else if (h.startsWith("ilvl") || h.startsWith("item level")) colIlvl = idx;
        });
    }

    const bosskillData: Array<{
        guid: string;
        realm: string;
        name: string;
        class: string;
        avg_item_lvl: string;
        dmg_done: string;
        dmg_taken: string;
        dmg_absorbed: string;
        dps: string;
    }> = [];

    const cleanNumberStr = (val: string | undefined): string => {
        if (!val) return "0";
        const fullMatch = val.match(/<span[^>]*class="[^"]*\bbk-ks-full\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
        const source = fullMatch ? fullMatch[1] : val;
        const cleaned = stripTags(source).replace(/,/g, "").trim();
        return cleaned || "0";
    };

    for (const rowMatch of tbodyMatch[1].matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)) {
        const trAttrs = rowMatch[1] ?? "";
        const rowHtml = rowMatch[2];
        const tds = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
        if (tds.length <= Math.max(colName, colClass, colDps, colDmgDone, colDmgTaken, colDmgAbsorb)) {
            continue;
        }

        const nameCell = tds[colName] ?? "";
        const name = stripTags(nameCell);
        if (!name) continue;

        const charRealmMatch = nameCell.match(/href="\/([^/]+)\/character\//i);
        const playerRealm = charRealmMatch ? decodeHtmlEntities(charRealmMatch[1]) : defaultRealm;

        const classCell = tds[colClass] ?? "";
        const classIdMatch = classCell.match(/type=class(?:&amp;|&)id=(\d+)/i);
        const classLabelMatch = classCell.match(/data-label="([^"]+)"/i);
        let playerClass = classIdMatch ? classIdMatch[1] : "";
        if (!playerClass && classLabelMatch) {
            const label = decodeHtmlEntities(classLabelMatch[1]).trim().toLowerCase();
            playerClass = CLASS_NAME_TO_ID[label] ?? classLabelMatch[1];
        }

        const dps = cleanNumberStr(tds[colDps]);
        const dmg_done = cleanNumberStr(tds[colDmgDone]);
        const dmg_taken = cleanNumberStr(tds[colDmgTaken]);
        const dmg_absorbed = cleanNumberStr(tds[colDmgAbsorb]);
        const avg_item_lvl = cleanNumberStr(tds[colIlvl] ?? tds[tds.length - 1]);

        // Rows with text-red indicate player death in the encounter
        if (/text-red/i.test(trAttrs)) {
            const nameKey = name.toLowerCase();
            if (!deathCounts.has(nameKey)) {
                deathCounts.set(nameKey, 1);
            }
        }

        bosskillData.push({
            guid: "",
            realm: playerRealm,
            name,
            class: playerClass,
            avg_item_lvl,
            dmg_done,
            dmg_taken,
            dmg_absorbed,
            dps,
        });
    }

    // Rank all players by total mitigated damage (dmg_taken + dmg_absorbed) to identify the tank
    const allCandidates = bosskillData
        .map((player) => {
            const taken = Number(player.dmg_taken) || 0;
            const absorbed = Number(player.dmg_absorbed) || 0;
            const deaths = deathCounts.get(String(player.name).trim().toLowerCase()) ?? 0;
            return {
                player,
                dmg_taken: taken,
                dmg_absorbed: absorbed,
                total_mitigated: taken + absorbed,
                deaths,
            };
        })
        .filter((c) => c.total_mitigated > 0)
        .sort((a, b) => b.total_mitigated - a.total_mitigated);

    const tanks: Tank[] = [];
    const primaryTank = allCandidates[0];

    // If the primary tank (highest dmg_taken + dmg_absorbed) died, no tank is recorded for that fight.
    // Only record if the tank survived without dying (death counter 0).
    if (primaryTank && primaryTank.deaths === 0) {
        tanks.push({
            boss_name: bossName,
            guid: primaryTank.player.guid,
            realm: primaryTank.player.realm,
            name: primaryTank.player.name,
            class: String(primaryTank.player.class ?? ""),
            avg_item_lvl: primaryTank.player.avg_item_lvl,
            dmg_done: primaryTank.player.dmg_done,
            dmg_taken: primaryTank.player.dmg_taken,
            dmg_absorbed: primaryTank.player.dmg_absorbed ?? String(primaryTank.dmg_absorbed),
            dps: primaryTank.player.dps,
            deaths: 0,
        });
    }

    return tanks;
}

/**
 * Scrapes a single catalog item into a StoredBosskill record.
 */
export async function scrapeBosskillItem(
    kill: BosskillListItem,
    options: { session?: BrowserSession } = {}
): Promise<StoredBosskill> {
    let tanks: Tank[] = [];
    let errorMsg: string | undefined;

    try {
        const realm = kill.realm || DEFAULT_REALM;
        const realmId = kill.realmid || DEFAULT_REALM_ID;
        const slug = kill.realmid ? `${kill.realmid}_${kill.id}` : kill.id;
        tanks = await getTanks(slug, realm, realmId, {
            referrer: kill.sourceUrl ?? catalogPageUrl(realm, 0),
            session: options.session,
        });
    } catch (err: any) {
        if (isCloudflareChallengeError(err)) {
            throw err;
        }
        errorMsg = err?.message ?? String(err);
    }

    const fightLength = typeof kill.length === "number" && kill.length > 0
        ? formatFightLength(kill.length)
        : undefined;

    return {
        id: kill.id,
        boss_name: kill.bossname,
        raid: kill.raid,
        guild: kill.guild,
        realm: kill.realm,
        time: kill.time,
        ...(fightLength ? { fight_length: fightLength } : {}),
        tanks,
        ...(errorMsg ? { error: errorMsg } : {}),
    };
}

/**
 * Scrapes a list of BosskillListItems using a rate-limited worker pool (sequential by default).
 */
export async function scrapeBosskillsBatch(
    kills: BosskillListItem[],
    options: {
        concurrency?: number;
        delayMs?: number;
        session?: BrowserSession;
        onProgress?: (completed: number, total: number, result: StoredBosskill) => void;
    } = {}
): Promise<StoredBosskill[]> {
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    const delayMs = options.delayMs ?? DEFAULT_REQUEST_DELAY_MS;
    const session = options.session ?? defaultBrowserSession;
    const results: StoredBosskill[] = new Array(kills.length);
    let completed = 0;

    await runWithRateLimit(kills, concurrency, delayMs, async (kill, idx) => {
        const result = await scrapeBosskillItem(kill, { session });
        results[idx] = result;
        completed++;
        if (options.onProgress) {
            options.onProgress(completed, kills.length, result);
        }
    });

    return results;
}

/**
 * Filters the bosskills catalog list for a given day (YYYY-MM-DD or YYYY/MM/DD).
 */
export async function getBosskillsForDay(
    dateStr: string,
    allKills?: BosskillListItem[],
    options: { session?: BrowserSession } = {}
): Promise<BosskillListItem[]> {
    const list = allKills ?? (await fetchBosskillsList({ session: options.session }));
    const normalized = normalizeDate(dateStr);
    return list.filter(
        (k) => !isIgnoredRaid(k.raid) && k.time && normalizeDate(k.time.split(" ")[0]) === normalized
    );
}

/**
 * Scrapes bosskills and surviving tanks for a given day.
 */
export async function scrapeBosskillsForDay(
    dateStr: string,
    options: {
        concurrency?: number;
        delayMs?: number;
        session?: BrowserSession;
        onProgress?: (completed: number, total: number, result: StoredBosskill) => void;
    } = {}
): Promise<StoredBosskill[]> {
    const session = options.session ?? createBrowserSession();
    const dayKills = await getBosskillsForDay(dateStr, undefined, { session });
    return scrapeBosskillsBatch(dayKills, { ...options, session });
}

if (import.meta.main) {
    const arg = process.argv[2];
    const isDate = arg && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(arg);

    try {
        if (isDate) {
            const session = createBrowserSession();
            const targetDate = normalizeDate(arg);
            console.error(`Fetching latest bosskills catalog for ${targetDate}...`);
            const dayKills = await getBosskillsForDay(targetDate, undefined, { session });
            console.error(`Found ${dayKills.length} bosskill(s) for ${targetDate}.`);

            if (dayKills.length === 0) {
                console.log(JSON.stringify([], null, 2));
                process.exit(0);
            }

            console.error(
                `Scraping tanks for ${dayKills.length} bosskills (concurrency: ${DEFAULT_CONCURRENCY}, delay: ${DEFAULT_REQUEST_DELAY_MS}ms)...`
            );
            const results = await scrapeBosskillsBatch(dayKills, {
                concurrency: DEFAULT_CONCURRENCY,
                delayMs: DEFAULT_REQUEST_DELAY_MS,
                session,
                onProgress: (done, total, res) => {
                    if (res.error) {
                        console.warn(`[${done}/${total}] Failed #${res.id} (${res.boss_name} - ${res.guild || "No Guild"}): ${res.error}`);
                    } else {
                        console.error(`[${done}/${total}] Scraped #${res.id} (${res.boss_name} - ${res.guild || "No Guild"})`);
                    }
                },
            });
            console.log(JSON.stringify(results, null, 2));
        } else {
            const bosskillId = arg ?? "26_945819";
            const tanks = await getTanks(bosskillId);
            console.log(tanks);
        }
    } catch (err: any) {
        if (isCloudflareChallengeError(err)) {
            console.error(formatCloudflareChallengeReport("scrape", err));
            process.exit(1);
        }
        throw err;
    }
}