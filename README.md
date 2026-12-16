# micro:bit Car コントローラ

Bluetooth（BLE UART）で micro:bit Car を操作する HTML コントローラです。

| ファイル | 内容 |
|---|---|
| `index.html` | コントローラ画面（PC / Android / iPhone） |
| `microbit/main.ts` | micro:bit に書き込むプログラム（MakeCode JavaScript） |

## 1. micro:bit 側の準備（MakeCode）

1. https://makecode.microbit.org で「新しいプロジェクト」を作る
2. 「拡張機能」から **bluetooth** を追加する（radio を削除してよいか聞かれたら「はい」）
3. 右上の歯車 →「プロジェクトの設定」→ **「No Pairing Required（ペアリング不要）」** を選んで保存
4. 上部で「JavaScript」に切り替え、`microbit/main.ts` の中身を全部貼り付ける
5. ダウンロードして micro:bit に書き込む → LED に `S` が出れば待機中

### 調整項目（`main.ts` の先頭）

| 設定 | 意味 |
|---|---|
| `LEFT_REVERSE` / `RIGHT_REVERSE` | 前進で逆に回る車輪があれば `true`/`false` を入れ替え |
| `LEFT_TRIM` / `RIGHT_TRIM` | 停止時にじわじわ回る場合の補正（`RELEASE_ON_STOP=false` のとき） |
| `LINE_ON_BLACK` | 黒線の上でセンサが返す値の初期値。コントローラの「ライントレース」タブでも切替できます（左右入れ替え・曲がる強さも同様） |
| `STOP_DISTANCE` / `AVOID_DISTANCE` | 停止距離 10cm / 回避開始距離 20cm |

本体ボタン：**A = 停止**、**B = 自動回避スタート**（コントローラなしで動作確認できます）。

## 2. コントローラを開く

Web Bluetooth は **HTTPS（または PC のローカルファイル）** でしか動きません。

| 端末 | ブラウザ | 開き方 |
|---|---|---|
| Windows / Mac / Chromebook | Chrome または Edge | `index.html` をダブルクリックでも可 |
| Android | Chrome | HTTPS で公開した URL を開く |
| iPhone / iPad | **Bluefy**（App Store 無料） | Safari・iOS版Chrome は非対応。Bluefy で URL を開く |

公開URL（スマホ・PC共通）: **https://yurushig-sys.github.io/microbit-car/**

## 3. 使い方

1. 「接続」→ 一覧から `BBC micro:bit [xxxxx]` を選ぶ（micro:bit の LED に ✓）
2. タブでモードを選ぶ
   - **リモコン**：ジョイスティック（PC は矢印キー / WASD、スペースで停止）
   - **ライントレース**：センサ2個を両方とも黒線の上に置いて「スタート」。レベル1=見失ったら停止／2=直前の旋回方向に回って探す／3=逆方向も探し、なければ停止
   - **自動回避**：「スタート」で障害物を避けながら走り回る
3. 速度スライダーで最高速度、赤い **STOP** で即停止

### 安全機能

- リモコン・ライントレース：前方 **10cm 以内**に障害物があると停止（リモコンは後退・その場旋回だけ可能）
- リモコンの信号が 0.7 秒途絶える／Bluetooth が切れる → 自動停止
- アプリを裏に回すと停止

## 通信仕様（UART、改行区切り）

| 方向 | コマンド | 意味 |
|---|---|---|
| → micro:bit | `M,n` | モード 0=停止 1=リモコン 2=ライン 3=回避 |
| → micro:bit | `D,l,r` | 左右速度 -100〜100 |
| → micro:bit | `V,n` | 自動モードの速度 0〜100 |
| → micro:bit | `L,b,s,k,v,r` | ライン設定 黒線の値(0/1)・左右入替(0/1)・最大ステアリング・レベル1〜3・切り増し速さ |
| ← micro:bit | `T,距離,左,右,モード,状態,ステアリング` | 250ms ごとの状態（状態 0=通常 1=障害物停止 2=ライン探索中 3=見失い停止） |

## 注意

- HC-SR04 を 5V で使う場合、ECHO は 5V 出力なので分圧（例: 1kΩ+2kΩ）してから P15 へ。3.3V 対応の HC-SR04P / RCWL-1601 なら直結可。
- サーボは電流が大きいので、micro:bit の 3V ではなく電池ボックス等から給電し、GND を共通にしてください。
