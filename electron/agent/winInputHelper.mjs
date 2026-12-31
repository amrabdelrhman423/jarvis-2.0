import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CSHARP_SOURCE = `
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class JarvisWinInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION U;
  }

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern short VkKeyScanW(char ch);
  [DllImport("user32.dll")] public static extern uint MapVirtualKeyW(uint uCode, uint uMapType);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLengthW(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  static readonly Stack<IntPtr> minimizedStack = new Stack<IntPtr>();
  static readonly List<long> cycleOrder = new List<long>();
  static DateTime lastCycleAt = DateTime.MinValue;
  static List<string[]> lastCycleSnapshot = new List<string[]>();
  static int lastCycleIndex = 0;
  static readonly Dictionary<uint, string> pidNameCache = new Dictionary<uint, string>();
  static DateTime pidCacheClearedAt = DateTime.UtcNow;

  static string GetProcessNameCached(uint pid) {
    if (pid == 0) return "";
    DateTime now = DateTime.UtcNow;
    if ((now - pidCacheClearedAt).TotalSeconds > 15 || pidNameCache.Count > 256) {
      pidNameCache.Clear();
      pidCacheClearedAt = now;
    }
    string cached;
    if (pidNameCache.TryGetValue(pid, out cached)) return cached;
    string name = "";
    try {
      using (var proc = System.Diagnostics.Process.GetProcessById((int)pid)) {
        name = proc.ProcessName ?? "";
      }
    } catch { }
    pidNameCache[pid] = name;
    return name;
  }

  public static void ForceFocusWindow(IntPtr target) {
    if (target == IntPtr.Zero || !IsWindow(target)) return;
    if (IsIconic(target)) ShowWindow(target, 9); // SW_RESTORE
    IntPtr fg = GetForegroundWindow();
    if (fg == target) return;
    uint curThread = GetCurrentThreadId();
    uint dummy;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint targetThread = GetWindowThreadProcessId(target, out dummy);
    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) {
        attachedFg = AttachThreadInput(curThread, fgThread, true);
      }
      if (targetThread != 0 && targetThread != curThread && targetThread != fgThread) {
        attachedTarget = AttachThreadInput(curThread, targetThread, true);
      }
      BringWindowToTop(target);
      SetForegroundWindow(target);
    } finally {
      if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }
  }

  public static List<string[]> GetLastCycleSnapshot() {
    return lastCycleSnapshot;
  }

  public static int GetLastCycleIndex() {
    return lastCycleIndex;
  }
  const uint SWP_NOSIZE = 0x0001;
  const uint SWP_NOZORDER = 0x0004;
  const uint SWP_NOACTIVATE = 0x0010;
  const uint SWP_ASYNCWINDOWPOS = 0x4000;
  const uint WM_CLOSE = 0x0010;

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_MOVE = 0x0001;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  const uint MOUSEEVENTF_WHEEL = 0x0800;
  const uint MOUSEEVENTF_HWHEEL = 0x01000;
  const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  const uint KEYEVENTF_KEYUP = 0x0002;

  public static void InitDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
    catch { try { SetProcessDPIAware(); } catch { } }
  }

  public static POINT GetPos() {
    POINT pt;
    GetCursorPos(out pt);
    return pt;
  }

  static void SendMouse(uint flags, uint mouseData) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_MOUSE;
    inp[0].U.mi = new MOUSEINPUT {
      dx = 0, dy = 0, mouseData = mouseData, dwFlags = flags, time = 0, dwExtraInfo = UIntPtr.Zero
    };
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  static bool IsExtendedKey(ushort vk) {
    return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 ||
           vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 ||
           vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C ||
           vk == 0xA3 || vk == 0xA5;
  }

  static void SendKeyEvent(ushort vk, bool keyUp) {
    uint flags = keyUp ? KEYEVENTF_KEYUP : 0;
    if (IsExtendedKey(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_KEYBOARD;
    inp[0].U.ki = new KEYBDINPUT {
      wVk = vk,
      wScan = (ushort)MapVirtualKeyW(vk, 0),
      dwFlags = flags,
      time = 0,
      dwExtraInfo = UIntPtr.Zero
    };
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  static void SendMouseAbs(uint flags, int x, int y) {
    int vLeft = GetSystemMetrics(76);   // SM_XVIRTUALSCREEN
    int vTop = GetSystemMetrics(77);    // SM_YVIRTUALSCREEN
    int vWidth = Math.Max(2, GetSystemMetrics(78));  // SM_CXVIRTUALSCREEN
    int vHeight = Math.Max(2, GetSystemMetrics(79)); // SM_CYVIRTUALSCREEN
    int absX = (int)Math.Round(((x - vLeft) * 65535.0) / (vWidth - 1));
    int absY = (int)Math.Round(((y - vTop) * 65535.0) / (vHeight - 1));
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_MOUSE;
    inp[0].U.mi = new MOUSEINPUT {
      dx = absX,
      dy = absY,
      mouseData = 0,
      dwFlags = flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
      time = 0,
      dwExtraInfo = UIntPtr.Zero
    };
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void AtomicClick(int x, int y, bool right, bool doubleClick, bool restoreCursor) {
    POINT saved;
    GetCursorPos(out saved);
    // True kernel-level HID absolute move + SetCursorPos so Desktop, Explorer folders, Taskbar & all apps register hover
    SendMouseAbs(MOUSEEVENTF_MOVE, x, y);
    SetCursorPos(x, y);
    Thread.Sleep(35);
    uint downFlag = right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    uint upFlag = right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    SendMouseAbs(downFlag, x, y);
    Thread.Sleep(40);
    SendMouseAbs(upFlag, x, y);
    if (doubleClick) {
      Thread.Sleep(65);
      SendMouseAbs(downFlag, x, y);
      Thread.Sleep(40);
      SendMouseAbs(upFlag, x, y);
    }
    if (restoreCursor) {
      Thread.Sleep(24);
      SetCursorPos(saved.X, saved.Y);
    }
  }

  static bool IsIgnoredWindow(IntPtr hWnd, out string procName, out string title, out RECT rect) {
    procName = "";
    title = "";
    rect = new RECT();
    if (hWnd == IntPtr.Zero || !IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
    int len = GetWindowTextLengthW(hWnd);
    if (len <= 0) return true;
    var sb = new StringBuilder(len + 1);
    GetWindowTextW(hWnd, sb, sb.Capacity);
    title = sb.ToString().Trim();
    if (string.IsNullOrEmpty(title)) return true;
    if (title.Equals("Jarvis Cursor Overlay", StringComparison.OrdinalIgnoreCase) ||
        title.Equals("Jarvis 2.0", StringComparison.OrdinalIgnoreCase) ||
        title.Equals("Program Manager", StringComparison.OrdinalIgnoreCase)) return true;

    var clsSb = new StringBuilder(128);
    GetClassNameW(hWnd, clsSb, clsSb.Capacity);
    string cls = clsSb.ToString();
    if (cls == "Shell_TrayWnd" || cls == "Progman" || cls == "WorkerW" || cls == "Shell_SecondaryTrayWnd") return true;

    uint pid;
    GetWindowThreadProcessId(hWnd, out pid);
    procName = GetProcessNameCached(pid);
    if (procName.Equals("TextInputHost", StringComparison.OrdinalIgnoreCase) ||
        procName.Equals("Jarvis 2.0", StringComparison.OrdinalIgnoreCase)) return true;

    if (!GetWindowRect(hWnd, out rect)) return true;
    int w = rect.Right - rect.Left;
    int h = rect.Bottom - rect.Top;
    if (w < 200 || h < 140) return true;
    return false;
  }

  public static string[] GetActiveTargetWindow() {
    string procName;
    string title;
    RECT rect;
    IntPtr fg = GetForegroundWindow();
    if (!IsIgnoredWindow(fg, out procName, out title, out rect)) {
      return new string[] {
        procName, title,
        rect.Left.ToString(), rect.Top.ToString(),
        (rect.Right - rect.Left).ToString(), (rect.Bottom - rect.Top).ToString(),
        ((long)fg).ToString()
      };
    }

    string[] found = null;
    EnumWindows((hWnd, lParam) => {
      string p;
      string t;
      RECT r;
      if (!IsIgnoredWindow(hWnd, out p, out t, out r)) {
        found = new string[] {
          p, t,
          r.Left.ToString(), r.Top.ToString(),
          (r.Right - r.Left).ToString(), (r.Bottom - r.Top).ToString(),
          ((long)hWnd).ToString()
        };
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static List<string[]> ListActionableWindows() {
    var list = new List<string[]>();
    EnumWindows((hWnd, lParam) => {
      string p;
      string t;
      RECT r;
      if (!IsIgnoredWindow(hWnd, out p, out t, out r)) {
        list.Add(new string[] {
          p, t,
          r.Left.ToString(), r.Top.ToString(),
          (r.Right - r.Left).ToString(), (r.Bottom - r.Top).ToString(),
          ((long)hWnd).ToString()
        });
      }
      return list.Count < 20;
    }, IntPtr.Zero);
    return list;
  }

  public static string[] GrabActiveWindow() {
    string[] win = GetActiveTargetWindow();
    if (win == null) return null;
    IntPtr hWnd = new IntPtr(long.Parse(win[6]));
    bool wasZoomed = IsZoomed(hWnd);
    if (wasZoomed) {
      ShowWindow(hWnd, 9); // SW_RESTORE so it can move freely
      Thread.Sleep(24);
      RECT r;
      if (GetWindowRect(hWnd, out r)) {
        win[2] = r.Left.ToString();
        win[3] = r.Top.ToString();
        win[4] = (r.Right - r.Left).ToString();
        win[5] = (r.Bottom - r.Top).ToString();
      }
    }
    ForceFocusWindow(hWnd);
    Rectangle wa = Screen.PrimaryScreen.WorkingArea;
    return new string[] {
      win[0], win[1], win[2], win[3], win[4], win[5], win[6],
      wa.X.ToString(), wa.Y.ToString(), wa.Width.ToString(), wa.Height.ToString(),
      wasZoomed ? "1" : "0"
    };
  }

  public static bool MoveWindowTo(long hwndVal, int x, int y, int w, int h) {
    IntPtr hWnd = new IntPtr(hwndVal);
    if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return false;
    uint flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    if (w <= 0 || h <= 0) flags |= SWP_NOSIZE;
    return SetWindowPos(hWnd, IntPtr.Zero, x, y, Math.Max(0, w), Math.Max(0, h), flags);
  }

  public static string[] PerformWindowAction(string action, long hwndVal) {
    string act = (action ?? "").Trim().ToLowerInvariant();
    if (act == "task_view") {
      PressKeyCombo(new ushort[] { 0x5B }, 0x09); // Win+Tab
      return new string[] { "ok", "Task View", "Task View", "0", "0", "0", "0" };
    }
    if (act == "desktop_left") {
      PressKeyCombo(new ushort[] { 0x5B, 0x11 }, 0x25); // Win+Ctrl+Left
      return new string[] { "ok", "Desktop", "Previous Desktop", "0", "0", "0", "0" };
    }
    if (act == "desktop_right") {
      PressKeyCombo(new ushort[] { 0x5B, 0x11 }, 0x27); // Win+Ctrl+Right
      return new string[] { "ok", "Desktop", "Next Desktop", "0", "0", "0", "0" };
    }
    if (act == "next_window" || act == "prev_window") {
      var wins = ListActionableWindows();
      lastCycleSnapshot = new List<string[]>();
      lastCycleIndex = 0;
      if (wins.Count == 0) return new string[] { "err", "No open windows to switch" };

      var byHwnd = new Dictionary<long, string[]>();
      foreach (var wItem in wins) {
        long hVal = long.Parse(wItem[6]);
        if (!byHwnd.ContainsKey(hVal)) byHwnd[hVal] = wItem;
      }

      IntPtr fg = GetForegroundWindow();
      long fgVal = (long)fg;
      bool expired = (DateTime.UtcNow - lastCycleAt).TotalMilliseconds > 4000;
      if (expired || cycleOrder.Count == 0) {
        cycleOrder.Clear();
        if (byHwnd.ContainsKey(fgVal)) cycleOrder.Add(fgVal);
        foreach (var wItem in wins) {
          long hVal = long.Parse(wItem[6]);
          if (!cycleOrder.Contains(hVal)) cycleOrder.Add(hVal);
        }
      } else {
        // Keep stable order across rapid swipes so we visit EVERY window without ping-ponging
        for (int i = cycleOrder.Count - 1; i >= 0; i--) {
          if (!byHwnd.ContainsKey(cycleOrder[i])) cycleOrder.RemoveAt(i);
        }
        foreach (var wItem in wins) {
          long hVal = long.Parse(wItem[6]);
          if (!cycleOrder.Contains(hVal)) cycleOrder.Add(hVal);
        }
      }

      if (cycleOrder.Count == 0) return new string[] { "err", "No open windows to switch" };

      int curIdx = cycleOrder.IndexOf(fgVal);
      if (curIdx < 0) curIdx = Math.Max(0, Math.Min(cycleOrder.Count - 1, lastCycleIndex));
      int nextIdx = cycleOrder.Count == 1
        ? 0
        : (act == "next_window"
            ? (curIdx + 1) % cycleOrder.Count
            : (curIdx - 1 + cycleOrder.Count) % cycleOrder.Count);

      long pickVal = cycleOrder[nextIdx];
      var pick = byHwnd[pickVal];
      IntPtr pickHwnd = new IntPtr(pickVal);
      ForceFocusWindow(pickHwnd);

      lastCycleAt = DateTime.UtcNow;
      lastCycleIndex = nextIdx;
      for (int i = 0; i < cycleOrder.Count; i++) {
        lastCycleSnapshot.Add(byHwnd[cycleOrder[i]]);
      }

      RECT pr;
      if (GetWindowRect(pickHwnd, out pr)) {
        return new string[] {
          "ok", pick[0], pick[1],
          pr.Left.ToString(), pr.Top.ToString(),
          (pr.Right - pr.Left).ToString(), (pr.Bottom - pr.Top).ToString()
        };
      }
      return new string[] { "ok", pick[0], pick[1], pick[2], pick[3], pick[4], pick[5] };
    }
    if (act == "restore_last") {
      while (minimizedStack.Count > 0) {
        IntPtr prev = minimizedStack.Pop();
        if (prev != IntPtr.Zero && IsWindow(prev)) {
          ShowWindow(prev, 9); // SW_RESTORE
          SetForegroundWindow(prev);
          RECT rr;
          GetWindowRect(prev, out rr);
          string p = "";
          string t = "";
          uint pid;
          GetWindowThreadProcessId(prev, out pid);
          p = GetProcessNameCached(pid);
          int len = GetWindowTextLengthW(prev);
          if (len > 0) { var sb = new StringBuilder(len + 1); GetWindowTextW(prev, sb, sb.Capacity); t = sb.ToString(); }
          return new string[] { "ok", p, t, rr.Left.ToString(), rr.Top.ToString(), (rr.Right - rr.Left).ToString(), (rr.Bottom - rr.Top).ToString() };
        }
      }
      // Fall through to maximize active window when nothing is minimized
      act = "maximize";
    }

    IntPtr target = IntPtr.Zero;
    string appName = "";
    string title = "";
    RECT rect = new RECT();
    if (hwndVal != 0) {
      IntPtr cand = new IntPtr(hwndVal);
      if (IsWindow(cand) && !IsIgnoredWindow(cand, out appName, out title, out rect)) {
        target = cand;
      }
    }
    if (target == IntPtr.Zero) {
      string[] aw = GetActiveTargetWindow();
      if (aw == null) return new string[] { "err", "No active desktop window found" };
      target = new IntPtr(long.Parse(aw[6]));
      appName = aw[0];
      title = aw[1];
      rect.Left = int.Parse(aw[2]);
      rect.Top = int.Parse(aw[3]);
      rect.Right = rect.Left + int.Parse(aw[4]);
      rect.Bottom = rect.Top + int.Parse(aw[5]);
    }

    if (act == "minimize") {
      ShowWindow(target, 6); // SW_MINIMIZE
      minimizedStack.Push(target);
      return new string[] { "ok", appName, title, rect.Left.ToString(), rect.Top.ToString(), (rect.Right - rect.Left).ToString(), (rect.Bottom - rect.Top).ToString() };
    }
    if (act == "maximize") {
      ShowWindow(target, 3); // SW_MAXIMIZE
      SetForegroundWindow(target);
      RECT rr;
      GetWindowRect(target, out rr);
      return new string[] { "ok", appName, title, rr.Left.ToString(), rr.Top.ToString(), (rr.Right - rr.Left).ToString(), (rr.Bottom - rr.Top).ToString() };
    }
    if (act == "snap_left" || act == "snap_right") {
      Rectangle wa = Screen.PrimaryScreen.WorkingArea;
      int halfW = wa.Width / 2;
      int sx = act == "snap_left" ? wa.X : wa.X + halfW;
      ShowWindow(target, 9); // SW_RESTORE
      SetWindowPos(target, IntPtr.Zero, sx, wa.Y, halfW, wa.Height, SWP_NOZORDER);
      SetForegroundWindow(target);
      return new string[] { "ok", appName, title, sx.ToString(), wa.Y.ToString(), halfW.ToString(), wa.Height.ToString() };
    }
    if (act == "close") {
      PostMessageW(target, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
      return new string[] { "ok", appName, title, rect.Left.ToString(), rect.Top.ToString(), (rect.Right - rect.Left).ToString(), (rect.Bottom - rect.Top).ToString() };
    }
    return new string[] { "err", "Unsupported window action: " + act };
  }

  public static void AtomicScroll(int deltaY, int deltaX, bool hasPoint, int x, int y) {
    POINT saved;
    GetCursorPos(out saved);
    int tx = x;
    int ty = y;
    bool moved = false;

    if (hasPoint) {
      SetCursorPos(tx, ty);
      moved = true;
      Thread.Sleep(16);
    } else {
      string[] win = GetActiveTargetWindow();
      if (win != null) {
        int wx = int.Parse(win[2]);
        int wy = int.Parse(win[3]);
        int ww = int.Parse(win[4]);
        int wh = int.Parse(win[5]);
        tx = wx + ww / 2;
        ty = wy + wh / 2;
        IntPtr targetHwnd = new IntPtr(long.Parse(win[6]));
        SetForegroundWindow(targetHwnd);
        SetCursorPos(tx, ty);
        moved = true;
        Thread.Sleep(24);
      }
    }

    int totalY = deltaY * 140;
    int totalX = -deltaX * 140;
    double[] weights = new double[] { 0.28, 0.25, 0.21, 0.16, 0.10 };
    int sentY = 0;
    int sentX = 0;
    for (int i = 0; i < weights.Length; i++) {
      int sy = (i == weights.Length - 1) ? (totalY - sentY) : (int)Math.Round(totalY * weights[i]);
      int sx = (i == weights.Length - 1) ? (totalX - sentX) : (int)Math.Round(totalX * weights[i]);
      sentY += sy;
      sentX += sx;
      if (sy != 0) SendMouse(MOUSEEVENTF_WHEEL, unchecked((uint)sy));
      if (sx != 0) SendMouse(MOUSEEVENTF_HWHEEL, unchecked((uint)sx));
      Thread.Sleep(14);
    }
    if (moved) {
      Thread.Sleep(12);
      SetCursorPos(saved.X, saved.Y);
    }
  }

  public static void AtomicDrag(int x0, int y0, int x1, int y1) {
    POINT saved;
    GetCursorPos(out saved);
    SetCursorPos(x0, y0);
    Thread.Sleep(22);
    SendMouse(MOUSEEVENTF_LEFTDOWN, 0);
    Thread.Sleep(26);
    int steps = 16;
    for (int i = 1; i <= steps; i++) {
      double u = (double)i / steps;
      double t = u * u * u * (10.0 + u * (-15.0 + 6.0 * u));
      int px = (int)Math.Round(x0 + (x1 - x0) * t);
      int py = (int)Math.Round(y0 + (y1 - y0) * t);
      SetCursorPos(px, py);
      Thread.Sleep(14);
    }
    Thread.Sleep(20);
    SendMouse(MOUSEEVENTF_LEFTUP, 0);
    Thread.Sleep(14);
    SetCursorPos(saved.X, saved.Y);
  }

  public static void PressKeyCombo(ushort[] mods, ushort vk) {
    for (int i = 0; i < mods.Length; i++) {
      SendKeyEvent(mods[i], false);
      Thread.Sleep(8);
    }
    SendKeyEvent(vk, false);
    Thread.Sleep(26);
    SendKeyEvent(vk, true);
    for (int i = mods.Length - 1; i >= 0; i--) {
      Thread.Sleep(8);
      SendKeyEvent(mods[i], true);
    }
  }

  public static ushort CharToVk(char ch, out bool needsShift) {
    short res = VkKeyScanW(ch);
    needsShift = ((res >> 8) & 1) != 0;
    return (ushort)(res & 0xFF);
  }

  public static void PasteUnicodeText(string text, bool pressEnter) {
    IDataObject prevData = null;
    try { prevData = Clipboard.GetDataObject(); } catch { }
    string prevText = null;
    try { if (Clipboard.ContainsText()) prevText = Clipboard.GetText(); } catch { }
    try {
      Clipboard.SetText(text, TextDataFormat.UnicodeText);
      Thread.Sleep(24);
      PressKeyCombo(new ushort[] { 0x11 }, 0x56); // Ctrl+V
      Thread.Sleep(75);
      if (pressEnter) {
        PressKeyCombo(new ushort[0], 0x0D);
      }
    } finally {
      Thread.Sleep(35);
      try {
        if (prevText != null) Clipboard.SetText(prevText, TextDataFormat.UnicodeText);
        else if (prevData == null) Clipboard.Clear();
      } catch { }
    }
  }

  public static List<string[]> ListVisibleWindows() {
    var list = new List<string[]>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLengthW(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowTextW(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      string procName = GetProcessNameCached(pid);
      if (procName.Equals("TextInputHost", StringComparison.OrdinalIgnoreCase)) return true;
      if (title.Equals("Jarvis Cursor Overlay", StringComparison.OrdinalIgnoreCase) || title.Equals("Jarvis 2.0", StringComparison.OrdinalIgnoreCase)) return true;
      list.Add(new string[] { procName, title, ((long)hWnd).ToString() });
      return list.Count < 35;
    }, IntPtr.Zero);
    return list;
  }

  public static string[] FocusMatchingWindow(string query) {
    string q = (query ?? "").Trim().ToLowerInvariant();
    if (string.IsNullOrEmpty(q)) return null;
    IntPtr target = IntPtr.Zero;
    string matchedApp = "";
    string matchedTitle = "";
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLengthW(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowTextW(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      string procName = GetProcessNameCached(pid);
      if (procName.Equals("Jarvis 2.0", StringComparison.OrdinalIgnoreCase) || title.Equals("Jarvis Cursor Overlay", StringComparison.OrdinalIgnoreCase) || title.Equals("Jarvis 2.0", StringComparison.OrdinalIgnoreCase)) return true;
      if (procName.ToLowerInvariant().Contains(q) || title.ToLowerInvariant().Contains(q)) {
        target = hWnd;
        matchedApp = procName;
        matchedTitle = title;
        return false;
      }
      return true;
    }, IntPtr.Zero);

    if (target == IntPtr.Zero) return null;
    if (IsIconic(target)) ShowWindow(target, 9); // SW_RESTORE
    SetForegroundWindow(target);
    return new string[] { matchedApp, matchedTitle };
  }

  static void DrawCoordGrid(Graphics g, int w, int h) {
    using (Pen gridPen = new Pen(Color.FromArgb(46, 0, 255, 136), 1f))
    using (SolidBrush bgBrush = new SolidBrush(Color.FromArgb(165, 2, 14, 10)))
    using (SolidBrush txtBrush = new SolidBrush(Color.FromArgb(230, 140, 255, 200)))
    using (Font font = new Font("Consolas", 8.5f, FontStyle.Bold)) {
      for (int step = 100; step <= 900; step += 100) {
        int gx = (int)Math.Round((step / 1000.0) * w);
        int gy = (int)Math.Round((step / 1000.0) * h);
        g.DrawLine(gridPen, gx, 0, gx, h);
        g.DrawLine(gridPen, 0, gy, w, gy);
        string lbl = step.ToString();
        g.FillRectangle(bgBrush, gx - 12, 2, 24, 13);
        g.DrawString(lbl, font, txtBrush, gx - 11, 2);
        g.FillRectangle(bgBrush, 2, gy - 6, 24, 13);
        g.DrawString(lbl, font, txtBrush, 3, gy - 6);
      }
    }
  }

  static string ComputeFastSampleHash(Bitmap bmp) {
    ulong hash = 14695981039346656037UL;
    int stepX = Math.Max(1, bmp.Width / 16);
    int stepY = Math.Max(1, bmp.Height / 12);
    for (int y = stepY / 2; y < bmp.Height; y += stepY) {
      for (int x = stepX / 2; x < bmp.Width; x += stepX) {
        Color c = bmp.GetPixel(x, y);
        uint q = (uint)(((c.R >> 4) << 8) | ((c.G >> 4) << 4) | (c.B >> 4));
        hash ^= q;
        hash *= 1099511628211UL;
      }
    }
    return hash.ToString("x16");
  }

  public static string[] CaptureScreenBase64(int maxWidth, int quality, bool drawGrid) {
    Rectangle bounds = Screen.PrimaryScreen.Bounds;
    int srcW = Math.Max(1, bounds.Width);
    int srcH = Math.Max(1, bounds.Height);
    int dstW = srcW;
    int dstH = srcH;
    if (maxWidth > 0 && srcW > maxWidth) {
      dstW = maxWidth;
      dstH = Math.Max(1, (int)Math.Round(srcH * ((double)maxWidth / srcW)));
    }
    using (Bitmap full = new Bitmap(srcW, srcH)) {
      using (Graphics g = Graphics.FromImage(full)) {
        g.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
      }
      using (Bitmap target = (dstW == srcW && dstH == srcH) ? full : new Bitmap(dstW, dstH)) {
        if (target != full) {
          using (Graphics g2 = Graphics.FromImage(target)) {
            g2.InterpolationMode = InterpolationMode.Bilinear;
            g2.CompositingQuality = CompositingQuality.HighSpeed;
            g2.DrawImage(full, 0, 0, dstW, dstH);
          }
        }
        string frameHash = ComputeFastSampleHash(target);
        if (drawGrid) {
          using (Graphics gGrid = Graphics.FromImage(target)) {
            DrawCoordGrid(gGrid, dstW, dstH);
          }
        }
        using (MemoryStream ms = new MemoryStream()) {
          ImageCodecInfo jpgEncoder = null;
          foreach (var c in ImageCodecInfo.GetImageEncoders()) {
            if (c.FormatID == ImageFormat.Jpeg.Guid) { jpgEncoder = c; break; }
          }
          if (jpgEncoder != null) {
            using (EncoderParameters ep = new EncoderParameters(1)) {
              ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(25, Math.Min(95, quality)));
              target.Save(ms, jpgEncoder, ep);
            }
          } else {
            target.Save(ms, ImageFormat.Jpeg);
          }
          string b64 = Convert.ToBase64String(ms.ToArray());
          return new string[] { b64, srcW.ToString(), srcH.ToString(), dstW.ToString(), dstH.ToString(), frameHash };
        }
      }
    }
  }
}
`;

const PS_LOOP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$cs = @'
${CSHARP_SOURCE}
'@
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing, System.Windows.Forms
[JarvisWinInput]::InitDpi()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  # Ultra-fast fire-and-forget window move path: M|hwnd|x|y (zero JSON parse/serialize, zero stdout round-trip)
  if ($line.Length -gt 2 -and $line[0] -eq 'M' -and $line[1] -eq '|') {
    try {
      $parts = $line.Split('|')
      if ($parts.Length -ge 4) {
        $fw = if ($parts.Length -ge 5) { [int]$parts[4] } else { 0 }
        $fh = if ($parts.Length -ge 6) { [int]$parts[5] } else { 0 }
        [void][JarvisWinInput]::MoveWindowTo([int64]$parts[1], [int]$parts[2], [int]$parts[3], $fw, $fh)
      }
    } catch { }
    continue
  }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = [int]$req.id
    $cmd = [string]$req.cmd
    $payload = @{ id = $id; ok = $true }

    if ($cmd -eq 'ping') {
      $p = [JarvisWinInput]::GetPos()
      $payload.x = $p.X
      $payload.y = $p.Y
    } elseif ($cmd -eq 'click') {
      $restore = if ($req.PSObject.Properties['restoreCursor']) { [bool]$req.restoreCursor } else { $true }
      [JarvisWinInput]::AtomicClick([int]$req.x, [int]$req.y, [bool]$req.right, [bool]$req.doubleClick, $restore)
      $payload.x = [int]$req.x
      $payload.y = [int]$req.y
    } elseif ($cmd -eq 'scroll') {
      [JarvisWinInput]::AtomicScroll([int]$req.deltaY, [int]$req.deltaX, [bool]$req.hasPoint, [int]$req.x, [int]$req.y)
    } elseif ($cmd -eq 'drag') {
      [JarvisWinInput]::AtomicDrag([int]$req.fromX, [int]$req.fromY, [int]$req.toX, [int]$req.toY)
    } elseif ($cmd -eq 'type') {
      [JarvisWinInput]::PasteUnicodeText([string]$req.text, [bool]$req.pressEnter)
    } elseif ($cmd -eq 'pressKey') {
      $modArr = @()
      if ($req.mods) {
        foreach ($m in $req.mods) { $modArr += [uint16]$m }
      }
      if ($req.charCode) {
        $shift = $false
        $vk = [JarvisWinInput]::CharToVk([char][int]$req.charCode, [ref]$shift)
        if ($vk -eq 0) { throw "Cannot map character to virtual key" }
        if ($shift -and -not ($modArr -contains [uint16]0x10)) { $modArr += [uint16]0x10 }
        [JarvisWinInput]::PressKeyCombo([uint16[]]$modArr, $vk)
      } else {
        [JarvisWinInput]::PressKeyCombo([uint16[]]$modArr, [uint16]$req.vk)
      }
    } elseif ($cmd -eq 'volume') {
      $step = 1
      if ($req.action -eq 'up') { $vk = [uint16]0xAF; $step = 3 }
      elseif ($req.action -eq 'down') { $vk = [uint16]0xAE; $step = 3 }
      else { $vk = [uint16]0xAD; $step = 1 }
      for ($i = 0; $i -lt $step; $i++) {
        [JarvisWinInput]::PressKeyCombo([uint16[]]@(), $vk)
        Start-Sleep -Milliseconds 25
      }
    } elseif ($cmd -eq 'listWindows') {
      $raw = [JarvisWinInput]::ListVisibleWindows()
      $items = @()
      foreach ($r in $raw) {
        $items += @{ app = $r[0]; title = $r[1] }
      }
      $payload.windows = @($items)
    } elseif ($cmd -eq 'getActiveWindow') {
      $aw = [JarvisWinInput]::GetActiveTargetWindow()
      if ($aw) {
        $wx = [int]$aw[2]; $wy = [int]$aw[3]; $ww = [int]$aw[4]; $wh = [int]$aw[5]
        $payload.app = $aw[0]
        $payload.title = $aw[1]
        $payload.rect = @{ x = $wx; y = $wy; width = $ww; height = $wh }
        $payload.centerX = [int]($wx + [math]::Floor($ww / 2))
        $payload.centerY = [int]($wy + [math]::Floor($wh / 2))
      } else {
        $payload.ok = $false
        $payload.error = "No active desktop window found"
      }
    } elseif ($cmd -eq 'focusWindow') {
      $hit = [JarvisWinInput]::FocusMatchingWindow([string]$req.query)
      if ($hit) {
        $payload.matched = $true
        $payload.app = $hit[0]
        $payload.title = $hit[1]
      } else {
        $payload.ok = $false
        $payload.error = "No open window matched: $($req.query)"
      }
    } elseif ($cmd -eq 'screenshot') {
      $mw = if ($req.maxWidth) { [int]$req.maxWidth } else { 960 }
      $q = if ($req.quality) { [int]$req.quality } else { 62 }
      $grid = if ($req.PSObject.Properties['drawGrid']) { [bool]$req.drawGrid } else { $true }
      $res = [JarvisWinInput]::CaptureScreenBase64($mw, $q, $grid)
      $payload.base64 = $res[0]
      $payload.physicalWidth = [int]$res[1]
      $payload.physicalHeight = [int]$res[2]
      $payload.imageWidth = [int]$res[3]
      $payload.imageHeight = [int]$res[4]
      $payload.screenHash = $res[5]
    } elseif ($cmd -eq 'observe') {
      $mw = if ($req.maxWidth) { [int]$req.maxWidth } else { 960 }
      $q = if ($req.quality) { [int]$req.quality } else { 62 }
      $grid = if ($req.PSObject.Properties['drawGrid']) { [bool]$req.drawGrid } else { $true }
      $res = [JarvisWinInput]::CaptureScreenBase64($mw, $q, $grid)
      $payload.base64 = $res[0]
      $payload.physicalWidth = [int]$res[1]
      $payload.physicalHeight = [int]$res[2]
      $payload.imageWidth = [int]$res[3]
      $payload.imageHeight = [int]$res[4]
      $payload.screenHash = $res[5]
      $aw = [JarvisWinInput]::GetActiveTargetWindow()
      if ($aw) {
        $wx = [int]$aw[2]; $wy = [int]$aw[3]; $ww = [int]$aw[4]; $wh = [int]$aw[5]
        $payload.activeWindow = @{
          app = $aw[0]; title = $aw[1];
          rect = @{ x = $wx; y = $wy; width = $ww; height = $wh };
          centerX = [int]($wx + [math]::Floor($ww / 2));
          centerY = [int]($wy + [math]::Floor($wh / 2))
        }
      }
      $rawW = [JarvisWinInput]::ListVisibleWindows()
      $winItems = @()
      $limitW = [math]::Min(12, $rawW.Count)
      for ($i = 0; $i -lt $limitW; $i++) {
        $winItems += @{ app = $rawW[$i][0]; title = $rawW[$i][1] }
      }
      $payload.windows = @($winItems)
    } elseif ($cmd -eq 'grabWindow') {
      $gw = [JarvisWinInput]::GrabActiveWindow()
      if ($gw) {
        $payload.app = $gw[0]
        $payload.title = $gw[1]
        $payload.rect = @{ x = [int]$gw[2]; y = [int]$gw[3]; width = [int]$gw[4]; height = [int]$gw[5] }
        $payload.hwnd = [string]$gw[6]
        $payload.workArea = @{ x = [int]$gw[7]; y = [int]$gw[8]; width = [int]$gw[9]; height = [int]$gw[10] }
        $payload.wasMaximized = ($gw.Length -gt 11 -and $gw[11] -eq '1')
      } else {
        $payload.ok = $false
        $payload.error = "No movable window found"
      }
    } elseif ($cmd -eq 'moveWindow') {
      $w = if ($req.width) { [int]$req.width } else { 0 }
      $h = if ($req.height) { [int]$req.height } else { 0 }
      $okMove = [JarvisWinInput]::MoveWindowTo([int64]$req.hwnd, [int]$req.x, [int]$req.y, $w, $h)
      $payload.ok = [bool]$okMove
      if (-not $okMove) { $payload.error = "Could not move window" }
    } elseif ($cmd -eq 'windowAction') {
      $hw = if ($req.hwnd) { [int64]$req.hwnd } else { [int64]0 }
      $actStr = [string]$req.action
      $resA = [JarvisWinInput]::PerformWindowAction($actStr, $hw)
      if ($resA -and $resA[0] -eq 'ok') {
        $payload.app = $resA[1]
        $payload.title = $resA[2]
        $payload.rect = @{ x = [int]$resA[3]; y = [int]$resA[4]; width = [int]$resA[5]; height = [int]$resA[6] }
        if ($actStr -eq 'next_window' -or $actStr -eq 'prev_window') {
          $snap = [JarvisWinInput]::GetLastCycleSnapshot()
          $snapItems = @()
          $lim = [math]::Min(10, $snap.Count)
          for ($si = 0; $si -lt $lim; $si++) {
            $snapItems += @{ app = $snap[$si][0]; title = $snap[$si][1]; hwnd = [string]$snap[$si][6] }
          }
          $payload.windows = @($snapItems)
          $payload.activeIndex = [int][JarvisWinInput]::GetLastCycleIndex()
        }
      } else {
        $payload.ok = $false
        $payload.error = if ($resA -and $resA.Length -gt 1) { $resA[1] } else { "Window action failed" }
      }
    } else {
      $payload.ok = $false
      $payload.error = "Unknown command: $cmd"
    }

    $json = $payload | ConvertTo-Json -Compress -Depth 4
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {
    $errId = if ($req -and $req.id) { [int]$req.id } else { 0 }
    $errObj = @{ id = $errId; ok = $false; error = $_.Exception.Message }
    [Console]::Out.WriteLine(($errObj | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
`;

export const WIN_MOD_VK = {
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  opt: 0x12,
  option: 0x12,
  shift: 0x10,
  win: 0x5b,
  cmd: 0x11, // fallback Ctrl on Windows if a cmd shortcut slips through
  command: 0x11,
  meta: 0x5b,
  super: 0x5b,
};

export const WIN_KEY_VK = {
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  escape: 0x1b,
  esc: 0x1b,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
  '+': 0xbb,
  '=': 0xbb,
  '-': 0xbd,
  ',': 0xbc,
  '.': 0xbe,
  '/': 0xbf,
  '[': 0xdb,
  ']': 0xdd,
};

export function mapKeyToWinVk(rawKey, modifiers = []) {
  const key = String(rawKey || '').trim();
  const lower = key.toLowerCase();
  const mods = [
    ...new Set(
      (Array.isArray(modifiers) ? modifiers : [])
        .map((m) => WIN_MOD_VK[String(m || '').toLowerCase().trim()])
        .filter(Boolean),
    ),
  ];

  if (typeof WIN_KEY_VK[lower] === 'number') {
    return { mods, vk: WIN_KEY_VK[lower] };
  }
  if (/^[a-z]$/i.test(key)) {
    return { mods, vk: key.toUpperCase().charCodeAt(0) };
  }
  if (/^[0-9]$/.test(key)) {
    return { mods, vk: key.charCodeAt(0) };
  }
  if (key.length === 1) {
    return { mods, charCode: key.charCodeAt(0) };
  }
  return { mods, vk: null };
}

class WinInputClient {
  constructor() {
    this.proc = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = '';
  }

  ensureStarted() {
    if (process.platform !== 'win32') {
      return Promise.reject(new Error('WinInputClient is Windows-only'));
    }
    if (this.proc && this.readyPromise) return this.readyPromise;

    const scriptPath = path.join(os.tmpdir(), 'jarvis-win-input-worker.ps1');
    fs.writeFileSync(scriptPath, PS_LOOP_SCRIPT, 'utf8');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.proc = child;
    this.stdoutBuf = '';

    let resolveReady;
    let rejectReady;
    this.readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    let readySettled = false;

    const failAll = (msg) => {
      if (!readySettled) {
        readySettled = true;
        rejectReady(new Error(msg));
      }
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.resolve({ ok: false, error: msg });
      }
      this.pending.clear();
      this.proc = null;
      this.readyPromise = null;
    };

    const stderrChunks = [];
    child.stderr?.on('data', (d) => stderrChunks.push(d.toString('utf8')));

    child.stdout?.on('data', (chunk) => {
      this.stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = this.stdoutBuf.indexOf('\n')) !== -1) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (parsed.ready && !readySettled) {
          readySettled = true;
          resolveReady(true);
          continue;
        }
        const entry = this.pending.get(parsed.id);
        if (entry) {
          this.pending.delete(parsed.id);
          clearTimeout(entry.timer);
          entry.resolve(parsed);
        }
      }
    });

    child.on('error', (err) => failAll(err?.message || 'WinInput worker failed'));
    child.on('exit', (code) => {
      const errText = stderrChunks.join('').trim() || `WinInput worker exited (${code})`;
      failAll(errText);
    });

    return this.readyPromise;
  }

  async send(cmdObj, timeoutMs = 10000) {
    try {
      await this.ensureStarted();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!this.proc || !this.proc.stdin?.writable) {
      return { ok: false, error: 'WinInput worker stdin unavailable' };
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, ...cmdObj });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: `WinInput command timed out (${cmdObj.cmd})` });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        this.proc.stdin.write(`${payload}\n`, 'utf8');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  sendFastMove(hwnd, x, y, w = 0, h = 0) {
    if (process.platform !== 'win32' || !hwnd) return false;
    if (!this.proc || !this.proc.stdin?.writable) {
      this.ensureStarted().catch(() => {});
      return false;
    }
    try {
      const line =
        w > 0 && h > 0
          ? `M|${hwnd}|${Math.round(x)}|${Math.round(y)}|${Math.round(w)}|${Math.round(h)}\n`
          : `M|${hwnd}|${Math.round(x)}|${Math.round(y)}\n`;
      this.proc.stdin.write(line, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  shutdown() {
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: 'Shutting down' });
    }
    this.pending.clear();
    if (this.proc) {
      try {
        this.proc.stdin?.end();
      } catch {
        // ignore
      }
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.readyPromise = null;
  }
}

const singleton = new WinInputClient();

export function runWinInput(cmdObj, timeoutMs = 10000) {
  return singleton.send(cmdObj, timeoutMs);
}

export function sendWinMoveFast(hwnd, x, y, w = 0, h = 0) {
  return singleton.sendFastMove(hwnd, x, y, w, h);
}

export function warmUpWinInputHelper() {
  if (process.platform !== 'win32') return;
  singleton.ensureStarted().catch(() => {});
}

export function shutdownWinInputHelper() {
  singleton.shutdown();
}
