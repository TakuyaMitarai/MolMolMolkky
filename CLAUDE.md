# CLAUDE.md

このリポジトリで作業する際のガイド。**Super Mölkky** — SwiftUI 製モルックアプリ
（`../superMolkky`）を Vue に移植し、GitHub Pages で運用する Web アプリ。

## アプリ概要

モルック（Mölkky）の対戦スコア記録 ＆ 個人成績の統計アプリ。複数チーム・複数プレイヤーで
対戦し、各投擲を記録して投げ方別の統計を可視化する。

### モルックのルール（ゲームロジックの基準）
- 目標 **50 点**。1投で 1〜12 点、または失投(0)。
- 加点で **50 超過 → 25 点に戻る**。**ちょうど 50 で勝利**。
- **失投3連続でそのチームは脱落**（現ゲーム得点0・脱落フラグ）。
- 残り1チームになればそのチームの勝利。
- 50到達時の勝者は **cumulativeScore（過去ゲーム合計＋現ゲーム）が最大のアクティブチーム**。
- チーム内は全チーム一巡ごとに「最後に投げてからのターン数が最大」のプレイヤーを自動選択（手動切替も可）。
- ちょうど50で勝利した投擲も `turnHistory` に記録され、スコアボードに表示される。
- 連戦: ゲーム終了 → チーム順序を再設定 → 次ゲーム（gameNumber++、累計は保持）。
- **同じチームで得点をリセット**: ゲーム終了時のもう一つの続け方。チームとプレイヤーはそのまま、
  ゲーム得点・過去ゲーム結果・累計をすべて 0 に戻し、**順番決め画面から** gameNumber=1 で再開する
  （`resetWithSameTeams`）。終了した対戦は `finishGame` と同様に `gameHistory` へ保存してから
  新しい `GameRecord` に差し替える（`store.restartWithSameTeams`）。投擲の統計レコードは消えない。
- **Undo（進捗順）**: スナップショットではなく、**ゲーム進捗上の最後の投擲**（全チームの中で
  `TurnRecord.seq` が最大＝最新のターン）を1つ取り消す（`undoLastThrow`）。`seq` は投擲ごとの単調増加
  インデックス（古い保存データには無いので timestamp でフォールバック）。Undo は `store.currentGame` 由来の
  ターン履歴から計算するため、**統計画面へ遷移して戻っても消えない**。3ターン前を編集した直後に Undo しても、
  編集ではなく進捗上の直前投擲が戻る。取り消したターンが統計レコード(`throwRecordId`)を持てば連動削除。
- **ターン↔統計の紐付け**: 詳細記録を保存した登録ユーザーの投擲は、`TurnRecord.throwRecordId` で
  対応する `User.throwRecords` のレコードと結び付く。編集時はそのレコードを上書き、Undo時は id 基準で削除し、
  統計レコードを持たない投擲（ゲスト・詳細スキップ）は誤って消さない。
- **統計のゲーム別表示**: 対戦中に保存した `ThrowRecord` は `matchId` / `matchDate` / `gameNumber`
  を持つ。統計画面は「これまでの統計」（従来の投げ方×距離）と「対戦ごとの成功率」と「モデル」の3タブ
  （モデルはデモ版の学習モデルの成績、下の「学習モデル」参照）。
  **対戦（match）＝ 1つの `GameRecord`**。連戦の第1〜Nゲームはまとめて1つ、「同じチームで得点をリセット」
  やホームで終了すると別の対戦になる。
  タグの無い古い記録は残っている `turnHistory` の `throwRecordId` から逆引きし、それでも不明なら
  「ゲーム外の記録（練習など）」にまとめる（`lib/gameStats.js`）。
  投げ方の行をタップすると、その対戦分の記録でいつもの棒グラフ（`components/ThrowChart.vue`、
  「これまでの統計」と共通）が開閉する。
- **投擲編集**: スコアボードの確定済みマスをタップ→編集モーダル（`editTurn`）。
  編集後は全チームを `turnHistory` から再計算し、ライブと**同じルール**で失投3連続＝脱落を判定。
  勝敗（50到達/最後の1チーム）も再評価し、勝ち投げを消せばゲームは未終了に戻る。
  - **登録ユーザー＋記録ありのターン**: 元の投擲記録（投げ方・距離・成功/失敗・得点）を
    **プリフィル表示**し、全項目を編集して統計レコードを**上書き**できる。失投(0)・ガシャの分岐も
    `ThrowDetailsModal` と同様に再現。詳細は `TurnRecord.details` に保持され、スナップショットに
    含まれるため Undo で得点・詳細とも元に戻る。
  - **ゲスト/記録なしのターン**: 得点/失投のみの簡易編集。

### デモ版（手動マッピング）
- ホーム画面の「デモ版（手動マッピング）」スイッチ（`store.demoMode`、localStorage に保存）。
  **オフのときは今までの動きのまま**。要件定義書 §15 に対応。
- 座標は **投げる位置（モルッカーリ中心）を (0, 0)**、前方 +y、右 +x、単位 m（`lib/field.js`）。
  初期配置は最前列が **4 m**（身内のルール）、スキットル間隔 6 cm。
- 対戦画面に「フィールド｜得点板」の切り替え。フィールドでは候補（勝率の高い順に3つ、タップで
  下の地図の的に印）を出す（`DemoFieldPanel`、地図は持たない）。候補は `lib/strategy.js` の簡略 L3
  （3ターン先読みのモンテカルロ、相手と自分の後の手は単純な決まり、状態ごとに固定シードで毎回同じ結果）。
  **各ゲームの最初の1投はガシャなので候補を出さない**（`isOpeningThrow`）。**狙いは投げる前には選ばない。**
- 得点の入れ方（デモ）: 得点キーの代わりに**地図（今の12本の位置）で倒れたピンをタップして選ぶ**
  （複数可、全選択／全解除あり）→「決定」。1本ならその番号、複数本なら本数が得点。地図の下に
  「記録」スイッチと失投ボタン。失投ボタンは位置を聞かない。デモがオフなら今までの得点キー。
- 決定のあと `DemoMappingSheet`。**狙いはどの投擲でも選べる**（1本・複数本・失投）:
  - 狙いの種類は **1本狙い**（＝一品狙い、1本）か **複数ピン狙い**（狙ったピンを地図でタップ、
    選んだ本数 k ＝何本狙い、k ≥ 2）。
  - 成功: 1本狙い＝狙った1本だけが倒れた。複数ピン狙い＝**ちょうど k 本倒れた**（どの k 本でも k 点）。
  - 1本 → 1本狙い（そのピン）として置く画面へ。「狙いを変える」で狙いの画面（種類・地図・成否）。
  - 複数本 → まず狙いの画面（最初は複数ピン狙い＝倒れたピン全部）か「記録しない」→ 倒れたピンを置く。
  - 失投（記録オン）→ 狙いの画面（種類・地図）と投げ方だけ。最初の1投の失投はガシャ扱いで何も聞かない。
  - **「ガシャ」は各ゲームの最初の1投（初期盤面）だけの言葉**。
  - 最初の1投 → ガシャ固定（狙い＝12本全部）、位置だけ。
  - 投げ方の選択は**いつも横投げから始める**（前の選択を引き継がない、`defaultTypeName`）。
  - 1本のときはそのピンだけ動かせる。複数本のときは全部動かせる（倒れていないピンは色を変えず、
    押されて動いた分を直せる。記録では `pushed`）。選び直さずにそのままドラッグ（10 cm 吸着）。
- 成否（`coordSuccess`）: ガシャは1本でも倒れれば成功。複数ピン狙いは倒れた本数＝狙った本数で成功
  （狙いの無い古い複数ピンは成否なし）。複数ピン狙いは統計の成功率（命中率）には入れない（`isRated`）。
  それ以外は「倒れたのが1本だけで、それが狙い」のときだけ成功。座標つきの記録は
  得点板の修正でも成否を手で変えられない。古い保存データは保存形式の番号（`schema`、今は 2）が
  古いときに1回だけ直す（`lib/migrate.js`）。CSV の読み込みは毎回直す。
- 座標つきの記録の `aimKind`: `single`（1本狙い）／`multi`（複数ピン狙い、`aim.pins` = 狙った k 本。
  古い記録は `aim` なし）／`break`（ガシャ）。0点の記録は `fallen: []`（CSV でも空の列を空リストで読む）。
  `fieldBefore` = 投げる前の12本すべての位置（狙いからの差分ベクトルを作るため）。
- 地図の最初の表示（`pickView`）は右側を広めに取り、ピンが右上の＋／−ボタンに隠れないようにする。
- `FieldMap`: ＋／−ボタン・2本指・ホイールで拡大、拡大中はドラッグで移動。ピンの半径は拡大に
  合わせて 9〜22 px（およそスキットル間隔の半分）。ピンを置く地図は `bounds` で最初の縮尺のまま
  **15 m 先・左右 15 m**（`FIELD_LIMIT`）までスライドでき、ピンを端へ運ぶと地図も一緒に動く。
  地図にはモルッカーリ（72 cm）と、棒の中心が離れる範囲 x = −6〜+47 cm を描く。
- 投げ方: 旧「飛ばし」は **低弾道飛ばし**、新しく **高弾道飛ばし**（`lib/throwTypes.js`）。
  古いデータの「飛ばし」は読み込み時に低弾道飛ばしへ書き換える。
- 低弾道飛ばしの通り道（`canLowFly`）: 棒の中心を x = −6〜+47 cm のどこか（1 cm 刻み）から離し、
  狙うピンを通って 20 m 先まで、幅 28 cm（棒 22 cm＋左右 3 cm）。ほかのピンが少しでもかかる
  （縁が線から 14 cm 以内）なら、その離し位置は使えない。1か所でも通れば候補に入れ、全部ふさがれて
  いれば低弾道飛ばしの候補から外す。高弾道飛ばしには条件なし。
- 候補の投げ方は、その人がよく使う2つ＋低弾道・高弾道の飛ばし。全員の投擲が 300 投以上になったら、
  全体の 1% 未満の投げ方は外す。候補は各ピンへの1本狙いと、**ピンのまとまりへの k 本狙い**
  （`pinGroups`: 各ピンから、まとまりにいちばん近いピン（縁どうし 20 cm 以内）を1本ずつ足す。
  k = 2〜6、50 を超える k は出さない。飛ばし以外の投げ方）。k 本狙いは k と投げ方ごとに
  「ちょうど k 本」の確率が高い2つだけ先読みする（`pruneGroups`）。パネルは**違う的を3つ**、
  それぞれいちばん勝率の高い投げ方で出す（差が 3 ポイント以内なら普段の投げ方を優先、`distinctTargets`）。
  表示は「9番」「3本狙い（2・3・5）」、地図の印は狙ったピン全部。
- 1投の再現（`strategy.js`、要件定義書 §8 の方法論）。**狙った投擲の結果は3つ: 成功／0点／それ以外**。
  確率は下の学習モデル（`lib/learning.js`）が出す。記録が無いうちは決め打ちの式（スタート値）と同じ値:
  - 届く率 r ＝ その人の成功率 ÷（1 − その人がふだん狙ったピンの込み具合 `crowdBase`。
    記録の fieldBefore から出す）、上限 97%。記録の無い人は距離だけの仮の曲線（`defaultHitRate`）。
  - 1本狙い（n）: 成功 r(1−c)・0点 (1−r)(1−m)・それ以外 r·c + (1−r)·m
    （c = n に当てたとき周りを巻き込む率、m = n を外したとき近くのピンに当たる率、仮に 45%）。
    それ以外のとき: n も倒れたか（r·c ÷ それ以外）→ 周りのピン → 倒れが広がる（「n だけ」「0本」は引き直す）。
  - k 本狙い: 一番手前のピン（front）に届けばそこから倒れが広がり、届かなければ近くのピンに当たるかも、
    という物理の再現で、成功（ちょうど k 本）・0点・それ以外の割合を出す（`groupOutcomes`、200 回、
    盤面ごとに固定の乱数）。スタート ＝ r × 当たったとき ＋ (1−r) × 外れたとき（`mixStart`）。
    1投では3つの結果をモデルで引き、中身は物理の再現を結果に合うまで引き直す（`multiFall`）。
  - 候補ごとに、その1投が「成功／それ以外／0点」になる割合を数えて理由の文に出す
    （「12だけ31%・それ以外61%・0点8%」「ちょうど3本40%・それ以外52%・0点8%」）。
  - 倒れの広がり（スタート値は `lib/physics.js`）: 倒れたピンは投げた向きに倒れ、20 cm まで届く。
    投げた向き＝棒を離す範囲の真ん中 (x = +20.5 cm) から狙いへ。真正面は当たりやすく、横は弱く、
    後ろへは倒れない。
  - 候補どうしは同じ乱数で比べる（200 回、1回ごとに乱数の種を分ける）。勝ち＝そのゲームで勝つこと
    （累計は見ない）。先読みの中の決まった手（相手・自分の後の手）は速さのため届く率だけで選ぶ。
- **学習モデル**（`lib/learning.js`、要件定義書 §8。サーバーなし・ブラウザの JS だけ）:
  - どれも「スタート値（上の決め打ちの式）＋補正」のロジスティック回帰。w = 0 ならスタートと同じ。
    オンラインのニュートン法で1投ずつ学ぶ。作り直し＝座標つきの記録を日時順に流し直す。
    - `single`（人×投げ方）: 1本狙いの **成功／0点／それ以外**（3値、`predict3`/`learn3`、
      π_k ∝ exp(log(スタート_k / スタート_それ以外) + w_k·x)、λ = 10）。特徴は距離と周りのピンの
      込み具合・前後・左右（込み具合は v/(1+v) でつぶして 0〜2 程度に収める。大きいと1投で極端に動く）。
    - `multi`（人×投げ方）: k 本狙いの **成功（ちょうど k 本）／0点／それ以外**（3値、λ = 10）。
      特徴は狙ったまとまりの距離・本数・詰まり具合・投げる向きに対する横幅・近くのほかのピン（`groupContext`）。
    - `failTarget`（人×投げ方、λ = 4）: 1本狙いの「それ以外」のとき、狙いも倒れたか。
    - `failPin`（人×投げ方、λ = 4）: 1本狙いの「それ以外」のとき、狙いの周り 60 cm 以内の各ピンが
      倒れたか（狙いが倒れたかどうかで別の重み）。
    - `spread`（投げ方別・全員共通）: 倒れたピンの近く（縁どうし 45 cm 以内）の各ピンに倒れが
      伝わったか。**1本以上倒れた投擲はすべて使う**（1本だけの投擲も「伝わらなかった」例になる。
      ガシャは除く）。どのピンから伝わったかは分からないので noisy-OR（倒れた各ピンから独立に
      伝わる）で学ぶ。棒が最初に当たったピン（1本狙いは狙い、k 本狙いは一番手前）はもと（source）には
      なるが、例にはしない。横投げの棒が真横のピンに直接当たる分なども、ここで「伝わった」として学ぶ。
  - 人ごとのモデルは新しい記録を重く（半減期 100 投）。全員のモデル（scope `*`）は全員の記録で学ぶ。
  - その投げ方を **20 投** 記録したら本人のモデル、それまでは全員のモデル（`SWITCH_AT`、`modelsFor`）。
    1本狙いの系統（single/failTarget/failPin）は1本狙いの数、multi は複数ピン狙いの数で数える。
    ゲストは全員のモデル。
  - store: `ensureModels`（必要になったら作る）、座標つきの記録を足すと `teachModels` で1投だけ学ぶ。
    消す・直す・CSV 読み込み・ユーザー削除では `invalidateModels`（作ってあれば作り直し）。
  - モデルの CSV（`modelsToCsv`/`parseModelsCsv`、統計の「モデル」タブで書き出す・読み込む）:
    `kind,scope,throwType,dim,samples,throws,lambda,gamma,weights,precision,trainedUntil`。
    読み込んだモデルは `molmolmolkky:models`（localStorage）に置き、その `trainedUntil` より新しい
    記録だけを続きとして学ぶ。「読み込んだモデルを外す」で記録だけからの作り直しに戻る。
  - 成績（`evaluation`）: 各例を**学ぶ前に**予測して、対数損失と較正（予測 5 区切り × 実際の割合）を
    学習モデルとスタート値の両方で数える。3値のモデルは「成功」と「0点」をそれぞれ残りと比べて数える
    （`singleA`/`singleZ`/`multiA`/`multiZ`）。「モデル」タブ（`components/ModelReport.vue`）が投げ方ごとに
    表示し、10 件未満は「まだ記録が少ない」。人ごとに1本狙い・複数ピン狙いの投数と本人のモデルか
    全員のモデルか（あと何投か）も出す。古い形式のモデル CSV（`success` など）は読み込まない。
- `GameRecord.field` = 最新の12本の位置、`TurnRecord.fieldBefore` = その投擲の前の位置
  （Undo で戻す）。次のゲーム・リセットでは `field = null` → 画面が初期配置を置く。
- 座標つきの投擲記録: `distanceSource:'coord'`、`aim {pins,x,y}`、`fallen`、`moves`
  （from/to と投げた方向に沿った分・横の分）。**距離 = (0,0) と狙いの2点間の距離**。
  座標のない旧記録は手で選んだ距離のまま（`distanceSource` なし）。統計の棒グラフは整数 m に丸める。
- 腕前モデル `lib/skill.js`: 投げ方×距離の命中率（カーネル平滑＋縮小推定 m=10、遠いほど下がる
  よう単調化）、失投率、投げ方別の移動距離、ガシャの平均本数。ゲストは全員の平均。
  命中＝**成功**（倒れたのが狙いの1本だけ）。複数ピン・ガシャは入れない。
  いちばん使う投げ方は平均プレイヤーへ、ほかの投げ方はその人のいちばん使う投げ方へ寄せる
  （投げたことのない投げ方が、普段の投げ方より良く見えないように）。

## アーキテクチャ

- **Vue 3**（Composition API / `<script setup>`） + **Vite** + **Pinia** + **Vue Router**。
- ルーターは **hash history**（`createWebHashHistory`）。GitHub Pages でリロード時の 404 を回避するため。
- スタイルは **プレーンCSS**。グローバルテーマ `src/assets/styles/theme.css`
  （空色 `--sky` × 白 × 紺 `--navy` の3色。詳細は「レスポンシブ / デザイン」）。

```
src/
  main.js                 エントリ（Pinia/Router/theme.css）
  App.vue                 .app-frame(全画面の空色) > .app-shell(モバイル幅) のレスポンシブ枠
  router/index.js         hash ルーティング
  stores/dataStore.js     DataManager 相当（state + actions、localStorage 自動保存、CSV I/O）
  lib/                    UI から独立した純粋ロジック
    models.js             ファクトリ関数（User/Team/Player/GameRecord/...）と既定投げ方
    throwTypes.js         ロジックが使う投げ方の名前（ガシャ・低弾道飛ばし・高弾道飛ばし）
    migrate.js            古い保存データ・CSV を今の決まりに直す（飛ばし→低弾道飛ばし、成否）
    gameEngine.js         モルックのルール（純関数。recordScore / resetWithSameTeams など）
    teamLabel.js          チーム表示名（全プレイヤー名を & で連結）
    recommendations.js    スキットル推薦
    gameStats.js          統計「対戦ごとの成功率」タブの集計（対戦単位、ガシャは平均本数）
    field.js              デモ: 座標（投げる位置 = (0,0)）、初期配置、2点間の距離、移動、吸着
    physics.js            デモ: 学習モデルのスタート値（倒れの広がり、投げた向き、巻き込み）
    skill.js              デモ: 投擲記録からの腕前モデル（平均プレイヤーへの縮小推定）
    learning.js           デモ: 学習モデル（オンラインのロジスティック回帰、noisy-OR、成績、モデル CSV）
    strategy.js           デモ: 候補ごとの勝率（簡略 L3 モンテカルロ）と理由の文
    csv.js                単一CSV の直列化/パース（RFC4180 風）
    persistence.js        localStorage load/save/clear（読み込んだモデルは別キー）
  views/                  画面（ルートに対応）
  components/
    AppIcon.vue           線画アイコン集（絵文字は使わない。アイコンはすべてここ）
    PageHeader.vue        各画面共通の上部バー（左に戻る、タイトル）
    BottomSheet.vue       全モーダル共通の下から出るシート（タイトル固定・中身スクロール・フッター固定）
    ConfirmDialog.vue     確認/お知らせダイアログ（ブラウザの confirm()/alert は使わない）
    DistancePicker.vue    距離 4〜12m の1タップ選択
    SkittleFormation.vue  ホームの紋章（スキットル12本の初期配置）
    TeamOrderModal.vue    投げる順番（矢印で入替 / シャッフル演出）
    ThrowDetails / EditTurn / PlayerSelection / Recommendations … 各モーダル
    FieldMap.vue          デモ: 上から見た地図（SVG、座標は m）。editable でピンを置ける
    DemoFieldPanel.vue    デモ: 候補・地図・狙い・投げ方
    DemoMappingSheet.vue  デモ: 得点後に動いたピンを置き、倒れたピンと狙いを決める
    ModelReport.vue       統計「モデル」タブ（学習モデルの成績・較正の図・モデル CSV）
```

### 元 Swift ファイル → Vue 対応表
| Swift | Vue |
|---|---|
| DataManager.swift | `stores/dataStore.js` ＋ `lib/*.js` |
| ContentView.swift | `views/HomeView.vue` |
| UserRegistrationView.swift | `views/UserRegistrationView.vue` |
| GameSetupView.swift | `views/GameSetupView.vue` |
| TeamOrderSelectionView.swift | `components/TeamOrderModal.vue` |
| GameView.swift | `views/GameView.vue` ＋ `components/PlayerSelectionModal.vue` |
| ThrowDetailsView.swift | `components/ThrowDetailsModal.vue` |
| RecommendationsView.swift | `components/RecommendationsModal.vue` |
| StatisticsView.swift | `views/StatisticsView.vue` |
| ThrowTypeManagementView.swift | `views/ThrowTypeManagementView.vue` |
| ThrowRecordingView.swift | `views/ThrowRecordingView.vue` |

## 永続化モデル（重要）

Swift は端末の Documents に JSON 保存していたが、GitHub Pages にはファイルシステムが無い。
2層で代替する:

1. **localStorage（自動保存）** — `persistence.js`。users / currentGame / gameHistory /
   throwTypes をキー `molmolmolkky:v1` に保存。リロードしても状態を失わない透過的キャッシュ。
   store の各 mutating action が `persist()` を呼ぶ。
2. **単一CSV（明示的・可搬）** — `csv.js`。ホーム画面の「エクスポート/インポート」。
   端末/ブラウザをまたいで戦績を持ち運ぶための公式手段。
   - **インポートはマージ（非破壊）**: `mergeUsers` がユーザー名で突き合わせ、投擲記録は
     `recordKey`（日時＋投げ方＋距離＋得点＋成否＋メモ）で重複判定して新規分のみ追加。
     CSVに無い既存ユーザーは保持。上書きが必要なら `replaceFromCsv` を使う。

### CSV 仕様（範囲＝ユーザー＋投擲記録）
ヘッダー: `name,registrationDate,recordDate,throwTypeName,distance,score,isSuccessful,notes,matchId,matchDate,gameNumber,distanceSource,aimPins,aimX,aimY,fallen,moves,fieldBefore,aimKind`
- 1行＝1投擲記録。
- 末尾3列はその投擲のゲーム（`GameRecord.id` / `GameRecord.date` / 第Nゲーム）。練習の記録は空。
  3列が無い古い CSV もそのまま読める。
- その後ろ6列は座標（デモ版の記録だけ。手動の記録は空）。`aimPins`/`fallen` は空白区切りの番号、
  `moves` は `n:f|p:x0,y0>x1,y1` を `;` でつなぐ（f = 倒れた、p = 押されて動いた）。
  `fieldBefore` は投げる前の12本を `n:x,y` で `;` でつなぐ。`aimKind` は single／multi／break。
- 投擲ゼロの登録ユーザーは `recordDate` 以降が空の「ユーザーのみ行」で1行出力し、復元時も保持。
- 日付は ISO 8601。カンマ/引用符/改行は RFC4180 風にクォートエスケープ。
- `gameHistory` とカスタム投げ方は CSV 対象外（localStorage のみ）。

## レスポンシブ / デザイン

### 色（3色のみ）
- ベースは **空色 `#8ECAE6`（`--sky`）・白 `#FFFFFF`・紺 `#1D3557`（`--navy`）** の3色。
  それ以外の値（`--sky-50〜300`、`--ink-2`、`--line` など）はすべてこの3色を白と混ぜた濃淡で、
  `theme.css` の先頭に定義している。**新しい色相（赤・黄・緑など）は足さない。**
- 状態は色ではなく **形・塗り・言葉** で表す: 失投は得点板で `×`、失投回数は塗りつぶした丸、
  脱落は「脱落」タグと取り消し線、勝者はトロフィーのアイコンと「勝ち」タグ。
- コントラスト: 紺×白 12.5:1、紺×空色 6.9:1。**空色の上に白文字は置かない**（1.8:1）。

### 文字・アイコン
- 英数字は同梱フォント **Jost**（`@fontsource-variable/jost`、外部通信なし）、日本語は端末のゴシック。
- **絵文字は使わない。** アイコンは `AppIcon.vue` の線画に追加して使う。

### レイアウト
- スマホ最優先。`.app-shell`（`max-width:430px`）を中央寄せし、PC では空色の背景の上に同じ幅で表示。
- 各画面は `.page`（上部固定 → `.page-body` がスクロール → 下部固定）。`.app-shell` 自体はスクロールしない。
- セーフエリア（`env(safe-area-inset-*)`）は各画面の上下バーが自分で余白を取る。`100dvh` 対応。
- 対戦画面は **「投げる人」を上に、得点キーとメニューを下に固定**（`.game-top` / `.dock` / `.actions`）。
  チーム数が多いときや背の低い画面では間（累計カードと得点板）だけがスクロールし、次に投げるチームの
  カードと行が見えるよう自動で送る（`followCurrentTeam`）。
- 得点キーは **スキットルの初期配置**（7 9 8 / 5 11 12 6 / 3 10 4 / 1 2、ホームの紋章と同じ）で並べる
  （`.rack`。半キー幅の列で各段をずらす）。投擲詳細スイッチと失投ボタンは最前列の左右に置く。
- 累計カードは **このゲームの得点を大きく**、累計を下の小さな枠に出す。
- 得点板は横スクロール。次に入力するマスが見えるよう自動で送る（`scrollBoardToCurrent`）。
- モーダルは `BottomSheet`、確認は `ConfirmDialog` に統一。
- 動きは「操作への返事」に限る。唯一の演出は **順番シャッフル**（カードを裏返して束ね、
  数回切ってから番号の枠へ配って表に返す）。結果は演出の前に Fisher–Yates で確定している。
  `prefers-reduced-motion` では演出を省いて結果だけ反映する。

## 開発コマンド

```bash
npm install      # 依存インストール
npm run dev      # 開発サーバ（Vite）
npm run build    # 本番ビルド → dist/
npm run preview  # ビルド成果物のプレビュー
npm run test     # Vitest（gameEngine / csv / strategy / learning などのユニットテスト）
```

## デプロイ（GitHub Pages）

- `.github/workflows/deploy.yml` が `main` への push で `npm ci && npm run build` し、
  `dist` を GitHub Pages（公式 Pages Actions）へ公開。
- リポジトリ設定 → Pages → Source を **GitHub Actions** にする。
- 公開 URL: `https://<user>.github.io/MolMolMolkky/`。
- **注意**: `vite.config.js` の `base` は **リポジトリ名と一致**させること
  （現在 `/MolMolMolkky/`）。リネーム時は要更新。

## コーディング規約

- Vue は `<script setup>` + Composition API。
- ゲームのルールや CSV など**ロジックは `lib/` に純関数**で置き、UI（views/components）から分離する。
  新しいルール変更はまず `lib/gameEngine.js` に入れ、必要なら `__tests__` にテストを追加。
- 状態は Pinia store 経由でのみ更新し、変更後は `persist()` で localStorage 同期。
- UI は `theme.css` の共通クラス（`.btn` `.chip` `.seg` `.pin-key` `.card` `.field` など）を使い、
  画面ごとの `<style scoped>` には固有のレイアウトだけを書く。色は必ず CSS 変数で指定する。
- 日付は ISO 文字列、ID は `crypto.randomUUID()`。
