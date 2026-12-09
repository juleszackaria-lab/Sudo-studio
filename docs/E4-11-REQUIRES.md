# E4-11 - requires de `sudo-agent/src/loop.js` (genere)

Genere par `node scripts/ci/loop-requires.js --sortie docs/E4-11-REQUIRES.md`.
`ref` = nombre de references dans le corps du fichier ; `0` = mort prouve.

| ligne | require | ref | etat |
|---|---|---|---|
| 59 | `fs` <- `fs` | 11 | appele |
| 60 | `path` <- `path` | 10 | appele |
| 61 | `execFileSync` <- `child_process` | 1 | appele |
| 62 | `probeProvider` <- `./providers` | 2 | appele |
| 62 | `streamChat` <- `./providers` | 3 | appele |
| 62 | `chatOnce` <- `./providers` | 6 | appele |
| 62 | `waitForRuntime` <- `./providers` | 3 | appele |
| 62 | `runtimeDeadline` <- `./providers` | 2 | appele |
| 62 | `countTokens` <- `./providers` | 1 | appele |
| 63 | `classifyAction` <- `./intent` | 1 | appele |
| 64 | `smallpath` <- `./smallpath` | 4 | appele |
| 65 | `executeTool` <- `./tools` | 8 | appele |
| 65 | `toOpenAISchema` <- `./tools` | 1 | appele |
| 65 | `ensureSeriesCheckpoint` <- `./tools` | 2 | appele |
| 65 | `saveRunSidecar` <- `./tools` | 1 | appele |
| 66 | `quotas` <- `./quotas` | 10 | appele |
| 71 | `routerMod` <- `./router` | 4 | appele |
| 72 | `platformMod` <- `./platform` | 3 | appele |
| 73 | `loadProjectRules` <- `./permissions` | 1 | appele |
| 74 | `diffSnapshot` <- `./checkpoints` | 1 | appele |
| 75 | `maskSecrets` <- `./journal` | 3 | appele |
| 76 | `plan` <- `./plan` | 36 | appele |
| 77 | `orch` <- `./orch` | 3 | appele |
| 78 | `specMod` <- `./spec` | 4 | appele |
| 79 | `jobMod` <- `./job` | 8 | appele |
| 80 | `resumeMod` <- `./resume` | 4 | appele |
| 81 | `calcMod` <- `./calc` | 2 | appele |
| 82 | `modes` <- `./modes` | 6 | appele |
| 83 | `prereq` <- `./prereq` | 2 | appele |
| 84 | `msgs` <- `./msgs` | 10 | appele |
| 85 | `profiles` <- `./profiles` | 13 | appele |
| 86 | `capabilities` <- `./capabilities` | 2 | appele |
| 87 | `delegationMod` <- `./delegation` | 4 | appele |
| 93 | `compressMod` <- `./compress` | 3 | appele |
| 94 | `verifyMod` <- `./verify` | 1 | appele |
| 95 | `mcpMod` <- `./mcp` | 3 | appele |
| 96 | `skillsMod` <- `./skills` | 3 | appele |
| 97 | `agentsMod` <- `./agents` | 3 | appele |
| 98 | `commandsMod` <- `./commands` | 1 | appele |
| 99 | `recovery` <- `./recovery` | 4 | appele |
| 100 | `guidedMod` <- `./guided` | 2 | appele |
| 101 | `editMod` <- `./editReliable` | 1 | appele |
| 102 | `recipes` <- `./recipes` | 2 | appele |
| 103 | `extMod` <- `./extensions` | 7 | appele |
| 104 | `pmap` <- `./projectmap` | 9 | appele |
| 105 | `resolvePath` <- `./resolvePath` | 1 | appele |

Requires inline (dans une fonction, non juges ici) : 19 (ligne 127 `os`, ligne 169 `./platform`, ligne 535 `./p70/env`, ligne 568 `./p70/fast`, ligne 569 `./p70/timing`, ligne 589 `./capabilities2`, ligne 612 `./capabilityRegistry`, ligne 615 `./p70/intent`, ligne 676 `./p70/platform-route`, ligne 757 `./capabilities2`, ligne 809 `./extensionsGuide`, ligne 1017 `./biz`, ligne 1496 `fs`, ligne 1507 `fs`, ligne 1795 `./msgFr`, ligne 2871 `./stateDir`, ligne 2987 `path`, ligne 2988 `fs`, ligne 3343 `./p70/verified`)

Morts prouves : **aucun**.
Consequence : rien n a ete archive (on n archive que ce qui est prouve mort).
