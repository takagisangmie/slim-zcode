# Local verification · 4.2.0-slim.1

Go 1.27.4 on Windows amd64, `CGO_ENABLED=0`. The module graph contained only `zcode`. The executable printed `slim-zcode 4.2.0-slim.1`.

| Target | Bytes | MiB | Checks |
|---|---:|---:|---|
| windows-amd64.exe | 11,902,512 | 11.35 | vet, native tests, verified rg overlay |
| linux-amd64 | 7,569,568 | 7.22 | vet, test compilation, Linux execution under WSL |
| linux-arm64 | 7,012,512 | 6.69 | vet, test compilation, build |
| darwin-amd64 | 7,734,096 | 7.38 | vet, test compilation, build |
| darwin-arm64 | 7,174,978 | 6.84 | vet, test compilation, build |

The two ARM64 builds came in slightly below 7 MiB. Windows SHA-256 for this local toolchain was `503847bd22a344864aaecd48abf077883f113526119df1afc28bc98689351e45`. Release builds with other toolchains can differ.

| Suite | Passed, including subtests | Failed | Skipped |
|---|---:|---:|---:|
| Windows default PATH | 50 | 0 | 0 |
| Windows System32 and Windows PowerShell only | 50 | 0 | 0 |
| Linux amd64 | 53 | 0 | 0 |

Run `./scripts/fetch-rg.ps1` then `./scripts/verify.ps1` from PowerShell 7. Both Windows runs use `ZCODE_CLONE_BIN` pointing at the packaged executable. The additional Linux check ran each compiled suite in the Linux environment.

```sh
cd .build/linux-amd64
export ZCODE_CLONE_BIN="$PWD/slim-zcode"
for suite in *.test; do
  "./$suite" -test.count=1 -test.v -test.timeout=90s || exit 1
done
```

The scheduler test observed ten overlapping readers and an exclusive writer. Windows killed a live descendant via a Job Object. Linux process-group tests exercised cancellation, explicit close and shell exit. For OpenAI chat, Responses and Anthropic, changes to the leading system and tools were **0/0** during instruction updates and removal before compaction. These are serialized-request comparisons with local fixtures. The checks do not measure live provider cache hits, billing, physical terminal behavior or remote CI.

