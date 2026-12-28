import { existsSync, readFileSync, renameSync, writeFileSync } from "fs";
import {
    BOSS_KILLS_FILE,
    CloudflareChallengeError,
    createBrowserSession,
    DEFAULT_CONCURRENCY,
    DEFAULT_REQUEST_DELAY_MS,
    fetchBosskillsList,
    formatCloudflareChallengeReport,
    formatFightLength,
    isCloudflareChallengeError,
    isIgnoredRaid,
    scrapeBosskillsBatch,
    type StoredBosskill,
    type Tank,
} from "./scrape-bosskill.ts";
import { render } from "./render.ts";

export { BOSS_KILLS_FILE, type StoredBosskill, type Tank };

export interface UpdateBosskillsResult {
    added: number;
    total: number;
    blockedByCloudflare: boolean;
}

function reportCloudflareAbort(stage: string, err: CloudflareChallengeError, filePath: string): void {
    console.error(formatCloudflareChallengeReport(stage, err));
    if (process.env.GITHUB_ACTIONS === "true") {
        console.log(`::warning title=Cloudflare Challenge::${err.message}`);
    }
    console.log(`Aborting update cleanly; ${filePath} was not modified.`);
}

function writeJsonAtomically(filePath: string, data: unknown): void {
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
    renameSync(tmpPath, filePath);
}

export async function updateBosskills(options: {
    filePath?: string;
    maxInitialKills?: number;
    concurrency?: number;
    delayMs?: number;
} = {}): Promise<UpdateBosskillsResult> {
    const filePath = options.filePath ?? BOSS_KILLS_FILE;
    const maxInitial = options.maxInitialKills ?? 50;
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    const delayMs = options.delayMs ?? DEFAULT_REQUEST_DELAY_MS;

    let existingKills: StoredBosskill[] = [];
    let removedIgnoredCount = 0;
    if (existsSync(filePath)) {
        const raw = readFileSync(filePath, "utf-8");
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            throw new Error(`Failed to parse existing ${filePath}; refusing to overwrite.`, { cause: e });
        }
        if (!Array.isArray(parsed)) {
            throw new Error(`Existing ${filePath} does not contain a JSON array; refusing to overwrite.`);
        }
        existingKills = (parsed as StoredBosskill[]).filter((k) => !isIgnoredRaid(k.raid));
        removedIgnoredCount = parsed.length - existingKills.length;
    }

    const existingIds = new Set(existingKills.map((k) => k.id));
    const maxExistingId = existingKills.length > 0
        ? Math.max(...existingKills.map((k) => k.id))
        : 0;

    console.log(`Loaded ${existingKills.length} existing bosskills from ${filePath} (max ID: ${maxExistingId || "none"})`);

    const session = createBrowserSession();

    console.log("Fetching latest bosskills catalog (pages 0-10)...");
    let latestList;
    try {
        latestList = (await fetchBosskillsList({ concurrency, delayMs, session })).filter((k) => !isIgnoredRaid(k.raid));
    } catch (err: any) {
        if (isCloudflareChallengeError(err)) {
            reportCloudflareAbort("bosskills catalog fetch", err, filePath);
            return { added: 0, total: existingKills.length, blockedByCloudflare: true };
        }
        console.error(`Warning: Could not fetch bosskills catalog: ${err?.message ?? err}`);
        console.log(`Skipping update for this cycle; ${filePath} was not modified.`);
        return { added: 0, total: existingKills.length, blockedByCloudflare: false };
    }
    console.log(`Fetched ${latestList.length} bosskills from catalog (pages 0-10).`);

    const catalogMap = new Map(latestList.map((k) => [k.id, k]));
    let backfilledCount = 0;
    for (const kill of existingKills) {
        if (!kill.fight_length && catalogMap.has(kill.id)) {
            const catItem = catalogMap.get(kill.id)!;
            if (typeof catItem.length === "number" && catItem.length > 0) {
                kill.fight_length = formatFightLength(catItem.length);
                backfilledCount++;
            }
        }
    }
    if (backfilledCount > 0) {
        console.log(`Backfilled fight length for ${backfilledCount} existing bosskill(s).`);
    }

    // If we already have stored kills, only check for kills strictly newer than our highest recorded ID
    const newKillsToScrape = existingKills.length > 0
        ? latestList.filter((k) => k.id > maxExistingId && !existingIds.has(k.id))
        : latestList.slice(0, maxInitial);

    if (newKillsToScrape.length === 0) {
        if (backfilledCount > 0 || removedIgnoredCount > 0) {
            writeJsonAtomically(filePath, existingKills);
            console.log(`Saved ${existingKills.length} bosskills with updated records to ${filePath}.`);
            render(filePath, "index.html");
        } else {
            console.log("No new bosskills found. Repository is up to date.");
        }
        return { added: 0, total: existingKills.length, blockedByCloudflare: false };
    }

    console.log(`Found ${newKillsToScrape.length} new bosskill(s) to scrape.`);

    let newlyScraped: StoredBosskill[];
    try {
        newlyScraped = await scrapeBosskillsBatch(newKillsToScrape, {
            concurrency,
            delayMs,
            session,
            onProgress: (completed, total, result) => {
                if (result.error) {
                    console.warn(
                        `[${completed}/${total}] Failed #${result.id} (${result.boss_name} - ${result.guild || "No Guild"}): ${result.error}`
                    );
                } else {
                    console.log(
                        `[${completed}/${total}] Scraped #${result.id} (${result.boss_name} - ${result.guild || "No Guild"}): ${result.tanks.length} tank(s)`
                    );
                }
            },
        });
    } catch (err: any) {
        if (isCloudflareChallengeError(err)) {
            reportCloudflareAbort("bosskill detail scrape", err, filePath);
            return { added: 0, total: existingKills.length, blockedByCloudflare: true };
        }
        console.error(`Warning: Bosskill detail scrape failed: ${err?.message ?? err}`);
        console.log(`Skipping update for this cycle; ${filePath} was not modified.`);
        return { added: 0, total: existingKills.length, blockedByCloudflare: false };
    }

    const failedScrapes = newlyScraped.filter((k) => k.error).length;
    const succeededScrapes = newlyScraped.length - failedScrapes;
    if (failedScrapes > 0) {
        console.warn(
            `Completed scraping with ${succeededScrapes}/${newlyScraped.length} succeeded (${failedScrapes} failed).`
        );
    }

    if (succeededScrapes === 0 && newlyScraped.length > 0) {
        console.error(
            `Warning: All ${newlyScraped.length} new bosskill scrape(s) failed; refusing to write failed records.`
        );
        console.log(`Skipping update for this cycle; ${filePath} was not modified.`);
        return { added: 0, total: existingKills.length, blockedByCloudflare: false };
    }

    // Merge: newly scraped + existing, sorted descending by ID
    const mergedMap = new Map<number, StoredBosskill>();
    for (const kill of newlyScraped) {
        mergedMap.set(kill.id, kill);
    }
    for (const kill of existingKills) {
        if (!mergedMap.has(kill.id)) {
            mergedMap.set(kill.id, kill);
        }
    }

    const mergedList = Array.from(mergedMap.values()).sort((a, b) => b.id - a.id);

    writeJsonAtomically(filePath, mergedList);
    console.log(
        `Successfully saved ${mergedList.length} bosskills (${newlyScraped.length} new) to ${filePath}.`
    );

    render(filePath, "index.html");

    return { added: newlyScraped.length, total: mergedList.length, blockedByCloudflare: false };
}

if (import.meta.main) {
    await updateBosskills();
}
