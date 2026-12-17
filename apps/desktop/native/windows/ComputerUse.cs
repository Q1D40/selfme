using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Input;
using Windows.Graphics.Capture;

internal sealed class ComputerFailure(string code, string message) : Exception(message)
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

internal record WindowData(string Id, int Pid, string Application, string Title, Bounds Bounds, string? Instance = null);
internal record AppData(string Id, string Name, string? Path, string? Version, bool Running);
internal record ApplicationProcess(int Pid, string Instance);
internal record ApplicationState(bool Running, bool WindowReady, ApplicationProcess? Process);
internal record ControlData(int[] Path, string Role, string Name, string? Value, bool Press, bool Editable, bool Protected, Bounds? Bounds);

[StructLayout(LayoutKind.Sequential)] internal readonly record struct Point(int X, int Y);

internal static partial class ComputerUse
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly IntPtr PerMonitorAware = -4;
    private const uint Move = 0x0001, Down = 0x0002, Up = 0x0004, Wheel = 0x0800, HWheel = 0x1000;

    [MTAThread]
    private static async Task Main()
    {
        SetProcessDpiAwarenessContext(PerMonitorAware);
        Console.InputEncoding = Encoding.UTF8;
        Console.OutputEncoding = new UTF8Encoding(false);
        while (await Console.In.ReadLineAsync() is { } line)
        {
            string? id = null;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var request = doc.RootElement;
                id = Text(request, "id");
                if (id == null) continue;
                var value = await Handle(request);
                Console.WriteLine(JsonSerializer.Serialize(new { id, ok = true, value }, Json));
            }
            catch (Exception error)
            {
                if (id == null) continue;
                var known = error as ComputerFailure;
                if (known == null) Console.Error.WriteLine($"Computer Use: {error.GetType().Name} (0x{error.HResult:X8})");
                Console.WriteLine(JsonSerializer.Serialize(new { id, ok = false, code = known?.Code ?? "native_error",
                    error = known?.Message ?? "Windows 没能完成这项窗口操作。" }, Json));
            }
        }
    }

    private static string? Text(JsonElement element, string key) => element.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() : null;
    private static int Integer(JsonElement element, string key) => element.TryGetProperty(key, out var field) && field.TryGetInt32(out var value) ? value : 0;

    private static async Task<object> Handle(JsonElement request)
    {
        var operation = Text(request, "operation");
        if (operation == "permissions") return new { screen = GraphicsCaptureSession.IsSupported(), input = GetForegroundWindow() != IntPtr.Zero };
        if (operation == "find") return InstalledApps(Text(request, "application") ?? "");
        if (operation == "launch") return LaunchApp(Text(request, "applicationId") ?? "", request.TryGetProperty("reopen", out var reopen) && reopen.ValueKind == JsonValueKind.True);
        if (operation == "applicationState" || operation == "stopApplication")
        {
            var id = Text(request, "applicationId") ?? "";
            var instance = ApplicationInstance(request);
            return operation == "applicationState" ? InspectApp(id, instance) : await StopApp(id, instance);
        }
        if (operation == "list") return FindWindows(Text(request, "application") ?? "", Text(request, "title"), Text(request, "applicationId"), ApplicationInstance(request));
        if (!request.TryGetProperty("window", out var encoded) || encoded.Deserialize<WindowData>(Json) is not { } expected ||
            !long.TryParse(expected.Id, out var number)) throw new ComputerFailure("window", "未选择目标窗口。");
        var window = new IntPtr(number);
        var live = ReadWindow(window);
        if (live == null || live.Pid != expected.Pid || !string.Equals(live.Application, expected.Application, StringComparison.OrdinalIgnoreCase) ||
            (expected.Instance != null && live.Instance != expected.Instance))
            throw new ComputerFailure("window_closed", "目标窗口已关闭或不可用。");
        switch (operation)
        {
            case "state":
                var focused = Focused(window);
                if (!request.TryGetProperty("pointer", out var pointer)) return new { focused };
                var point = new Point(Integer(pointer, "x"), Integer(pointer, "y"));
                var pointerVisible = focused && live.Bounds.Contains(point) && Hits(window, point);
                if (!request.TryGetProperty("trackPointer", out var tracking) || tracking.ValueKind != JsonValueKind.True)
                    return new { focused, pointerVisible };
                var targetChanged = !live.Bounds.Matches(expected.Bounds);
                var hasCursor = GetCursorPos(out var cursor);
                var inWindow = focused && hasCursor && live.Bounds.Contains(cursor) && Hits(window, cursor);
                var stationary = Math.Abs(cursor.X - point.X) <= 2 && Math.Abs(cursor.Y - point.Y) <= 2;
                var pointerAtTarget = inWindow && !targetChanged && stationary;
                if (focused && !targetChanged && request.TryGetProperty("element", out var saved) && saved.ValueKind == JsonValueKind.Object)
                {
                    var prior = saved.Deserialize<ControlData>(Json);
                    var control = prior == null ? null : FindControl(window, prior.Path);
                    var current = control == null ? null : Describe(control, prior!.Path);
                    targetChanged = prior?.Bounds == null || current?.Bounds == null || current.Protected ||
                        current.Role != prior.Role || current.Name != prior.Name ||
                        !current.Bounds.Matches(prior.Bounds) || control!.Current.IsOffscreen;
                    pointerAtTarget = inWindow && !targetChanged && (stationary || current!.Press || current!.Editable)
                        && current!.Bounds!.Contains(cursor);
                }
                var inputStamp = focused ? HoverInputStamp(window) : null;
                var userIntervened = focused && Text(request, "inputStamp") is { } previous &&
                    ((inputStamp != null && inputStamp != previous && inputStamp != "none") ||
                    (inWindow && ((GetAsyncKeyState(2) & 0x8000) != 0 ||
                    ((GetAsyncKeyState(1) & 0x8000) != 0 && Actionable(window, cursor)))));
                return new { focused, pointerVisible, pointerAtTarget, targetChanged, inputStamp, userIntervened };
            case "focus":
                if (IsIconic(window)) ShowWindow(window, 9);
                SetForegroundWindow(window);
                for (var index = 0; index < 14; index++)
                {
                    if (Focused(window)) return new { focused = true };
                    await Task.Delay(50);
                }
                return new { focused = false };
            case "observe":
                var elements = ReadControls(window, live.Bounds);
                if (request.TryGetProperty("screenshot", out var capture) && capture.ValueKind == JsonValueKind.True)
                {
                    var frame = await WindowCapture.Read(window);
                    var current = ReadWindow(window);
                    if (current == null || current.Pid != live.Pid || !current.Bounds.Matches(live.Bounds))
                        throw new ComputerFailure("window_changed", "窗口位置已变化，请重新观察。");
                    return new { window = live, elements, frame.png, frame.width, frame.height };
                }
                return new { window = live, elements };
            case "closeWindow":
                if (!Focused(window)) throw new ComputerFailure("focus_changed", "目标窗口已失焦。");
                if (!live.Bounds.Matches(expected.Bounds))
                    throw new ComputerFailure("window_changed", "窗口位置已变化，请重新观察。");
                if (!PostMessage(window, 0x0010, UIntPtr.Zero, IntPtr.Zero))
                    throw new ComputerFailure("input", "目标窗口没有接受关闭请求。");
                for (var index = 0; index < 12; index++)
                {
                    if (!IsWindow(window)) return new { closed = true };
                    GetWindowThreadProcessId(window, out var currentPid);
                    if (currentPid != live.Pid) return new { closed = true };
                    await Task.Delay(55);
                }
                return new { closed = false };
            case "act":
                try { return await Act(window, live, expected, request); }
                catch (ElementNotAvailableException)
                {
                    throw new ComputerFailure("control_changed", "目标控件已变化，请重新观察。");
                }
            default: throw new ComputerFailure("operation", "当前电脑操作请求不可用。");
        }
    }

    private static ApplicationProcess? ApplicationInstance(JsonElement request) =>
        request.TryGetProperty("process", out var field) ? field.Deserialize<ApplicationProcess>(Json) : null;

    private static List<WindowData> FindWindows(string name, string? title, string? applicationId, ApplicationProcess? instance = null)
    {
        var matches = new List<WindowData>();
        EnumWindows((window, _) =>
        {
            if (ReadWindow(window) is { } candidate &&
                (title == null || candidate.Title.Contains(title, StringComparison.OrdinalIgnoreCase)))
            {
                try
                {
                    using var process = Process.GetProcessById(candidate.Pid);
                    var matched = applicationId == null
                        ? NameMatches(candidate.Application, name) || NameMatches(process.ProcessName, name) ||
                          NameMatches(process.ProcessName + ".exe", name)
                        : MatchesApplication(process, applicationId, instance) || FrameContainsApplication(window, applicationId, instance);
                    if (matched) matches.Add(candidate);
                }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
            }
            return matches.Count < 12;
        }, IntPtr.Zero);
        return matches;
    }

    private static bool FrameContainsApplication(IntPtr window, string applicationId, ApplicationProcess? instance)
    {
        var windowClass = new StringBuilder(64);
        if (GetClassName(window, windowClass, windowClass.Capacity) == 0 ||
            windowClass.ToString() != "ApplicationFrameWindow") return false;
        var matched = false;
        var visited = new HashSet<int>();
        EnumChildWindows(window, (child, _) =>
        {
            GetWindowThreadProcessId(child, out var pid);
            if (pid == 0 || !visited.Add(pid)) return true;
            try
            {
                using var process = Process.GetProcessById(pid);
                matched = MatchesApplication(process, applicationId, instance);
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            return !matched;
        }, IntPtr.Zero);
        return matched;
    }

    private static bool HasIdentity(Process process, string applicationId)
    {
        var handle = OpenProcess(0x1000, false, (uint)process.Id); // PROCESS_QUERY_LIMITED_INFORMATION
        if (handle == IntPtr.Zero) return false;
        try
        {
            if (Path.IsPathFullyQualified(applicationId))
            {
                var path = new StringBuilder(32768);
                var length = (uint)path.Capacity;
                return QueryFullProcessImageName(handle, 0, path, ref length) && NameMatches(path.ToString(), applicationId);
            }
            uint capacity = 0;
            if (GetApplicationUserModelId(handle, ref capacity, null) == 122 && capacity is > 0 and < 1024)
            {
                var id = new StringBuilder((int)capacity);
                return GetApplicationUserModelId(handle, ref capacity, id) == 0 && NameMatches(id.ToString(), applicationId);
            }
            return false;
        }
        finally { CloseHandle(handle); }
    }

    private static ApplicationProcess? Identify(Process process)
    {
        try
        {
            return process.HasExited ? null : new ApplicationProcess(process.Id, process.StartTime.ToUniversalTime().Ticks.ToString());
        }
        catch (System.ComponentModel.Win32Exception) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool MatchesApplication(Process process, string id, ApplicationProcess? instance = null) =>
        (instance == null || (process.Id == instance.Pid && Identify(process) == instance)) && HasIdentity(process, id);

    private static List<ApplicationProcess> RunningApps(string id, ApplicationProcess? instance = null)
    {
        if (id.Length == 0) return [];
        var results = new List<ApplicationProcess>();
        var processes = Path.IsPathFullyQualified(id)
            ? Process.GetProcessesByName(Path.GetFileNameWithoutExtension(id)) : Process.GetProcesses();
        foreach (var process in processes)
            using (process)
            {
                try
                {
                    if (MatchesApplication(process, id, instance) && Identify(process) is { } found)
                        results.Add(found);
                }
                catch (InvalidOperationException) { }
                catch (ArgumentException) { }
            }
        return results;
    }

    private static ApplicationState InspectApp(string id, ApplicationProcess? instance)
    {
        var processes = RunningApps(id, instance);
        var windows = FindWindows(id, null, id, instance);
        return new ApplicationState(processes.Count != 0 || windows.Count != 0, windows.Count != 0,
            processes.Count == 1 ? processes[0] : null);
    }

    private static async Task<object> StopApp(string id, ApplicationProcess? instance)
    {
        if (instance == null) throw new ComputerFailure("application_scope", "缺少已确认的应用进程。");
        var requested = false;
        try
        {
            using var process = Process.GetProcessById(instance.Pid);
            if (MatchesApplication(process, id, instance))
            {
                requested = process.CloseMainWindow();
                if (requested)
                {
                    using var wait = new CancellationTokenSource(1600);
                    try { await process.WaitForExitAsync(wait.Token); }
                    catch (OperationCanceledException) { }
                }
            }
        }
        catch (ArgumentException) { } // Already exited.
        catch (InvalidOperationException) { } // Already exited.
        var state = InspectApp(id, instance);
        return new { requested, state.Running, state.WindowReady };
    }

    private static string? ExecutablePath(string path)
    {
        if (!Path.IsPathFullyQualified(path) || path.StartsWith("\\\\") ||
            !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(path) ||
            IsSelfMe(Path.GetFileNameWithoutExtension(path))) return null;
        return Path.GetFullPath(path);
    }

    private static AppData DescribeApp(string id, string name)
    {
        var path = ExecutablePath(id);
        string? version = null;
        if (path != null)
        {
            try
            {
                var info = FileVersionInfo.GetVersionInfo(path);
                version = info.ProductVersion ?? info.FileVersion;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        else if (id.IndexOf('!') is var separator && separator > 0)
        {
            try
            {
                var package = new Windows.Management.Deployment.PackageManager().FindPackagesForUser("", id[..separator])
                    .FirstOrDefault(candidate => !candidate.IsFramework && !candidate.IsResourcePackage);
                if (package != null)
                {
                    var number = package.Id.Version;
                    version = $"{number.Major}.{number.Minor}.{number.Build}.{number.Revision}";
                    path = package.InstalledLocation.Path;
                }
            }
            catch (Exception failure) when (failure is UnauthorizedAccessException || failure is COMException) { }
        }
        return new AppData(id, name, path, version, InspectApp(id, null).Running);
    }

    private static IEnumerable<string> ApplicationNameWords(string name) =>
        Regex.Matches(name.Normalize(NormalizationForm.FormKC).ToLowerInvariant(), @"[\p{L}\p{M}\p{N}]+")
            .Select(match => match.Value);

    private static bool MatchesApplicationShortName(string name, string shortName)
    {
        var words = ApplicationNameWords(name).ToArray();
        for (var start = 0; start < words.Length; start++)
        {
            var phrase = "";
            for (var index = start; index < words.Length; index++)
            {
                phrase += words[index];
                if (phrase == shortName) return true;
                if (!shortName.StartsWith(phrase, StringComparison.Ordinal)) break;
            }
        }
        var initials = "";
        for (var index = 0; index < words.Length; index++)
        {
            initials += words[index].EnumerateRunes().First().ToString();
            if (index > 0 && initials + string.Concat(words.Skip(index + 1)) == shortName) return true;
        }
        return false;
    }

    private static List<AppData> InstalledApps(string query)
    {
        if (query.Length == 0) return [];
        var shortName = query.IndexOfAny(['/', '\\', ':', '!']) < 0 ? string.Concat(ApplicationNameWords(query)) : "";
        var exact = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var abbreviated = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        VisitApps((_, id, name, registeredId) =>
        {
            var executableName = Path.IsPathRooted(id) ? Path.GetFileNameWithoutExtension(id) : "";
            if (NameMatches(id, query) || NameMatches(registeredId, query) ||
                NameMatches(name, query) || NameMatches(executableName, query))
                exact.TryAdd(id, name);
            else if (shortName.Length >= 2 &&
                (MatchesApplicationShortName(name, shortName) || MatchesApplicationShortName(executableName, shortName)))
                abbreviated.TryAdd(id, name);
            return false;
        });
        if (exact.Count == 0 && ExecutablePath(query) is { } local)
            exact.Add(local, Path.GetFileNameWithoutExtension(local));
        var matches = exact.Count > 0 ? exact : abbreviated;
        return matches.OrderBy(pair => pair.Key, StringComparer.OrdinalIgnoreCase)
            .Select(pair => DescribeApp(pair.Key, pair.Value)).ToList();
    }

    private static object LaunchApp(string id, bool reopen)
    {
        var existing = RunningApps(id);
        var alreadyRunning = existing.Count > 0 || FindWindows(id, null, id).Count > 0;
        if (alreadyRunning && !reopen)
            return new { launched = true, disposition = "reused", process = existing.Count == 1 ? existing[0] : null };
        var started = (ApplicationProcess?)null;
        var launched = id.Length > 0 && VisitApps((item, candidate, name, registeredId) =>
        {
            if (!NameMatches(candidate, id)) return false;
            if (SHParseDisplayName("shell:AppsFolder\\" + registeredId, IntPtr.Zero, out var itemList, 0, out _) == 0)
            {
                try { started = LaunchItem(id, itemList, null); }
                finally { Marshal.FreeCoTaskMem(itemList); }
            }
            else ((dynamic)item).InvokeVerb("open");
            return true;
        });
        if (!launched && ExecutablePath(id) is { } local)
        {
            started = LaunchItem(id, IntPtr.Zero, local);
            launched = true;
        }
        if (!launched) throw new ComputerFailure("application", "未找到刚才确认的应用。");
        if (started != null && !existing.Contains(started))
            return new { launched, disposition = "started", process = started };
        return new { launched, disposition = alreadyRunning ? "reused" : "requested", process = existing.Count == 1 ? existing[0] : null };
    }

    private static ApplicationProcess? LaunchItem(string id, IntPtr item, string? file)
    {
        var request = new ShellExecuteInfo {
            Size = Marshal.SizeOf<ShellExecuteInfo>(), Mask = 0x40 | 0x100 | (item != IntPtr.Zero ? 0x4u : 0),
            Verb = "open", File = file, ItemList = item, Show = 1,
        };
        if (!ShellExecuteEx(ref request)) throw new ComputerFailure("application", "应用未能打开。");
        if (request.Process == IntPtr.Zero) return null;
        try
        {
            var pid = GetProcessId(request.Process);
            if (pid == 0) return null;
            using var process = Process.GetProcessById((int)pid);
            return HasIdentity(process, id) ? Identify(process) : null;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
        finally { CloseHandle(request.Process); }
    }

    private static bool VisitApps(Func<object, string, string, string, bool> visit)
    {
        var shellType = Type.GetTypeFromProgID("Shell.Application");
        if (shellType == null || Activator.CreateInstance(shellType) is not { } shell)
            throw new ComputerFailure("application", "无法读取系统应用列表。");
        dynamic? folder = ((dynamic)shell).NameSpace("shell:AppsFolder");
        if (folder == null) throw new ComputerFailure("application", "无法读取系统应用列表。");
        dynamic items = folder.Items();
        var count = (int)items.Count;
        for (int index = 0; index < count; index++)
        {
            dynamic item = items.Item(index);
            string name = item.Name;
            string id = item.Path;
            if (name.Length == 0 || id.Length == 0 || IsSelfMe(name) || IsSelfMe(id)) continue;
            var registeredId = id;
            // Classic AppsFolder entries can expose their executable as a link property.
            string? target = item.ExtendedProperty("System.Link.TargetParsingPath") as string;
            if (target is not null && Path.IsPathRooted(target) && target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                id = target;
            if (Path.IsPathFullyQualified(id) && IsSelfMe(Path.GetFileNameWithoutExtension(id))) continue;
            if (visit(item, id, name, registeredId)) return true;
        }
        return false;
    }

    private static bool IsSelfMe(string value) =>
        NameMatches(value, "SelfMe") || NameMatches(value, "SelfMe Dev") ||
        NameMatches(value, "ai.selfme.desktop") || NameMatches(value, "ai.selfme.desktop.dev");

    private static bool NameMatches(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    private static WindowData? ReadWindow(IntPtr window)
    {
        if (!IsWindow(window) || !IsWindowVisible(window) || GetAncestor(window, 2) != window) return null;
        if (DwmGetWindowAttribute(window, 14, out int cloak, sizeof(int)) == 0 && cloak != 0) return null;
        var name = new StringBuilder(300);
        if (GetWindowText(window, name, name.Capacity) == 0) return null;
        GetWindowThreadProcessId(window, out var pid);
        if (pid < 1 || pid == Environment.ProcessId) return null;
        try
        {
            using var process = Process.GetProcessById(pid);
            if (IsSelfMe(process.ProcessName) || new[] { "consent", "LogonUI", "CredentialUIBroker", "LockApp" }.Any(p => NameMatches(process.ProcessName, p))) return null;
            var label = process.ProcessName;
            try { label = process.MainModule?.FileVersionInfo.FileDescription ?? label; }
            catch (System.ComponentModel.Win32Exception) { }
            if (DwmGetWindowAttribute(window, 9, out Rect rectangle, Marshal.SizeOf<Rect>()) != 0 && !GetWindowRect(window, out rectangle)) return null;
            var bounds = new Bounds(rectangle.Left, rectangle.Top, rectangle.Right - rectangle.Left, rectangle.Bottom - rectangle.Top);
            string? instance = null;
            try { instance = process.StartTime.ToUniversalTime().Ticks.ToString(); }
            catch (System.ComponentModel.Win32Exception) { }
            return bounds.Width >= 64 && bounds.Height >= 48 ? new WindowData(window.ToInt64().ToString(), pid, label, name.ToString(), bounds, instance) : null;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool Focused(IntPtr window) => !IsIconic(window) && GetAncestor(GetForegroundWindow(), 2) == window;
    private static bool Hits(IntPtr window, Point point) => GetAncestor(WindowFromPoint(point), 2) == window;

    private static ControlData Describe(AutomationElement element, int[] path)
    {
        var current = element.Current;
        var password = current.IsPassword;
        ValuePattern? value = null;
        if (!password && element.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) value = (ValuePattern)pattern;
        var rect = current.BoundingRectangle;
        var bounds = !rect.IsEmpty && rect.Width > 0 && rect.Height > 0 && double.IsFinite(rect.X) && double.IsFinite(rect.Y)
            ? new Bounds(rect.X, rect.Y, rect.Width, rect.Height) : null;
        static string Bound(string text) => text.Length > 200 ? text[..200] : text;
        var text = value?.Current.Value;
        return new ControlData(path, current.ControlType.ProgrammaticName, Bound(current.Name ?? ""),
            text == null ? null : Bound(text), current.IsEnabled && element.TryGetCurrentPattern(InvokePattern.Pattern, out _),
            current.IsEnabled && value != null && !value.Current.IsReadOnly, password, bounds);
    }

    private static List<ControlData> ReadControls(IntPtr window, Bounds bounds)
    {
        var entries = new List<ControlData>();
        try
        {
            var walk = TreeWalker.ControlViewWalker;
            var queue = new List<(AutomationElement element, int[] path)> { (AutomationElement.FromHandle(window), []) };
            for (var index = 0; index < queue.Count && entries.Count < 100; index++)
            {
                var (element, path) = queue[index];
                if (path.Length > 0 && !element.Current.IsOffscreen)
                {
                    var description = Describe(element, path);
                    if (description.Bounds is { } rect && bounds.Contains(new Point((int)(rect.X + rect.Width / 2), (int)(rect.Y + rect.Height / 2))) &&
                        (description.Name.Length > 0 || description.Value != null || description.Press || description.Editable || description.Protected)) entries.Add(description);
                }
                if (path.Length >= 12) continue;
                var childIndex = 0;
                for (var child = walk.GetFirstChild(element); child != null && queue.Count < 240; child = walk.GetNextSibling(child))
                    queue.Add((child, [.. path, childIndex++]));
            }
        }
        catch (ElementNotAvailableException) { }
        catch (UnauthorizedAccessException) { }
        return entries;
    }

    private static AutomationElement? FindControl(IntPtr window, int[] path)
    {
        var current = AutomationElement.FromHandle(window);
        var walk = TreeWalker.ControlViewWalker;
        foreach (var index in path)
        {
            if (current == null || index is < 0 or > 240) return null;
            current = walk.GetFirstChild(current);
            for (var count = 0; current != null && count < index; count++) current = walk.GetNextSibling(current);
        }
        return current;
    }

    private static async Task<object> Act(IntPtr window, WindowData live, WindowData expected, JsonElement request)
    {
        void Guard() { if (!Focused(window)) throw new ComputerFailure("focus_changed", "目标窗口已失焦。"); }
        Guard();
        var action = request.GetProperty("action");
        var kind = Text(action, "kind");
        var requireControlPress = request.TryGetProperty("requireControlPress", out var pressOnly) && pressOnly.ValueKind == JsonValueKind.True;
        var dx = requireControlPress ? expected.Bounds.X - live.Bounds.X : 0;
        var dy = requireControlPress ? expected.Bounds.Y - live.Bounds.Y : 0;
        if (!live.Bounds.Offset(dx, dy).Matches(expected.Bounds))
            throw new ComputerFailure("window_changed", "窗口位置已变化，请重新观察。");
        Point? center = null;
        if (request.TryGetProperty("element", out var saved) && saved.ValueKind == JsonValueKind.Object && saved.Deserialize<ControlData>(Json) is { } prior)
        {
            var element = FindControl(window, prior.Path);
            if (element == null) throw new ComputerFailure("control_changed", "控件已变化，请重新观察。");
            var current = Describe(element, prior.Path);
            var sameBounds = prior.Bounds == null ? current.Bounds == null : current.Bounds != null && prior.Bounds.Matches(current.Bounds.Offset(dx, dy));
            if (prior.Protected || current.Protected)
                throw new ComputerFailure("protected", "请接手完成这个受保护的输入。");
            if (prior.Role != current.Role || prior.Name != current.Name || prior.Value != current.Value || !sameBounds || element.Current.IsOffscreen)
                throw new ComputerFailure("control_changed", "目标控件已变化，请重新观察。");
            if (current.Bounds is { } rect) center = new Point((int)(rect.X + rect.Width / 2), (int)(rect.Y + rect.Height / 2));
            Guard();
            if (kind == "click" && current.Press && element.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke) && invoke is InvokePattern press)
            {
                if (requireControlPress && center is null)
                    throw new ComputerFailure("control_changed", "目标控件已变化，请重新观察。");
                press.Invoke();
                if (center is { } location)
                    return new { point = location, pointerVisible = Focused(window) && Hits(window, location),
                        inputStamp = requireControlPress ? HoverInputStamp(window) : null };
                return new { };
            }
            if (kind == "type")
            {
                if (!current.Editable || element.GetCurrentPattern(ValuePattern.Pattern) is not ValuePattern value)
                    throw new ComputerFailure("input", "这个控件无法直接输入文字。请先点击输入位置，再重新观察。");
                var text = Text(action, "text") ?? "";
                value.SetValue(text);
                if (value.Current.Value.ReplaceLineEndings("\n") != text.ReplaceLineEndings("\n"))
                    throw new ComputerFailure("input_unverified", "文字已提交给目标控件，但未能核对结果。请重新观察。");
                return new { verified = true };
            }
        }
        if (requireControlPress) throw new ComputerFailure("control_changed", "目标控件已变化，请重新观察。");
        if (kind is "type" or "key")
        {
            var focused = AutomationElement.FocusedElement;
            if (focused == null || !BelongsToWindow(focused, window))
                throw new ComputerFailure("input_focus", "尚未确认目标窗口的键盘输入位置。请重新观察。");
            if (focused.Current.IsPassword)
                throw new ComputerFailure("protected", "请接手完成这个受保护的输入。");
            if (kind == "type" && focused.Current.ControlType != ControlType.Edit &&
                focused.Current.ControlType != ControlType.Document &&
                (!focused.TryGetCurrentPattern(ValuePattern.Pattern, out var value) || ((ValuePattern)value).Current.IsReadOnly))
                throw new ComputerFailure("input_focus", "尚未确认目标窗口的键盘输入位置。请重新观察。");
            Guard();
            Keyboard(kind, action);
            return new { };
        }
        Point At(string key)
        {
            if (!action.TryGetProperty(key, out var source) || !source.TryGetProperty("x", out var x) || !source.TryGetProperty("y", out var y))
                throw new ComputerFailure("coordinates", "需要当前窗口内的坐标。");
            return new Point((int)(live.Bounds.X + x.GetDouble() * (live.Bounds.Width - 1)), (int)(live.Bounds.Y + y.GetDouble() * (live.Bounds.Height - 1)));
        }
        var point = center ?? At("point");
        void GuardPoint(Point p)
        {
            Guard();
            if (!live.Bounds.Contains(p) || !Hits(window, p)) throw new ComputerFailure("focus_changed", "目标位置被遮挡或窗口已失焦。");
        }
        GuardPoint(point);
        var end = point;
        switch (kind)
        {
            case "move": Dispatch(MouseAt(point)); break;
            case "click": Dispatch(MouseAt(point), MouseButton(Down), MouseButton(Up)); break;
            case "scroll":
                var events = new List<Input> { MouseAt(point) };
                var y = Integer(action, "deltaY");
                var x = Integer(action, "deltaX");
                if (y != 0) events.Add(MouseButton(Wheel, -y));
                if (x != 0) events.Add(MouseButton(HWheel, x));
                Dispatch([.. events]);
                break;
            case "drag":
                var destination = At("destination");
                GuardPoint(destination);
                Dispatch(MouseAt(point), MouseButton(Down));
                try
                {
                    for (var step = 1; step <= 6; step++)
                    {
                        await Task.Delay(20);
                        var next = new Point(point.X + (destination.X - point.X) * step / 6, point.Y + (destination.Y - point.Y) * step / 6);
                        GuardPoint(next);
                        Dispatch(MouseAt(next));
                        end = next;
                    }
                }
                finally { Dispatch(MouseButton(Up)); }
                break;
            default: throw new ComputerFailure("action", "当前桌面操作不可用。");
        }
        if (kind == "move" && action.TryGetProperty("durationMs", out _))
            return new { point = end, inputStamp = HoverInputStamp(window) };
        return new { point = end };
    }

    // Observe focus/caret changes within the granted window. Never collect keys or field values.
    private static string? HoverInputStamp(IntPtr window)
    {
        if (!Focused(window)) return null;
        try
        {
            var element = AutomationElement.FocusedElement;
            if (element == null || !BelongsToWindow(element, window)) return "none";
            var type = element.Current.ControlType;
            if (type == ControlType.Window || type == ControlType.Pane || type == ControlType.Group || type == ControlType.Document)
                return "none";
            var id = string.Join(".", element.GetRuntimeId());
            var info = new GuiThreadInfo { Size = Marshal.SizeOf<GuiThreadInfo>() };
            if (GetGUIThreadInfo(GetWindowThreadProcessId(window, out _), ref info) && info.Caret != IntPtr.Zero)
                return $"{id}:{info.CaretRect.Left}:{info.CaretRect.Top}";
            return id;
        }
        catch (ElementNotAvailableException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool Actionable(IntPtr window, Point point)
    {
        try
        {
            var element = AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y));
            if (element == null || !BelongsToWindow(element, window)) return false;
            for (var node = element; node != null; node = TreeWalker.ControlViewWalker.GetParent(node))
            {
                if (!node.Current.IsEnabled || new IntPtr(node.Current.NativeWindowHandle) == window) break;
                if (node.Current.ControlType == ControlType.Edit || node.TryGetCurrentPattern(InvokePattern.Pattern, out _) ||
                    node.TryGetCurrentPattern(TogglePattern.Pattern, out _) || node.TryGetCurrentPattern(SelectionItemPattern.Pattern, out _))
                    return true;
            }
        }
        catch (ElementNotAvailableException) { }
        catch (InvalidOperationException) { }
        return false;
    }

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
            throw new ComputerFailure("input", "请先松开键盘上的组合键。");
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
            var key = name switch { "arrowup" => Key.Up, "arrowdown" => Key.Down, "arrowleft" => Key.Left, "arrowright" => Key.Right,
                "backspace" => Key.Back, "enter" => Key.Return, _ => Enum.TryParse<Key>(name, true, out var parsed) ? parsed : Key.None };
            var number = name.Length == 1 && name[0] is >= '0' and <= '9' ? name[0] : KeyInterop.VirtualKeyFromKey(key);
            var modifiers = action.TryGetProperty("modifiers", out var list) ? list.EnumerateArray().Select(item => item.GetString()).Distinct().ToArray() : [];
            if (number is <= 0 or > 0xFE || key is Key.LWin or Key.RWin || modifiers.Contains("meta") ||
                (key == Key.Tab && modifiers.Contains("alt")) || (key == Key.Escape && modifiers.Contains("control")))
                throw new ComputerFailure("key", "请接手完成系统快捷键。");
            var virtualModifiers = modifiers.Select(modifier => modifier switch { "shift" => 0x10, "control" => 0x11, "alt" => 0x12, _ => 0 }).Where(code => code != 0).ToArray();
            foreach (var code in virtualModifiers) events.Add(KeyInput((ushort)code, 0, 0));
            events.Add(KeyInput((ushort)number, 0, 0));
            events.Add(KeyInput((ushort)number, 0, 2));
            foreach (var code in virtualModifiers.Reverse()) events.Add(KeyInput((ushort)code, 0, 2));
        }
        Dispatch([.. events]);
    }

    private static Input MouseAt(Point point)
    {
        int screenX = GetSystemMetrics(76), screenY = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
        if (width < 2 || height < 2 || point.X < screenX || point.Y < screenY || point.X >= screenX + width || point.Y >= screenY + height)
            throw new ComputerFailure("coordinates", "目标位置不在可交互的屏幕内。");
        return new Input { Data = new InputData { Mouse = new MouseInput { X = (int)Math.Round((point.X - screenX) * 65535D / (width - 1)),
            Y = (int)Math.Round((point.Y - screenY) * 65535D / (height - 1)), Flags = Move | 0x4000 | 0x8000 } } };
    }
    private static Input MouseButton(uint flag, int data = 0) => new() { Data = new InputData { Mouse = new MouseInput { Flags = flag, Data = unchecked((uint)data) } } };
    private static Input KeyInput(ushort key, ushort scan, uint flag) => new() { Type = 1, Data = new InputData { Keyboard = new KeyboardInput { Key = key, Scan = scan, Flags = flag } } };
    private static void Dispatch(params Input[] inputs)
    {
        if (inputs.Length == 0 || SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) != inputs.Length)
            throw new ComputerFailure("input", "Windows 拒绝了输入。请查看目标窗口是否需要你接手。");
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
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder? id);
    [DllImport("kernel32.dll")] private static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint length);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHParseDisplayName(string name, IntPtr binding, out IntPtr item, uint attributes, out uint result);
    [DllImport("shell32.dll", EntryPoint = "ShellExecuteExW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ShellExecuteEx(ref ShellExecuteInfo info);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ShellExecuteInfo
    {
        public int Size;
        public uint Mask;
        public IntPtr Window;
        public string? Verb, File, Parameters, Directory;
        public int Show;
        public IntPtr Instance, ItemList;
        public string? Class;
        public IntPtr ClassKey;
        public uint HotKey;
        public IntPtr Icon, Process;
    }
}
