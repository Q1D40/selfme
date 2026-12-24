using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using Windows.Graphics.Capture;

internal sealed class AwakenFailure(string code, string message) : Exception(message)
{
    internal string Code { get; } = code;
}

internal record Bounds(double X, double Y, double Width, double Height)
{
    internal bool Contains(Point point) => point.X >= X && point.X < X + Width && point.Y >= Y && point.Y < Y + Height;
    internal Bounds Offset(double x, double y) => this with { X = X + x, Y = Y + y };
    internal bool Matches(Bounds other) => Math.Abs(X - other.X) <= 2 && Math.Abs(Y - other.Y) <= 2 &&
        Math.Abs(Width - other.Width) <= 2 && Math.Abs(Height - other.Height) <= 2;
}
[StructLayout(LayoutKind.Sequential)] internal readonly record struct Point(int X, int Y);

internal static partial class AwakenHost
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull };
    private static readonly IntPtr PerMonitorAware = -4;
    private const uint Move = 0x0001, Down = 0x0002, Up = 0x0004, Wheel = 0x0800, HWheel = 0x1000;

    private static long cancelledThrough;
    private static long requestId;
    private static bool Cancelled => Volatile.Read(ref requestId) <= Volatile.Read(ref cancelledThrough);
    private static void CheckActive() { if (Cancelled) throw VisualFailure("cancelled"); }

    [MTAThread]
    private static async Task Main()
    {
        SetProcessDpiAwarenessContext(PerMonitorAware);
        Console.InputEncoding = Encoding.UTF8;
        Console.OutputEncoding = new UTF8Encoding(false);
        var queue = System.Threading.Channels.Channel.CreateUnbounded<string>();
        _ = Task.Run(() => {
            try {
                while (Console.ReadLine() is { } line) {
                    try {
                        using var doc = JsonDocument.Parse(line);
                        if (doc.RootElement.TryGetProperty("cancelThrough", out var until))
                            Interlocked.Exchange(ref cancelledThrough, Math.Max(cancelledThrough, until.GetInt64()));
                        else queue.Writer.TryWrite(line);
                    } catch (Exception) { /* ignore malformed envelopes */ }
                }
            } finally {
                Interlocked.Exchange(ref cancelledThrough, long.MaxValue);
                queue.Writer.TryComplete();
            }
        });
        await foreach (var line in queue.Reader.ReadAllAsync()) {
            using var doc = JsonDocument.Parse(line);
            var request = doc.RootElement;
            if (!request.TryGetProperty("id", out var token) || !token.TryGetInt64(out var id) || id <= requestId) continue;
            Interlocked.Exchange(ref requestId, id);
            try {
                var op = Text(request, "operation");
                object value;
                if (op == "barrier") {
                    var through=request.GetProperty("through").GetInt64();
                    if (through>=id || through>Volatile.Read(ref cancelledThrough)) throw VisualFailure("protocol");
                    value=new { through };
                }
                else if (op == "identify") value = new { protocol = 1, service = "awaken" };
                else if (op == "permissions") value = new { screen = GraphicsCaptureSession.IsSupported(), input = true };
                else if (op is "visualDisplay" or "visualFrame" or "visualInput" or "visualTarget") {
                    CheckActive();
                    value = await VisualDesktop(op,request);
                } else throw VisualFailure("operation");
                Console.WriteLine(JsonSerializer.Serialize(new { id, ok = true, value }, Json));
            } catch (Exception error) {
                Console.WriteLine(JsonSerializer.Serialize(new { id, ok = false, code = (error as AwakenFailure)?.Code ?? "native_error" }, Json));
            }
        }
    }
    private static string? Text(JsonElement element, string key) => element.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() : null;
    private static int Integer(JsonElement element, string key) => element.TryGetProperty(key, out var field) && field.TryGetInt32(out var value) ? value : 0;

    private static bool IsSelfMe(string value) =>
        NameMatches(value, "SelfMe") || NameMatches(value, "SelfMe Dev") ||
        NameMatches(value, "ai.selfme.desktop") || NameMatches(value, "ai.selfme.desktop.dev");

    private static bool NameMatches(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    private static bool Focused(IntPtr window) => !IsIconic(window) && GetAncestor(GetForegroundWindow(), 2) == window;
    private static bool Hits(IntPtr window, Point point) => GetAncestor(WindowFromPoint(point), 2) == window;

    private static bool BelongsToWindow(AutomationElement element, IntPtr window)
    {
        var root = AutomationElement.FromHandle(window);
        for (var node = element; node != null; node = TreeWalker.RawViewWalker.GetParent(node))
        {
            if (node.Equals(root)) return true;
            var handle = new IntPtr(node.Current.NativeWindowHandle);
            if (handle != IntPtr.Zero && GetAncestor(handle, 2) != window) return false;
        }
        return false;
    }

    private static void Keyboard(string kind, JsonElement action)
    {
        var events = new List<Input>();
        if (new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }.Any(key => (GetAsyncKeyState(key) & 0x8000) != 0))
            throw new AwakenFailure("input", "请先松开键盘上的组合键。");
        if (kind == "type")
        {
            foreach (var unit in Text(action, "text") ?? "")
            {
                events.Add(KeyInput(0, unit, 4));
                events.Add(KeyInput(0, unit, 6));
            }
        }
        else
        {
            var name = Text(action, "key")?.ToLowerInvariant() ?? "";
            ushort key = name switch {
                "arrowup" => 0x26, "arrowdown" => 0x28, "arrowleft" => 0x25, "arrowright" => 0x27,
                "tab" => 0x09, "escape" => 0x1b, _ => throw VisualFailure("not_actionable")
            };
            events.Add(KeyInput(key, 0, 0));
            events.Add(KeyInput(key, 0, 2));
        }
        Dispatch([.. events]);
    }

    private static Input MouseAt(Point point)
    {
        int screenX = GetSystemMetrics(76), screenY = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
        if (width < 2 || height < 2 || point.X < screenX || point.Y < screenY || point.X >= screenX + width || point.Y >= screenY + height)
            throw new AwakenFailure("coordinates", "目标位置不在可交互的屏幕内。");
        return new Input { Data = new InputData { Mouse = new MouseInput { X = (int)Math.Round((point.X - screenX) * 65535D / (width - 1)),
            Y = (int)Math.Round((point.Y - screenY) * 65535D / (height - 1)), Flags = Move | 0x4000 | 0x8000 } } };
    }
    private static Input MouseButton(uint flag, int data = 0) => new() { Data = new InputData { Mouse = new MouseInput { Flags = flag, Data = unchecked((uint)data) } } };
    private static Input KeyInput(ushort key, ushort scan, uint flag) => new() { Type = 1, Data = new InputData { Keyboard = new KeyboardInput { Key = key, Scan = scan, Flags = flag } } };
    private static void Dispatch(params Input[] inputs)
    {
        CheckActive();
        DispatchRaw(inputs);
    }
    private static void DispatchRaw(params Input[] inputs)
    {
        if (inputs.Length==0) throw VisualFailure("not_actionable");
        var size=Marshal.SizeOf<Input>();
        var sent=(int)SendInput((uint)inputs.Length,inputs,size);
        if (sent==inputs.Length) return;
        // A partial SendInput must not leave a pressed button or modifier.
        // Release only the down events this request actually delivered.
        var releases=new List<Input>();
        for(int i=0;i<sent;i++){
            var e=inputs[i];
            if(e.Type==1){
                var k=e.Data.Keyboard;
                if((k.Flags&2)==0) releases.Add(KeyInput(k.Key,k.Scan,k.Flags|2));
                else releases.RemoveAll(r=>r.Type==1 && r.Data.Keyboard.Key==k.Key && r.Data.Keyboard.Scan==k.Scan);
            }else{
                uint f=e.Data.Mouse.Flags;
                if(f==Down || f==8)releases.Add(MouseButton(f==Down ? Up : 16));
                if(f==Up || f==16)releases.RemoveAll(r=>r.Type==0 && r.Data.Mouse.Flags==f);
            }
        }
        releases.Reverse();
        if(releases.Count>0)SendInput((uint)releases.Count,[..releases],size);
        throw VisualFailure("input");
    }

    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Type; public InputData Data; }
    [StructLayout(LayoutKind.Explicit)] private struct InputData
    { [FieldOffset(0)] public MouseInput Mouse; [FieldOffset(0)] public KeyboardInput Keyboard; }
    [StructLayout(LayoutKind.Sequential)] private struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] private struct KeyboardInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }
    private delegate bool WindowCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flag);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attr, out Rect rect, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attr, out int value, int size);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rect CaretRect;
    }
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(int threadId, ref GuiThreadInfo info);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point cursor);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, [In] Input[] inputs, int size);
}
