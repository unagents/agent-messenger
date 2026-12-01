# リリース 0.12.3（native client の build し直し）

0.12.2 から、7 パッケージを 0.12.3 に揃えて上げる。source の機能変更は無い。基本の流れ（tarball 作成・publish の順序・broker 切替・ロールバック）は `docs/release-0.11.0.md` と `docs/release-0.12.0.md` と同じ。

## 変更点

- native client（`messenger-client-darwin-arm64` / `messenger-client-linux-x64`）を Perry 0.5.1665 で build し直した（0.12.2 は 0.5.1520）。
- 0.12.2 の長時間稼働で出た CPU・memory の増加と net handle の枯渇（`too many open handles: net handle-id space exhausted`）は、1665 で build した版を Mac で 26 時間並走させた範囲では再現しなかった（原因箇所は未特定）。
- 回避策だった `AGENT_MESSENGER_CLIENT=node` は、通常は要らなくなる見込み。原因が未特定のため、再発した時の回避策として引き続き使える。
