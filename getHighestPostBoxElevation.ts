import { readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Coordinates = {
    LatitudeWGS84: number;
    LongitudeWGS84: number;
};

type Address = {
    Coordinates: Coordinates;
    StreetName: string;
    StreetNumber: string;
    PostalCode: string;
    City: string;
};

type Branch = {
    BranchKey: string;
    Name: string;
    LongName: string;
    IsActive: boolean;
    Type: string;
    Address: Address;
};

type InputFile = {
    data: {
        branches: Branch[];
    };
};

type BranchWithElevation = Branch & {
    elevationMeters: number;
};

type Checkpoint = {
    inputPath: string;
    totalPostboxes: number;
    chunkSize: number;
    elevations: number[];
};

const ELEVATION_API_EU_URL = "https://www.elevation-api.eu/v1/elevation";
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const DEFAULT_INPUT_FILE = resolve(scriptDirectory, "allPostBoxes.json");
const DEFAULT_OUTPUT_FILE = resolve(scriptDirectory, "postboxesByElevation.json");
const DEFAULT_CHECKPOINT_FILE = resolve(scriptDirectory, "postboxesByElevation.checkpoint.json");
const CHUNK_SIZE = 500;
const REQUEST_DELAY_MS = 1000;
const RETRY_COUNT = 5;
const HOURLY_LIMIT_BACKOFF_MS = 60 * 60 * 1000;

function truncateForLog(value: string, maxLength: number): string {
    if (value.length <= maxLength) {
        return value;
    }

    return `${value.slice(0, maxLength)}...`;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
    if (value === undefined || value.trim().length === 0) {
        return undefined;
    }

    const parsed = Number.parseInt(value, 10);
    if (Number.isNaN(parsed) || parsed <= 0) {
        return undefined;
    }

    return parsed;
}

async function sleep(milliseconds: number): Promise<void> {
    await new Promise((resolvePromise) => {
        setTimeout(resolvePromise, milliseconds);
    });
}

async function fetchWithRetry(url: string): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= RETRY_COUNT; attempt += 1) {
        try {
            const response = await fetch(url);
            if (response.ok) {
                return response;
            }

            const responseBody = await response.text();
            const urlPreview = truncateForLog(url, 600);
            const bodyPreview = truncateForLog(responseBody, 2000);

            console.error(
                `[elevation-api.eu error] status=${response.status}; attempt=${attempt}/${RETRY_COUNT}; urlLength=${url.length}; url=${urlPreview}`
            );
            console.error(`[elevation-api.eu error body] ${bodyPreview}`);

            lastError = new Error(
                `elevation-api.eu returned status ${response.status}; urlLength=${url.length}; responseBody=${bodyPreview}`
            );

            // Back off more aggressively on rate limits.
            if (response.status === 429 && attempt < RETRY_COUNT) {
                const retryAfterHeader = response.headers.get("retry-after");

                const retryAfterSeconds = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : Number.NaN;
                const retryAfterMs = Number.isNaN(retryAfterSeconds) ? 0 : retryAfterSeconds * 1000;
                const jitterMs = Math.floor(Math.random() * 500);
                const fallbackBackoffMs = REQUEST_DELAY_MS * Math.pow(2, attempt) + jitterMs;
                const waitMs = Math.max(retryAfterMs, fallbackBackoffMs);
                const retryAfterLabel = retryAfterHeader ?? "missing";
                console.warn(
                    `[elevation-api.eu 429] attempt ${attempt}/${RETRY_COUNT}; retry-after=${retryAfterLabel}; waiting ${waitMs} ms before retry.`
                );
                await sleep(waitMs);
                continue;
            }
        } catch (error) {
            lastError = error;
        }

        if (attempt < RETRY_COUNT) {
            const jitterMs = Math.floor(Math.random() * 250);
            await sleep(REQUEST_DELAY_MS * attempt + jitterMs);
        }
    }

    throw new Error(`Failed to fetch elevation data from elevation-api.eu after ${RETRY_COUNT} attempts: ${String(lastError)}`);
}

function chunkArray<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];

    for (let index = 0; index < items.length; index += size) {
        chunks.push(items.slice(index, index + size));
    }

    return chunks;
}

function buildElevationUrl(branches: Branch[]): string {
    const points = branches.map((branch) => {
        return [
            Number(branch.Address.Coordinates.LatitudeWGS84.toFixed(6)),
            Number(branch.Address.Coordinates.LongitudeWGS84.toFixed(6))
        ];
    });

    return `${ELEVATION_API_EU_URL}?pts=${encodeURIComponent(JSON.stringify(points))}`;
}

async function getElevationsForChunk(branches: Branch[]): Promise<number[]> {
    const url = buildElevationUrl(branches);
    const response = await fetchWithRetry(url);
    const payload = (await response.json()) as { elevations?: number[] };

    if (!Array.isArray(payload.elevations)) {
        throw new Error("elevation-api.eu response does not contain an elevations array.");
    }

    if (payload.elevations.length !== branches.length) {
        throw new Error(`Elevation response length mismatch. Expected ${branches.length}, got ${payload.elevations.length}.`);
    }

    return payload.elevations;
}

function toBranchWithElevation(postboxes: Branch[], elevations: number[]): BranchWithElevation[] {
    return postboxes.slice(0, elevations.length).map((branch, index) => {
        return {
            ...branch,
            elevationMeters: elevations[index]
        };
    });
}

async function tryReadCheckpoint(checkpointPath: string): Promise<Checkpoint | undefined> {
    try {
        const checkpointText = await readFile(checkpointPath, "utf-8");
        return JSON.parse(checkpointText) as Checkpoint;
    } catch {
        return undefined;
    }
}

async function main(): Promise<void> {
    // Test data source for allPostBoxes.json (unnecessary request headers removed):
    // fetch("https://api.post.at/branchservice/core/graphql", {
    //   method: "POST",
    //   headers: { "content-type": "application/json" },
    //   body: JSON.stringify({
    //     query: "query BoundingBox($filter: BranchFilterType) { branches(filter: $filter) { Address: address { Coordinates: coordinates { LatitudeWGS84: latitudewgs84 LongitudeWGS84: longitudewgs84 } StreetName: streetname StreetNumber: streetnumber PostalCode: postalcode City: city } BranchKey: branchkey Name: name LongName: longname IsActive: isactive Type: type } }",
    //     variables: {
    //       filter: {
    //         boundingbox: {
    //           coordinatesnw: { latitudewgs84: 49.403824657885124, longitudewgs84: 9.266967773437502 },
    //           coordinatesso: { latitudewgs84: 46.09609080214316, longitudewgs84: 17.561645507812504 }
    //         },
    //         branchtype: ["BRIEFKASTEN"]
    //       }
    //     }
    //   })
    // });

    const inputPath = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_INPUT_FILE;
    const outputPath = process.argv[3] ? resolve(process.argv[3]) : DEFAULT_OUTPUT_FILE;
    const maxPostboxesToProcess = parsePositiveInteger(process.argv[4]);
    const checkpointPath = process.argv[5] ? resolve(process.argv[5]) : DEFAULT_CHECKPOINT_FILE;

    const fileText = await readFile(inputPath, "utf-8");
    const inputData = JSON.parse(fileText) as InputFile;
    const allBranches = inputData?.data?.branches ?? [];

    if (allBranches.length === 0) {
        throw new Error("No postboxes found in input file.");
    }

    const activePostboxes = allBranches.filter((branch) => {
        const coordinates = branch?.Address?.Coordinates;
        const hasCoordinates =
            typeof coordinates?.LatitudeWGS84 === "number" &&
            typeof coordinates?.LongitudeWGS84 === "number";

        return branch.IsActive && branch.Type === "BRIEFKASTEN" && hasCoordinates;
    });

    if (activePostboxes.length === 0) {
        throw new Error("No active postboxes with valid coordinates found.");
    }

    const postboxesToProcess =
        maxPostboxesToProcess === undefined
            ? activePostboxes
            : activePostboxes.slice(0, maxPostboxesToProcess);

    const chunks = chunkArray(postboxesToProcess, CHUNK_SIZE);
    const checkpoint = await tryReadCheckpoint(checkpointPath);

    let checkpointElevations: number[] = [];
    if (
        checkpoint !== undefined &&
        checkpoint.inputPath === inputPath &&
        checkpoint.totalPostboxes === postboxesToProcess.length &&
        checkpoint.chunkSize === CHUNK_SIZE &&
        Array.isArray(checkpoint.elevations) &&
        checkpoint.elevations.length <= postboxesToProcess.length
    ) {
        checkpointElevations = checkpoint.elevations;
        console.log(
            `Resuming from checkpoint: ${checkpointElevations.length}/${postboxesToProcess.length} postboxes already processed.`
        );
    }

    const resumedChunkCount = Math.floor(checkpointElevations.length / CHUNK_SIZE);
    const remainingFromPartialChunk = checkpointElevations.length % CHUNK_SIZE;
    if (remainingFromPartialChunk !== 0) {
        checkpointElevations = checkpointElevations.slice(0, resumedChunkCount * CHUNK_SIZE);
        console.log("Checkpoint had partial chunk data and was trimmed to the last complete chunk.");
    }

    let elevations = checkpointElevations;

    for (let index = resumedChunkCount; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        const chunkElevations = await getElevationsForChunk(chunk);
        elevations = elevations.concat(chunkElevations);

        const checkpointToSave: Checkpoint = {
            inputPath,
            totalPostboxes: postboxesToProcess.length,
            chunkSize: CHUNK_SIZE,
            elevations
        };
        await writeFile(checkpointPath, JSON.stringify(checkpointToSave, null, 2), "utf-8");

        const isLastChunk = index === chunks.length - 1;
        console.log(`Processed chunk ${index + 1}/${chunks.length}`);

        if (!isLastChunk) {
            await sleep(REQUEST_DELAY_MS);
        }
    }

    const withElevation = toBranchWithElevation(postboxesToProcess, elevations);

    if (withElevation.length === 0) {
        throw new Error("No postboxes with elevation data were processed.");
    }

    withElevation.sort((left, right) => right.elevationMeters - left.elevationMeters);

    const highest = withElevation[0];
    const topTen = withElevation.slice(0, 10);

    console.log("Highest Austrian postbox by elevation:");
    console.log(
        JSON.stringify(
            {
                branchKey: highest.BranchKey,
                name: highest.Name,
                elevationMeters: highest.elevationMeters,
                address: `${highest.Address.StreetName} ${highest.Address.StreetNumber}, ${highest.Address.PostalCode} ${highest.Address.City}`,
                latitude: highest.Address.Coordinates.LatitudeWGS84,
                longitude: highest.Address.Coordinates.LongitudeWGS84
            },
            null,
            2
        )
    );

    await writeFile(outputPath, JSON.stringify(topTen, null, 2), "utf-8");
    console.log(`Saved top 10 postboxes by elevation to ${outputPath}`);

    try {
        await unlink(checkpointPath);
    } catch {
        // Ignore cleanup issues for checkpoint file.
    }
}

main().catch((error: unknown) => {
    console.error("Failed to determine highest postbox elevation.");
    console.error(error);
    process.exitCode = 1;
});
