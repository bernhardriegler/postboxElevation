# Postbox Elevation (Austria)

Standalone Node.js + TypeScript script to find the highest Austrian postbox (by terrain elevation above sea level) using the Open-Meteo elevation API.

## Files

- `allPostBoxes.json`: Source dataset (Austrian postboxes)
- `getHighestPostBoxElevation.ts`: Main script
- `postboxesByElevation.checkpoint.json`: Auto-created resume file (during processing)
- `postboxesByElevation.json`: Final output (top 10 highest)

## Prerequisites

- Node.js 24+ (you already have this)

## Install

Run once in this folder:

```powershell
cd C:\source\repos\BELLA\playground\postboxElevation
npm install
```

## Run

From this folder:

```powershell
npm run start
```

## Continue / Resume after interruption

If the process stops (network/rate limit/manual cancel), just run the same command again:

```powershell
npm run start
```

The script will detect `postboxesByElevation.checkpoint.json` and continue from the last completed chunk.

## Run with custom arguments

```powershell
node .\getHighestPostBoxElevation.ts <inputPath> <outputPath> [maxPostboxes] [checkpointPath]
```

Examples:

```powershell
# Quick test on first 100 entries
node .\getHighestPostBoxElevation.ts .\allPostBoxes.json .\postboxesByElevation.sample.json 100

# Full run with explicit checkpoint file
node .\getHighestPostBoxElevation.ts .\allPostBoxes.json .\postboxesByElevation.json 13678 .\postboxesByElevation.checkpoint.json
```

## Run from repo root

If you run from `C:\source\repos\BELLA`, use this exact command:

```powershell
node .\playground\postboxElevation\getHighestPostBoxElevation.ts
```

## Output

On success:

- Console prints the highest postbox (key, address, elevation, coordinates)
- Top 10 list is saved to `postboxesByElevation.json`
- Checkpoint file is deleted automatically

## If you want to restart from scratch

Delete checkpoint file, then run again:

```powershell
Remove-Item .\postboxesByElevation.checkpoint.json -ErrorAction SilentlyContinue
npm run start
```

## Notes

- The script already includes retries and backoff for Open-Meteo rate limits.
- The source extraction query (reduced headers) is documented in `getHighestPostBoxElevation.ts`.
