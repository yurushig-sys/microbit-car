/**
 * micro:bit Car  ― BLE UART コントローラ対応プログラム（MakeCode JavaScript）
 *
 * ハード構成
 *   P0  : 左 回転サーボ（連続回転）
 *   P1  : 右 回転サーボ（連続回転）
 *   P13 : 左 ラインセンサ（デジタル・プルアップ）
 *   P14 : 右 ラインセンサ（デジタル・プルアップ）
 *   P16 : 超音波センサ TRIG
 *   P15 : 超音波センサ ECHO
 *
 * 受信コマンド（改行区切り）
 *   M,n      モード  0=停止 1=リモコン 2=ライントレース 3=自動回避
 *   D,l,r    左右モーター速度 -100〜100（リモコンモード時）
 *   V,n      ライントレース・自動回避の速度 0〜100
 *   L,b,s,k,v,r  ライントレース設定  b=黒線の値(0/1) s=左右入替(0/1) k=最大ステアリング10〜100 v=レベル1〜3 r=切り増し速さ/秒
 * 送信テレメトリ（250msごと）
 *   T,距離cm,左ライン,右ライン,モード,状態(0=通常 1=障害物停止 2=ライン探索中 3=ライン見失い停止),ステアリング
 */

// ===================== 調整用の設定 =====================
// 前進させたとき逆に回るサーボは true にする
const LEFT_REVERSE = false
const RIGHT_REVERSE = true
// 速度0のときに少し回ってしまう場合の補正（度）。RELEASE_ON_STOP=true なら通常は不要
const LEFT_TRIM = 0
const RIGHT_TRIM = 0
// 停止時はサーボ信号を止める（多くの回転サーボは信号なしで完全停止する）
const RELEASE_ON_STOP = true
// 黒線の上にあるときセンサが返す値（センサによっては 0。コントローラの表示で確認）
const LINE_ON_BLACK = 1
// 障害物で停止する距離 / 自動回避を始める距離（cm）
const STOP_DISTANCE = 10
const AVOID_DISTANCE = 20
// リモコン信号が途絶えたら停止するまでの時間（ms）
const FAILSAFE_MS = 700
// =======================================================

const MODE_STOP = 0
const MODE_REMOTE = 1
const MODE_LINE = 2
const MODE_AVOID = 3

let mode = MODE_STOP
let cmdL = 0
let cmdR = 0
let lastCmdTime = 0
let baseSpeed = 50
let distance = 999
let lineL = 0
let lineR = 0
let blocked = false
let connected = false

// ライントレース設定（コントローラから L コマンドで変更可）
let lineBlack = LINE_ON_BLACK
let lineSwap = false
// ステアリング値 steer: -100=左いっぱい 0=直進 100=右いっぱい
// 曲がるときは内側の車輪だけ遅くする（逆回転はしない）。100で内側の車輪が止まる
let steer = 0
let maxSteer = 70        // ステアリングの上限
let steerRate = 150      // 片側だけ黒のとき 1秒あたりに切り増す量（大きいほど急カーブに強い）
const STEER_START = 15   // 曲がり始めの最初のステアリング値
let lastLineTime = 0
// レベル 1=見失ったら停止 2=直前の旋回方向に回って探す 3=見つからなければ逆方向も探し、それでもなければ停止
let lineLevel = 2
let lastTurn = 0        // 直前の旋回方向 -1=左 1=右 0=まだ曲がっていない
let lineStatus = 0      // 0=走行中 2=探索中 3=見失って停止
let searching = false
let searchStart = 0
const SEARCH_FIRST_MS = 1500  // レベル3: 最初の方向に探す時間
const SEARCH_BACK_MS = 3000   // レベル3: 逆方向に探す時間（元の向きを通り越して反対側まで）

let lastLeft = -999
let lastRight = -999

// 自動回避の状態  0=前進 1=一時停止 2=後退 3=旋回
let avoidState = 0
let avoidUntil = 0
let turnDir = 1

// 超音波のノイズ対策（直近3回の中央値）
let d1 = 999
let d2 = 999
let d3 = 999

pins.setPull(DigitalPin.P13, PinPullMode.PullUp)
pins.setPull(DigitalPin.P14, PinPullMode.PullUp)
pins.digitalWritePin(DigitalPin.P16, 0)

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v))
}

function writeServo(apin: AnalogPin, dpin: DigitalPin, speed: number, reverse: boolean, trim: number) {
    if (speed == 0 && RELEASE_ON_STOP) {
        pins.digitalWritePin(dpin, 0)
        return
    }
    const dir = reverse ? -1 : 1
    const angle = clamp(Math.round(90 + speed * 0.9 * dir + trim), 0, 180)
    pins.servoWritePin(apin, angle)
}

function setMotors(l: number, r: number) {
    l = Math.round(clamp(l, -100, 100))
    r = Math.round(clamp(r, -100, 100))
    if (l != lastLeft) {
        writeServo(AnalogPin.P0, DigitalPin.P0, l, LEFT_REVERSE, LEFT_TRIM)
        lastLeft = l
    }
    if (r != lastRight) {
        writeServo(AnalogPin.P1, DigitalPin.P1, r, RIGHT_REVERSE, RIGHT_TRIM)
        lastRight = r
    }
}

function measureCm(): number {
    pins.digitalWritePin(DigitalPin.P16, 0)
    control.waitMicros(2)
    pins.digitalWritePin(DigitalPin.P16, 1)
    control.waitMicros(10)
    pins.digitalWritePin(DigitalPin.P16, 0)
    // 6000us ≒ 1m まで。それ以上待つとライントレースの反応が遅れる
    const t = pins.pulseIn(DigitalPin.P15, PulseValue.High, 6000)
    if (t <= 0) return 999 // 反射なし＝遠い
    return Math.idiv(t, 58)
}

// 超音波は60msに1回だけ測る（センサの連続トリガ不可＆ループを速くするため）
let lastMeasure = 0
function updateDistance(now: number) {
    if (now - lastMeasure < 60) return
    lastMeasure = now
    d1 = d2
    d2 = d3
    d3 = measureCm()
    // 中央値
    distance = Math.max(Math.min(d1, d2), Math.min(Math.max(d1, d2), d3))
}

function showMode() {
    const letters = "SRLA"
    basic.showString(letters.charAt(mode), 0)
}

function setMode(m: number) {
    if (m < MODE_STOP || m > MODE_AVOID) return
    mode = m
    cmdL = 0
    cmdR = 0
    avoidState = 0
    lastTurn = 0
    steer = 0
    searching = false
    lineStatus = 0
    blocked = false
    setMotors(0, 0)
    showMode()
}

function handleCommand(line: string) {
    const p = line.trim().split(",")
    if (p.length == 0) return
    const c = p[0]
    if (c == "M" && p.length >= 2) {
        setMode(parseInt(p[1]))
    } else if (c == "D" && p.length >= 3) {
        cmdL = clamp(parseInt(p[1]), -100, 100)
        cmdR = clamp(parseInt(p[2]), -100, 100)
        lastCmdTime = control.millis()
    } else if (c == "V" && p.length >= 2) {
        baseSpeed = clamp(parseInt(p[1]), 0, 100)
    } else if (c == "L" && p.length >= 4) {
        lineBlack = parseInt(p[1]) == 0 ? 0 : 1
        lineSwap = parseInt(p[2]) == 1
        maxSteer = clamp(parseInt(p[3]), 10, 100)
        if (p.length >= 5) lineLevel = clamp(parseInt(p[4]), 1, 3)
        if (p.length >= 6) steerRate = clamp(parseInt(p[5]), 20, 1000)
    }
}

// ---------------- 各モード ----------------
function remoteControl(now: number) {
    let l = cmdL
    let r = cmdR
    if (now - lastCmdTime > FAILSAFE_MS) {
        l = 0
        r = 0
    }
    // 前に進もうとしているときだけ障害物で止める（後退・その場旋回はOK）
    blocked = distance <= STOP_DISTANCE && l + r > 0
    if (blocked) {
        l = 0
        r = 0
    }
    setMotors(l, r)
}

// ステアリング値に合わせて内側の車輪だけ減速する（逆回転なし）
function driveSteer(s: number, st: number) {
    if (st < 0) setMotors(s * (100 + st) / 100, s)
    else setMotors(s, s * (100 - st) / 100)
}

function lineTrace(now: number) {
    // センサ2個とも黒線の上に置く配置：両方黒=直進、片方だけ黒=そちらへ曲がる、両方白=見失った
    const dt = clamp(now - lastLineTime, 0, 50)
    lastLineTime = now
    blocked = distance <= STOP_DISTANCE
    if (blocked) {
        setMotors(0, 0)
        return
    }
    const s = baseSpeed
    let onL = lineL == lineBlack
    let onR = lineR == lineBlack
    if (lineSwap) {
        const tmp = onL
        onL = onR
        onR = tmp
    }

    if (onL || onR) {
        // ラインあり
        if (searching) steer = clamp(steer, -maxSteer, maxSteer) // 探索で切った分を上限まで戻す
        searching = false
        lineStatus = 0
        // e: 曲がりたい方向  -1=左（左だけ黒） 1=右（右だけ黒） 0=両方黒
        const e = onL && !onR ? -1 : (onR && !onL ? 1 : 0)
        if (e != 0) {
            lastTurn = e
            // 逆向きに切っていた／切り始め → 最初の値から
            if (steer * e < STEER_START) steer = e * Math.min(STEER_START, maxSteer)
            // 片側だけ黒が続くほど切り増す（きついカーブほど大きくなる）
            steer = clamp(steer + e * steerRate * dt / 1000, -maxSteer, maxSteer)
        } else {
            // 両方黒 = ラインの真上 → 少しずつまっすぐに戻す
            const back = steerRate * dt / 1000
            if (steer > 0) steer = Math.max(0, steer - back)
            else steer = Math.min(0, steer + back)
        }
        driveSteer(s, steer)
        return
    }

    // 両方白 = ラインを見失った
    if (lineLevel <= 1 || lastTurn == 0) {
        lineStatus = 3
        setMotors(0, 0)
        return
    }
    if (!searching) {
        searching = true
        searchStart = now
    }
    const t = now - searchStart
    let dir = lastTurn
    if (lineLevel >= 3) {
        if (t > SEARCH_FIRST_MS + SEARCH_BACK_MS) {
            lineStatus = 3        // どちらにもなかった → 停止
            setMotors(0, 0)
            return
        }
        if (t > SEARCH_FIRST_MS) dir = -lastTurn
    }
    // 内側の車輪を止めて旋回しながら探す（逆回転なし）
    lineStatus = 2
    steer = dir * 100
    driveSteer(Math.max(25, s * 0.7), steer)
}

function autoAvoid(now: number) {
    const s = Math.max(baseSpeed, 20)
    blocked = false
    if (avoidState == 0) {
        if (distance <= AVOID_DISTANCE) {
            avoidState = 1
            avoidUntil = now + 150
            setMotors(0, 0)
        } else {
            setMotors(s, s)
        }
    } else if (avoidState == 1) {
        setMotors(0, 0)
        if (now >= avoidUntil) {
            avoidState = 2
            avoidUntil = now + 450
        }
    } else if (avoidState == 2) {
        setMotors(-s, -s)
        if (now >= avoidUntil) {
            avoidState = 3
            turnDir = Math.randomBoolean() ? 1 : -1
            avoidUntil = now + randint(350, 800)
        }
    } else {
        setMotors(s * turnDir, -s * turnDir)
        if (now >= avoidUntil) {
            if (distance <= AVOID_DISTANCE) {
                avoidUntil = now + 300 // まだ前がふさがっている → もう少し回る
            } else {
                avoidState = 0
            }
        }
    }
}

// ---------------- Bluetooth ----------------
bluetooth.startUartService()

bluetooth.onBluetoothConnected(function () {
    connected = true
    basic.showIcon(IconNames.Yes, 0)
    basic.pause(400)
    showMode()
})

bluetooth.onBluetoothDisconnected(function () {
    connected = false
    setMode(MODE_STOP)
    basic.showIcon(IconNames.No, 0)
})

bluetooth.onUartDataReceived(serial.delimiters(Delimiters.NewLine), function () {
    handleCommand(bluetooth.uartReadUntil(serial.delimiters(Delimiters.NewLine)))
})

// 本体のAボタン=停止、Bボタン=自動回避（コントローラなしでも試せる）
input.onButtonPressed(Button.A, function () {
    setMode(MODE_STOP)
})
input.onButtonPressed(Button.B, function () {
    setMode(MODE_AVOID)
})

// ---------------- メインループ ----------------
basic.forever(function () {
    const now = control.millis()
    updateDistance(now)
    lineL = pins.digitalReadPin(DigitalPin.P13)
    lineR = pins.digitalReadPin(DigitalPin.P14)
    if (mode == MODE_REMOTE) {
        remoteControl(now)
    } else if (mode == MODE_LINE) {
        if (lastLineTime == 0 || now - lastLineTime > 200) lastLineTime = now
        lineTrace(now)
    } else if (mode == MODE_AVOID) {
        autoAvoid(now)
    } else {
        blocked = false
        setMotors(0, 0)
    }
    basic.pause(5)
})

// テレメトリ送信
control.inBackground(function () {
    while (true) {
        if (connected) {
            bluetooth.uartWriteLine("T," + distance + "," + lineL + "," + lineR + "," + mode + "," + (blocked ? 1 : (mode == MODE_LINE ? lineStatus : 0)) + "," + Math.round(mode == MODE_LINE ? steer : 0))
        }
        basic.pause(250)
    }
})

showMode()
