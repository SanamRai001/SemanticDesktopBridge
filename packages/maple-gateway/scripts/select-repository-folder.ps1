$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms

# The hub runs in the background. Windows may therefore leave its child dialog
# behind the browser. A WinForms timer retries activation on this STA UI thread
# while ShowDialog pumps messages, using the foreground thread's input queue.
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public sealed class MapleFolderDialogOwner : System.Windows.Forms.IWin32Window
{
    public IntPtr Handle { get; private set; }
    public MapleFolderDialogOwner(IntPtr handle) { Handle = handle; }
}

public static class MapleFolderDialogFocus
{
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    public static IntPtr CaptureForegroundWindow() { return GetForegroundWindow(); }
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool FlashWindow(IntPtr hwnd, bool invert);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

    private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_SHOWWINDOW = 0x0040;

    public static void Focus(int processId)
    {
        IntPtr dialog = IntPtr.Zero;
        EnumWindows((hwnd, _) => {
            if (!IsWindowVisible(hwnd)) return true;
            uint ownerPid;
            GetWindowThreadProcessId(hwnd, out ownerPid);
            if (ownerPid != (uint)processId) return true;
            var title = new StringBuilder(256);
            GetWindowText(hwnd, title, title.Capacity);
            if (String.Equals(title.ToString(), "Browse For Folder", StringComparison.OrdinalIgnoreCase)) {
                dialog = hwnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);

        if (dialog == IntPtr.Zero) return;

        uint foregroundPid;
        IntPtr foreground = GetForegroundWindow();
        uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out foregroundPid);
        uint currentThread = GetCurrentThreadId();
        bool attached = foregroundThread != 0 && foregroundThread != currentThread &&
            AttachThreadInput(currentThread, foregroundThread, true);
        try {
            ShowWindow(dialog, 9);
            SetWindowPos(dialog, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            BringWindowToTop(dialog);
            bool focused = SetForegroundWindow(dialog);
            SetWindowPos(dialog, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            if (!focused) FlashWindow(dialog, true);
        }
        finally {
            if (attached) AttachThreadInput(currentThread, foregroundThread, false);
        }
    }
}
'@

$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose a Git repository folder for Maple'
$dialog.ShowNewFolderButton = $false
$dialog.RootFolder = [System.Environment+SpecialFolder]::MyComputer
$focusTimer = New-Object System.Windows.Forms.Timer
$focusTimer.Interval = 250
$pickerProcessId = $PID
$focusTimer.Add_Tick({ [MapleFolderDialogFocus]::Focus($pickerProcessId) })

try {
    $focusTimer.Start()
    $ownerHandle = [MapleFolderDialogFocus]::CaptureForegroundWindow()
    if ($ownerHandle -ne [IntPtr]::Zero) {
        # Make the native dialog owned by the foreground app that initiated the request.
        # This is more reliable than trying to steal foreground focus after showing it.
        $owner = [MapleFolderDialogOwner]::new($ownerHandle)
        $result = $dialog.ShowDialog($owner)
    } else {
        $result = $dialog.ShowDialog()
    }
    if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {
        @{ status = 'SELECTED'; path = $dialog.SelectedPath } | ConvertTo-Json -Compress
    } else {
        @{ status = 'CANCELLED' } | ConvertTo-Json -Compress
    }
} finally {
    $focusTimer.Stop()
    $focusTimer.Dispose()
    $dialog.Dispose()
}
