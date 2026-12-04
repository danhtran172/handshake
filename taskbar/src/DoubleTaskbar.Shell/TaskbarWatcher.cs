using System.Collections.Concurrent;
using System.ComponentModel;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

/// <summary>
/// Re-detects taskbars when Windows signals that they may have moved, resized or been recreated.
/// Runs its own thread with a hidden top-level window (message-only windows do not get broadcasts).
/// </summary>
/// <remarks>
/// <see cref="Changed"/> is raised on the watcher thread; marshal to the UI thread before touching windows.
/// Auto-hide slide in/out is not reported: it moves the window without changing any setting.
/// Use <see cref="TaskbarInfo.ShownBand"/> to place things clear of an auto-hide taskbar instead.
/// </remarks>
public sealed unsafe class TaskbarWatcher : IDisposable
{
    private const string ClassName = "DoubleTaskbar.TaskbarWatcher";
    private const nuint DebounceTimerId = 1;

    private static readonly ConcurrentDictionary<nint, TaskbarWatcher> s_watchers = new();
    private static readonly uint s_taskbarCreated = Win32.RegisterWindowMessage("TaskbarCreated");
    private static readonly Lock s_classLock = new();
    private static bool s_classRegistered;

    private readonly uint _debounceMs;
    private readonly Thread _thread;
    private nint _hwnd;
    private int _disposed;

    /// <summary>Raised once per burst of change notifications, with a fresh detection.</summary>
    public event Action<IReadOnlyList<TaskbarInfo>>? Changed;

    public TaskbarWatcher(TimeSpan? debounce = null)
    {
        _debounceMs = (uint)(debounce ?? TimeSpan.FromMilliseconds(250)).TotalMilliseconds;

        using var started = new ManualResetEventSlim();
        ExceptionDispatchInfo? startError = null;
        _thread = new Thread(() =>
        {
            try
            {
                Win32.SetThreadDpiAwarenessContext(Win32.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                _hwnd = CreateHiddenWindow();
                s_watchers[_hwnd] = this;
            }
            catch (Exception e)
            {
                startError = ExceptionDispatchInfo.Capture(e);
            }

            started.Set();
            if (startError is null)
            {
                PumpMessages();
            }
        })
        {
            IsBackground = true,
            Name = nameof(TaskbarWatcher),
        };
        _thread.Start();
        started.Wait();
        startError?.Throw();
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        Win32.PostMessage(_hwnd, Win32.WM_CLOSE, 0, 0);
        if (Thread.CurrentThread != _thread)
        {
            _thread.Join();
        }
    }

    private void PumpMessages()
    {
        while (Win32.GetMessage(out var msg, 0, 0, 0) > 0)
        {
            // Handled here rather than in WndProc so handler exceptions surface as ordinary managed exceptions.
            if (msg.message == Win32.WM_TIMER && msg.hwnd == _hwnd && (nuint)msg.wParam == DebounceTimerId)
            {
                Win32.KillTimer(_hwnd, DebounceTimerId);
                Changed?.Invoke(TaskbarDetector.DetectAll());
                continue;
            }

            Win32.TranslateMessage(in msg);
            Win32.DispatchMessage(in msg);
        }
    }

    private static nint CreateHiddenWindow()
    {
        var hInstance = Win32.GetModuleHandle(null);
        EnsureClassRegistered(hInstance);

        var hwnd = Win32.CreateWindowEx(Win32.WS_EX_TOOLWINDOW, ClassName, "", Win32.WS_POPUP, 0, 0, 0, 0, 0, 0, hInstance, 0);
        return hwnd != 0 ? hwnd : throw new Win32Exception(Marshal.GetLastPInvokeError());
    }

    private static void EnsureClassRegistered(nint hInstance)
    {
        lock (s_classLock)
        {
            if (s_classRegistered)
            {
                return;
            }

            fixed (char* className = ClassName)
            {
                var windowClass = new Win32.WNDCLASSEXW
                {
                    cbSize = (uint)sizeof(Win32.WNDCLASSEXW),
                    lpfnWndProc = &WndProc,
                    hInstance = hInstance,
                    lpszClassName = className,
                };
                if (Win32.RegisterClassEx(in windowClass) == 0 && Marshal.GetLastPInvokeError() != Win32.ERROR_CLASS_ALREADY_EXISTS)
                {
                    throw new Win32Exception(Marshal.GetLastPInvokeError());
                }
            }

            s_classRegistered = true;
        }
    }

    [UnmanagedCallersOnly]
    private static nint WndProc(nint hwnd, uint msg, nint wParam, nint lParam)
    {
        if (s_watchers.TryGetValue(hwnd, out var watcher))
        {
            if (IsTaskbarChange(msg, wParam, lParam))
            {
                // Re-arming the timer restarts it, which collapses a burst of notifications into one detection.
                Win32.SetTimer(hwnd, DebounceTimerId, watcher._debounceMs, 0);
                return 0;
            }

            switch (msg)
            {
                case Win32.WM_CLOSE:
                    Win32.DestroyWindow(hwnd);
                    return 0;
                case Win32.WM_DESTROY:
                    s_watchers.TryRemove(hwnd, out _);
                    Win32.PostQuitMessage(0);
                    return 0;
            }
        }

        return Win32.DefWindowProc(hwnd, msg, wParam, lParam);
    }

    private static bool IsTaskbarChange(uint msg, nint wParam, nint lParam) => msg switch
    {
        Win32.WM_DISPLAYCHANGE or Win32.WM_DPICHANGED => true,
        // Explorer broadcasts "TraySettings" when taskbar settings change; SPI_SETWORKAREA covers moves and resizes.
        Win32.WM_SETTINGCHANGE => wParam == Win32.SPI_SETWORKAREA
            || (lParam != 0 && Marshal.PtrToStringUni(lParam) == "TraySettings"),
        // Sent after Explorer restarts and recreates its taskbars.
        _ => msg == s_taskbarCreated,
    };
}
