#Requires AutoHotkey v2.0
#SingleInstance Off
#NoTrayIcon
#Warn All, StdOut
Persistent
if !A_Args.Length || !RegExMatch(A_Args[1], "^[a-f0-9]{48}$")
    ExitApp()
Dry := A_Args.Length = 2 && A_Args[2] = "dry"
TestFocus := true
PhoneEnabled := false
PhoneWindow := 0
PhonePID := 0
Denied := false
if !Dry && !A_IsAdmin {
    try {
        Run '*RunAs "' A_AhkPath '" /ErrorStdOut "' A_ScriptFullPath '" ' A_Args[1]
        ExitApp()
    } catch {
        Denied := true
    }
}
; Private byte stream. Anonymous security context for the unelevated pipe server.
Pipe := DllCall("CreateFileW", "Str", "\\.\pipe\score-studio-" A_Args[1], "UInt", 0xC0000000,
    "UInt", 0, "Ptr", 0, "UInt", 3, "UInt", 0x100000, "Ptr", 0, "Ptr")
if Pipe = -1
    ExitApp(2)
if Denied {
    WriteLine("denied")
    ExitApp()
}

SendMode "Input"
SetTitleMatchMode 2
BufferText := ""
Events := []
Held := Map()
Rev := 0
State := "idle"
Pos := 0
NextIndex := 1
Duration := 0
DelayMs := 0
RepeatRange := false
Target := 0
Deadline := 0
Origin := 0
LastReport := 0
LastRead := 0
TimerActive := false
PhoneScore := false
ScheduledTime := ""
OnExit CleanUp
Report()
SetTimer Pump, 10
return

; SC01B is the physical ] key. Ctrl returns to Studio, Ctrl+Alt binds a phone.
#HotIf !Dry && PhoneEnabled
^!SC01B::BindPhone()
#HotIf !Dry && Events.Length && (State = "ready" || State = "target" || State = "finished")
^Enter::BeginPlay(true)
^NumpadEnter::BeginPlay(true)
#HotIf !Dry && (State = "playing" || State = "paused" || State = "focus")
^p::TogglePlay()
#HotIf !Dry && Events.Length
^SC029::ResetPlay()
^SC01B::ShowStudio()
#HotIf

CanSchedule() {
    return Events.Length && !PhoneScore && (State = "ready" || State = "target" || State = "finished" || State = "scheduled")
}

ScheduleAt(stamp) {
    global ScheduledTime, State, Pos
    if !CanSchedule() || stamp <= A_Now
        return
    Pos := 0
    ScheduledTime := stamp
    State := "scheduled"
    Report()
    if !Dry
        ToolTip("已预约 " FormatTime(stamp, "HH:mm:ss") " · 请切回游戏窗口")
}

ShowStudio() {
    global State
    if State = "playing"
        SuspendSong("paused")
    if State = "countdown"
        ResetPlay()
    try WinActivate("Score Studio · 演奏")
}

ClockMs() {
    static freq := 0
    if !freq
        DllCall("QueryPerformanceFrequency", "Int64*", &freq)
    DllCall("QueryPerformanceCounter", "Int64*", &counter := 0)
    return counter * 1000 / freq
}

WriteLine(line) {
    global Pipe
    bytes := Buffer(StrLen(line) + 2)
    StrPut(line Chr(10), bytes, "UTF-8")
    if !DllCall("WriteFile", "Ptr", Pipe, "Ptr", bytes, "UInt", bytes.Size - 1, "UInt*", &sent := 0, "Ptr", 0)
        ExitApp()
}

Report() {
    global LastReport
    LastReport := ClockMs()
    WriteLine(Rev " " State " " Round(Pos) " " Held.Count (State = "scheduled" ? " " ScheduledTime : ""))
}

TimerMode(on) {
    global TimerActive
    if TimerActive = on
        return
    TimerActive := on
    DllCall("winmm\time" (on ? "Begin" : "End") "Period", "UInt", 1)
    SetTimer Pump, on ? 5 : 25
}

ReleaseKeys(clear := true) {
    if !Dry && State = "playing" {
        for key in Held
            Send "{" key " up}"
    }
    if clear
        Held.Clear()
}

CleanUp(*) {
    ReleaseKeys()
    if TimerActive
        DllCall("winmm\timeEndPeriod", "UInt", 1)
    DllCall("CloseHandle", "Ptr", Pipe)
}

ResetPlay(nextState := "ready") {
    global State, Pos, NextIndex, Target, ScheduledTime
    Critical
    ScheduledTime := ""
    ReleaseKeys()
    TimerMode(false)
    if !Dry
        ToolTip()
    Pos := nextState = "finished" ? Duration : 0
    Target := 0
    NextIndex := 1
    State := nextState
    Report()
}

; Don't start typing into Score Studio, a browser or the Windows shell.
Foreground() {
    if Dry
        return TestFocus ? 1 : 0
    try {
        hwnd := WinExist("A")
        cls := WinGetClass("ahk_id " hwnd)
        if !RegExMatch(cls, "i)^(WindowsForms10.*|Chrome_WidgetWin.*|MozillaWindowClass|Progman|WorkerW|Shell_TrayWnd|CabinetWClass|ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|Notepad|#32770)$")
            return hwnd
    }
    return 0
}

BindPhone() {
    global PhoneWindow, PhonePID
    Critical
    if !PhoneEnabled
        return
    hwnd := Foreground()
    if !hwnd
        return
    try {
        PhonePID := Dry ? 1 : WinGetPID("ahk_id " hwnd)
        PhoneWindow := hwnd
        WriteLine("bound")
        if !Dry {
            ToolTip("手机遥控已绑定当前窗口")
            SetTimer () => ToolTip(), -1600
        }
    }
}

; Remote commands can only start on the locally bound window or the game itself.
PhonePlay(resuming) {
    global State
    if !PhoneEnabled || !Events.Length
        return
    if resuming ? (State != "paused" && State != "focus") : (State != "ready" && State != "finished" && State != "target")
        return
    hwnd := Foreground()
    if !PhoneWindow && hwnd && !Dry {
        try {
            if RegExMatch(WinGetProcessName("ahk_id " hwnd), "i)^(YuanShen|GenshinImpact)\.exe$")
                BindPhone()
        }
    }
    allowed := false
    try allowed := hwnd && hwnd = PhoneWindow && (Dry || WinGetPID("ahk_id " hwnd) = PhonePID)
    if !allowed || (resuming && Target != PhoneWindow) {
        State := resuming ? "focus" : "target"
        Report()
        return
    }
    BeginPlay(false, resuming, PhoneWindow)
}

BeginPlay(fromKey := false, resumeSong := false, pinned := 0) {
    global Target, Deadline, Pos, State
    Critical
    if !Events.Length
        return
    if resumeSong {
        if State != "paused" && State != "focus"
            return
        if fromKey && Foreground() != Target
            return
    } else {
        if State != "ready" && State != "target" && State != "finished"
            return
        ResetPlay()
        if pinned
            Target := pinned
        else if fromKey {
            Target := Foreground()
            if !Target {
                ResetPlay("target")
                return
            }
        }
    }
    Deadline := ClockMs() + (resumeSong && fromKey ? 0 : DelayMs)
    State := "countdown"
    TimerMode(true)
    Report()
}

SuspendSong(reason) {
    global State
    Critical
    if State != "playing"
        return
    ReleaseKeys(false)
    State := reason
    TimerMode(false)
    Report()
}

TogglePlay() {
    if State = "playing"
        SuspendSong("paused")
    else
        BeginPlay(true, true)
    Critical "Off"
    KeyWait "p"
}

Command(line) {
    global State, Pos, Events, Rev, Duration, RepeatRange, DelayMs, TestFocus, PhoneScore
    args := StrSplit(line, " ",, 6)
    if args.Length < 2 || !RegExMatch(args[2], "^\d+$")
        return
    global PhoneEnabled, PhoneWindow, PhonePID
    cmd := args[1]
    if cmd = "enable" || cmd = "disable" {
        PhoneEnabled := cmd = "enable"
        PhoneWindow := 0
        PhonePID := 0
        WriteLine("unbound")
        return
    }
    if Dry && cmd = "bind" {
        BindPhone()
        return
    }
    if cmd = "clear" {
        Events := []
        Rev := Integer(args[2])
        ResetPlay("idle")
        return
    }
    if args[2] != Rev
        return
    if Dry && (cmd = "blur" || cmd = "focus") {
        TestFocus := cmd = "focus"
        return
    }
    switch cmd {
        case "schedule":
            if args.Length = 3 && RegExMatch(args[3], "^\d{14}$")
                ScheduleAt(args[3])
        case "load", "phone-load":
            PhoneScore := cmd = "phone-load"
            if args.Length != 6 || State != "idle"
                return
            Duration := Number(args[3])
            DelayMs := Integer(args[4])
            RepeatRange := args[5] = "1"
            if Duration <= 0 || DelayMs < 0 || DelayMs > 60000
                throw Error("Bad timing")
            notes := []
            for entry in StrSplit(args[6], ";") {
                if !RegExMatch(entry, "^(\d+\.\d+),(down|up|tap),([a-z]{1,21})$", &m)
                    throw Error("Bad score event")
                notes.Push([Number(m[1]), m[2], m[3]])
            }
            Events := notes
            ResetPlay()
        case "phone-start": PhonePlay(false)
        case "phone-resume": PhonePlay(true)
        case "start": BeginPlay()
        case "pause": SuspendSong("paused")
        case "resume": BeginPlay(false, true)
        case "stop": ResetPlay(Events.Length ? "ready" : "idle")
    }
}

ReadCommands() {
    global BufferText
    static block := Buffer(65536)
    if !DllCall("PeekNamedPipe", "Ptr", Pipe, "Ptr", 0, "UInt", 0, "Ptr", 0, "UInt*", &available := 0, "Ptr", 0)
        ExitApp()
    while available > 0 {
        if !DllCall("ReadFile", "Ptr", Pipe, "Ptr", block, "UInt", Min(block.Size, available), "UInt*", &actual := 0, "Ptr", 0) || !actual
            ExitApp()
        available -= actual
        BufferText .= StrGet(block, actual, "UTF-8")
        while eol := InStr(BufferText, Chr(10)) {
            Command(SubStr(BufferText, 1, eol - 1))
            BufferText := SubStr(BufferText, eol + 1)
        }
    }
}

InTarget() {
    return Dry ? TestFocus : WinActive("ahk_id " Target)
}

Pump() {
    global LastRead, Pos, Target, Origin, NextIndex, State, Events, BufferText, Deadline, ScheduledTime
    Critical
    try {
        now := ClockMs()
        if now - LastRead >= 15 {
            LastRead := now
            ReadCommands()
            now := ClockMs()
        }
        if State = "scheduled" {
            localNow := A_Now
            if localNow < ScheduledTime {
                if !TimerActive && DateDiff(ScheduledTime, localNow, "Seconds") <= 2
                    TimerMode(true)
                if !Dry && now - LastReport >= 1000 {
                    ToolTip("定时开演 " FormatTime(ScheduledTime, "HH:mm:ss") " · 剩余 " DateDiff(ScheduledTime, localNow, "Seconds") " 秒")
                    Report()
                }
                return
            }
            ; Do not replay a missed appointment after sleep, or wait for a different foreground window.
            Target := Foreground()
            if localNow != ScheduledTime || !Target
                || (!Dry && (GetKeyState("Ctrl", "P") || GetKeyState("Alt", "P") || GetKeyState("Shift", "P"))) {
                ResetPlay("target")
                return
            }
            ScheduledTime := ""
            Deadline := now
            State := "countdown"
            TimerMode(true)
        }
        if State = "countdown" {
            left := Deadline - now
            if left > 0 || (!Dry && (GetKeyState("Ctrl", "P") || GetKeyState("Enter", "P") || GetKeyState("NumpadEnter", "P"))) {
                if !Dry && now - LastReport >= 120 {
                    ToolTip("准备演奏  " Max(0, Ceil(left / 1000)) " 秒")
                    Report()
                }
                return
            }
            if !Dry
                ToolTip()
            if !Target
                Target := Foreground()
            if !Target || !InTarget() {
                if Target {
                    State := "focus"
                    TimerMode(false)
                    Report()
                } else
                    ResetPlay("target")
                return
            }
            State := "playing"
            if !Dry {
                for key in Held
                    if InTarget()
                        Send "{" key " down}"
            }
            Origin := now - Pos
            Report()
        }
        if State != "playing"
            return
        if !InTarget() {
            SuspendSong("focus")
            return
        }
        Pos := now - Origin
        while NextIndex <= Events.Length && Events[NextIndex][1] <= Pos {
            event := Events[NextIndex]
            if !InTarget() {
                SuspendSong("focus")
                return
            }
            for key in StrSplit(event[3]) {
                if event[2] = "down"
                    Held[key] := true
                if !Dry
                    Send "{" key (event[2] = "tap" ? "" : " " event[2]) "}"
                if event[2] = "up" && Held.Has(key)
                    Held.Delete(key)
            }
            NextIndex++
        }
        if Pos >= Duration {
            if !RepeatRange {
                ResetPlay("finished")
                return
            }
            ReleaseKeys()
            NextIndex := 1
            Origin += Duration
            Pos := 0
        }
        if now - LastReport >= 100
            Report()
    } catch {
        Events := []
        BufferText := ""
        ResetPlay("invalid")
    }
}
