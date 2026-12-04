using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Interop;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Tray;

/// <summary>
/// A notification-area icon on Shell_NotifyIcon version 4, which (unlike WinForms' NotifyIcon) tells when the pointer
/// starts and stops resting on it (NIN_POPUPOPEN / NIN_POPUPCLOSE) instead of showing a plain tooltip, so the app can
/// show its own popup. Re-adds itself when Explorer restarts. Create and use on the UI thread.
/// </summary>
public sealed class ShellTrayIcon : IDisposable
{
    private const int CallbackMessage = 0x8000 + 0x51; // WM_APP + 0x51
    private const uint IconId = 1;

    private const uint NIM_ADD = 0, NIM_MODIFY = 1, NIM_DELETE = 2, NIM_SETVERSION = 4;
    private const uint NIF_MESSAGE = 0x1, NIF_ICON = 0x2, NIF_TIP = 0x4, NIF_INFO = 0x10;
    private const uint NIIF_WARNING = 0x2, NIIF_RESPECT_QUIET_TIME = 0x80;
    private const uint NOTIFYICON_VERSION_4 = 4;
    private const int NIN_SELECT = 0x400, NIN_KEYSELECT = 0x401, NIN_POPUPOPEN = 0x406, NIN_POPUPCLOSE = 0x407;
    private const int NIN_BALLOONHIDE = 0x403, NIN_BALLOONTIMEOUT = 0x404, NIN_BALLOONUSERCLICK = 0x405;

    private readonly HwndSource _window;
    private readonly int _taskbarCreated;
    private Icon? _icon;
    private string _tip = "";
    private bool _visible;
    private bool _added;

    public ShellTrayIcon()
    {
        // A hidden top-level window rather than a message-only one: those miss the TaskbarCreated broadcast.
        _window = new HwndSource(new HwndSourceParameters("DoubleTaskbar battery icon") { Width = 0, Height = 0, WindowStyle = 0 });
        _window.AddHook(WndProc);
        _taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    }

    public event Action? HoverStart;

    public event Action? HoverEnd;

    public event Action? Click;

    /// <summary>The notification from <see cref="ShowBalloon"/> left the screen (timed out, clicked or closed).</summary>
    public event Action? BalloonEnd;

    public Icon? Icon
    {
        get => _icon;
        set
        {
            _icon = value;
            Update();
        }
    }

    /// <summary>Accessible name (read by screen readers; the tooltip itself is replaced by the app's popup).</summary>
    public string Tip
    {
        get => _tip;
        set
        {
            _tip = value.Length > 127 ? value[..127] : value;
            Update();
        }
    }

    public bool Visible
    {
        get => _visible;
        set
        {
            _visible = value;
            Update();
        }
    }

    /// <summary>Where the icon is on screen, in physical pixels; null while it is not shown (or hidden in the overflow).</summary>
    public PixelRect? Bounds
    {
        get
        {
            if (!_added)
            {
                return null;
            }

            var id = new NOTIFYICONIDENTIFIER { cbSize = (uint)Marshal.SizeOf<NOTIFYICONIDENTIFIER>(), hWnd = _window.Handle, uID = IconId };
            return Shell_NotifyIconGetRect(ref id, out var rect) == 0 ? rect : null;
        }
    }

    /// <summary>
    /// A Windows notification from this icon (a toast on Windows 10/11, held back during Do not disturb). False when the
    /// icon is not shown, so there is nothing to send it from.
    /// </summary>
    public bool ShowBalloon(string title, string text)
    {
        if (!_added)
        {
            return false;
        }

        var data = Data(NIF_INFO);
        data.szInfoTitle = title.Length > 63 ? title[..63] : title;
        data.szInfo = text.Length > 255 ? text[..255] : text;
        data.dwInfoFlags = NIIF_WARNING | NIIF_RESPECT_QUIET_TIME;
        return Shell_NotifyIcon(NIM_MODIFY, ref data);
    }

    public void Dispose()
    {
        Remove();
        _window.RemoveHook(WndProc);
        _window.Dispose();
    }

    private void Update()
    {
        if (!_visible || _icon is null)
        {
            Remove();
            return;
        }

        var data = Data(NIF_MESSAGE | NIF_ICON | NIF_TIP);
        if (_added && Shell_NotifyIcon(NIM_MODIFY, ref data))
        {
            return;
        }

        _added = Shell_NotifyIcon(NIM_ADD, ref data);
        if (_added)
        {
            data.uVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIcon(NIM_SETVERSION, ref data);
        }
    }

    private void Remove()
    {
        if (!_added)
        {
            return;
        }

        var data = Data(0);
        Shell_NotifyIcon(NIM_DELETE, ref data);
        _added = false;
    }

    private NOTIFYICONDATAW Data(uint flags) => new()
    {
        cbSize = (uint)Marshal.SizeOf<NOTIFYICONDATAW>(),
        hWnd = _window.Handle,
        uID = IconId,
        uFlags = flags,
        uCallbackMessage = CallbackMessage,
        hIcon = _icon?.Handle ?? 0,
        szTip = _tip,
    };

    private nint WndProc(nint hwnd, int msg, nint wParam, nint lParam, ref bool handled)
    {
        if (msg == _taskbarCreated && _taskbarCreated != 0)
        {
            // Explorer restarted and forgot every icon.
            _added = false;
            Update();
        }
        else if (msg == CallbackMessage)
        {
            // Version 4: the event is in the low word of lParam.
            switch ((int)(lParam & 0xFFFF))
            {
                case NIN_POPUPOPEN:
                    HoverStart?.Invoke();
                    break;
                case NIN_POPUPCLOSE:
                    HoverEnd?.Invoke();
                    break;
                case NIN_SELECT:
                case NIN_KEYSELECT:
                    Click?.Invoke();
                    break;
                case NIN_BALLOONHIDE:
                case NIN_BALLOONTIMEOUT:
                case NIN_BALLOONUSERCLICK:
                    BalloonEnd?.Invoke();
                    break;
            }

            handled = true;
        }

        return 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONDATAW
    {
        public uint cbSize;
        public nint hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public nint hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
        public uint dwState;
        public uint dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string szInfo;
        public uint uVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string szInfoTitle;
        public uint dwInfoFlags;
        public Guid guidItem;
        public nint hBalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NOTIFYICONIDENTIFIER
    {
        public uint cbSize;
        public nint hWnd;
        public uint uID;
        public Guid guidItem;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Shell_NotifyIcon(uint message, ref NOTIFYICONDATAW data);

    [DllImport("shell32.dll")]
    private static extern int Shell_NotifyIconGetRect(ref NOTIFYICONIDENTIFIER identifier, out PixelRect rect);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int RegisterWindowMessage(string name);
}
