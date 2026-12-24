using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Media;
using System.Windows.Media.Imaging;

// This endpoint is only used by the Awaken desktop channel. Ordinary CLI
// Computer Use keeps its own window grant, session and capture policy.
internal static partial class AwakenHost
{
    private static AwakenFailure VisualFailure(string code) => new(code, "觉醒无法核对当前屏幕。");
    private static readonly Regex PrivateWindows = new(
        @"password|keychain|bitwarden|keepass|1password|authenticator|private browsing|incognito|inprivate|credential|密码|钥匙串|验证码|隐身|无痕|身份验证",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static bool ProtectedApp(string name, string title = "") =>
        IsSelfMe(name) || PrivateWindows.IsMatch(name + " " + title) ||
        Regex.IsMatch(name, @"(?i)^(consent|LogonUI|CredentialUIBroker|LockApp|SecurityHealthSystray|SystemSettings|cmd|WindowsTerminal|powershell|pwsh|ConEmu|OpenConsole|ShellExperienceHost)$");
    private static string VisualProcess(IntPtr h)
    {
        GetWindowThreadProcessId(h, out var pid);
        try { using var p = Process.GetProcessById(pid); return p.ProcessName; }
        catch { return ""; }
    }
    private static string VisualTitle(IntPtr h)
    {
        var title = new StringBuilder(300);
        GetWindowText(h, title, title.Capacity);
        return title.ToString();
    }
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window,uint relationship);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    // Bind the native dialog and its static prompt, never editable contents.
    private static string? ModalRef(IntPtr window, List<object>? buttons = null)
    {
        if (window == IntPtr.Zero) return null;
        var cls = new StringBuilder(128);
        GetClassName(window,cls,cls.Capacity);
        var owner = GetWindow(window,4); // GW_OWNER
        if (cls.ToString() != "#32770" && (owner == IntPtr.Zero || IsWindowEnabled(owner))) return null;
        var key = new HashCode();
        key.Add(window);
        key.Add(owner);
        key.Add(VisualTitle(window));
        var dialog=AutomationElement.FromHandle(window);
        var walk=TreeWalker.ControlViewWalker;
        var node=walk.GetFirstChild(dialog);
        int remaining=48;
        void Visit(AutomationElement? item,int depth) {
            for (; item!=null && remaining-->0; item=walk.GetNextSibling(item)) {
                var info=item.Current;
                if (info.IsPassword) continue;
                if (info.ControlType==ControlType.Button || info.ControlType==ControlType.Text) {
                    key.Add(info.Name);
                    var box=info.BoundingRectangle;
                    if(buttons!=null && info.ControlType==ControlType.Button && info.IsEnabled && !info.IsOffscreen &&
                       !box.IsEmpty && !string.IsNullOrWhiteSpace(info.Name) && info.Name.Length<=160)
                        buttons.Add(new {label=info.Name,x=box.Left+box.Width/2,y=box.Top+box.Height/2});
                } else if(depth<3 && (info.ControlType==ControlType.Pane || info.ControlType==ControlType.Group ||
                                     info.ControlType==ControlType.Custom))
                    Visit(walk.GetFirstChild(item),depth+1);
            }
        }
        Visit(node,0);
        return key.ToHashCode().ToString();
    }
    private static bool IsSearch(string name) =>
        Regex.IsMatch(name, @"^(SearchApp|SearchUI|SearchHost|StartMenuExperienceHost)$", RegexOptions.IgnoreCase);
    private static (string app, string focus, bool search) DesktopFocus()
    {
        var h = GetForegroundWindow();
        var name = VisualProcess(h);
        if (Regex.IsMatch(name, @"^(consent|CredentialUIBroker)$", RegexOptions.IgnoreCase)
            || AutomationElement.FocusedElement?.Current.IsPassword == true) throw VisualFailure("system_prompt");
        if (h == IntPtr.Zero || name.Length == 0 || ProtectedApp(name, VisualTitle(h)) && !IsSelfMe(name))
            throw VisualFailure("private");
        return (IsSelfMe(name) ? "Desktop" : name, $"{h}:{VisualTitle(h).GetHashCode()}", IsSearch(name));
    }

    // Compare user click counts and caret movement, not cursor position.
    private static System.Threading.Timer? escapeWatcher;
    private static void WatchEscape()
    {
        if (escapeWatcher != null) return;
        long last = -2000;
        bool wasDown = false;
        escapeWatcher = new System.Threading.Timer(_ => {
            bool down = (GetAsyncKeyState(27) & 0x8000) != 0;
            if (down && !wasDown) {
                var now = Environment.TickCount64;
                if (now - last < 1000) { Console.WriteLine("{\"visualStop\":true}"); last = -2000; }
                else last = now;
            }
            wasDown = down;
        }, null, 0, 16);
    }
    private static long leftCount, rightCount;
    private static bool leftHeld, rightHeld;
    private static bool HoldingInput() => Cancelled || leftHeld || rightHeld ||
        new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }.Any(k => (GetAsyncKeyState(k) & 0x8000) != 0);
    private static void SampleButton(int button, ref bool held, ref long count)
    {
        int bits = GetAsyncKeyState(button);
        if (!held && (bits & 0x8001) != 0) count++;
        held = (bits & 0x8000) != 0;
    }
    private static string DesktopStamp()
    {
        SampleButton(1, ref leftHeld, ref leftCount);
        SampleButton(2, ref rightHeld, ref rightCount);
        return $"v2:0:{leftCount}:{rightCount}:0";
    }
    private static string Caret()
    {
        var info = new GuiThreadInfo { Size = Marshal.SizeOf<GuiThreadInfo>() };
        GetGUIThreadInfo(GetWindowThreadProcessId(GetForegroundWindow(), out _), ref info);
        return $"{info.Focus}:{info.CaretRect.Left}:{info.CaretRect.Top}";
    }
    // A private window can be maximized *behind* the current app. Its bounds
    // still need masking (glass, shadows, partially exposed backgrounds).
    // Only restore pixels rendered by the foreground HWND into a fresh, black
    // bitmap. Never cut a hole into the mask over the raw desktop image.
    private static void RestoreCoveredForeground(IntPtr dc, IntPtr dest, IntPtr front, Bounds display,
        int width, int height, List<(IntPtr window, Rect rect)> masks)
    {
        if (front == IntPtr.Zero || front != GetForegroundWindow() || !IsWindowVisible(front) ||
            IsIconic(front) || !GetWindowRect(front, out var box) || IsHungAppWindow(front) ||
            !GetWindowDisplayAffinity(front, out uint affinity) || affinity != 0) return;
        var process = VisualProcess(front);
        int w = box.Right-box.Left, h = box.Bottom-box.Top;
        if (string.IsNullOrEmpty(process) || ProtectedApp(process,VisualTitle(front)) ||
            w <= 0 || h <= 0 || (long)w*h > 24000000) return;
        // Only a window strictly below the verified foreground can be covered.
        // Unclassified or higher private windows always retain the entire mask.
        var below = new HashSet<IntPtr>();
        for (var p = GetWindow(front,2); p != IntPtr.Zero && below.Count < 512 && below.Add(p); p = GetWindow(p,2)) {}
        var covered = masks.Where(m => below.Contains(m.window) && m.rect.Left < box.Right &&
            m.rect.Right > box.Left && m.rect.Top < box.Bottom && m.rect.Bottom > box.Top).ToArray();
        if (covered.Length == 0) return;
        var buffer = CreateCompatibleDC(dc);
        var bitmap = CreateCompatibleBitmap(dc,w,h);
        var old = SelectObject(buffer,bitmap);
        try
        {
            if (buffer == IntPtr.Zero || bitmap == IntPtr.Zero || old == IntPtr.Zero ||
                !PatBlt(buffer,0,0,w,h,0x42) || !PrintWindow(front,buffer,2)) return;
            if (GetForegroundWindow() != front || !GetWindowRect(front,out var now) || !box.Equals(now) ||
                process != VisualProcess(front) || ProtectedApp(process,VisualTitle(front))) throw VisualFailure("changed");
            int X(int x) => (int)Math.Floor((x-display.X)*width/display.Width);
            int Y(int y) => (int)Math.Floor((y-display.Y)*height/display.Height);
            foreach (var (_,r) in covered)
            {
                var state = SaveDC(dest);
                if (state == 0) return;
                try
                {
                    if (IntersectClipRect(dest,X(r.Left),Y(r.Top),X(r.Right)+1,Y(r.Bottom)+1) <= 1) continue;
                    // Keep other windows and popups in front, including any
                    // private surface above this one. Skip excluded HUDs.
                    var seen = new HashSet<IntPtr>();
                    for (var p = GetWindow(front,3); p != IntPtr.Zero; p = GetWindow(p,3))
                    {
                        if (seen.Count >= 256 || !seen.Add(p)) return;
                        if (!IsWindowVisible(p) || IsIconic(p) || IsSelfMe(VisualProcess(p)) ||
                            (DwmGetWindowAttribute(p,14,out int cloak,sizeof(int)) == 0 && cloak != 0)) continue;
                        if (!GetWindowRect(p,out var a) ||
                            ExcludeClipRect(dest,X(a.Left)-1,Y(a.Top)-1,X(a.Right)+2,Y(a.Bottom)+2) <= 1) return;
                    }
                    StretchBlt(dest,X(box.Left),Y(box.Top),X(box.Right)-X(box.Left),Y(box.Bottom)-Y(box.Top),
                        buffer,0,0,w,h,0x00CC0020);
                }
                finally { if (!RestoreDC(dest,state)) throw VisualFailure("screen"); }
            }
        }
        finally
        {
            if (old != IntPtr.Zero) SelectObject(buffer,old);
            DeleteObject(bitmap);
            DeleteDC(buffer);
        }
    }
    private static byte[] DesktopImage(Bounds b, int width, int height)
    {
        var dc = GetDC(IntPtr.Zero);
        var memory = CreateCompatibleDC(dc);
        var bitmap = CreateCompatibleBitmap(dc, width, height);
        var old = SelectObject(memory, bitmap);
        try
        {
            if (dc == IntPtr.Zero || memory == IntPtr.Zero || bitmap == IntPtr.Zero) throw VisualFailure("screen");
            var front = GetForegroundWindow();
            SetStretchBltMode(memory, 4);
            if (!StretchBlt(memory, 0, 0, width, height, dc, (int)b.X, (int)b.Y, (int)b.Width, (int)b.Height, 0x40CC0020)) throw VisualFailure("screen");
            // Mask protected windows, including background fragments. SelfMe
            // overlays already use WDA_EXCLUDEFROMCAPTURE.
            var masks = new List<(IntPtr window, Rect rect)>();
            if (!EnumWindows((handle, _) =>
            {
                if (!IsWindowVisible(handle) || IsIconic(handle) || !GetWindowRect(handle, out var r)) return true;
                if (r.Right <= b.X || r.Bottom <= b.Y || r.Left >= b.X+b.Width || r.Top >= b.Y+b.Height) return true;
                var name = VisualProcess(handle);
                if (!IsSelfMe(name) && ProtectedApp(name, VisualTitle(handle)))
                {
                    masks.Add((handle,r));
                    var x = (int)Math.Floor((r.Left - b.X) * width / b.Width);
                    var y = (int)Math.Floor((r.Top - b.Y) * height / b.Height);
                    return PatBlt(memory, x, y, (int)Math.Ceiling((r.Right - r.Left) * width / b.Width) + 1,
                           (int)Math.Ceiling((r.Bottom - r.Top) * height / b.Height) + 1, 0x42);
                }
                return true;
            }, IntPtr.Zero)) throw VisualFailure("screen");
            if (masks.Count > 0) RestoreCoveredForeground(dc,memory,front,b,width,height,masks);
            var src = System.Windows.Interop.Imaging.CreateBitmapSourceFromHBitmap(bitmap, IntPtr.Zero, System.Windows.Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            var encoder = new JpegBitmapEncoder { QualityLevel = 80 };
            encoder.Frames.Add(BitmapFrame.Create(new FormatConvertedBitmap(src, PixelFormats.Bgr24, null, 0)));
            using var buf = new MemoryStream();
            encoder.Save(buf);
            return buf.ToArray();
        }
        finally
        {
            SelectObject(memory, old);
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(IntPtr.Zero, dc);
        }
    }
    private static async Task SearchApplication(string name, Bounds screen, bool replacing)
    {
        if (!Regex.IsMatch(name, @"^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+()\-]{0,62}$") || DesktopFocus().search!=replacing) throw VisualFailure("search");
        var stamp=DesktopStamp();
        if(!replacing) Dispatch(KeyInput(0x5B, 0, 0), KeyInput(0x53, 0, 0), KeyInput(0x53, 0, 2), KeyInput(0x5B, 0, 2));
        for (var n = 0; n < 24; n++)
        {
            await Task.Delay(70);
            if (!IsSearch(VisualProcess(GetForegroundWindow()))) continue;
            if (DesktopStamp()!=stamp)throw VisualFailure("intervened");
            var input = AutomationElement.FocusedElement;
            if (input == null || input.Current.IsPassword || input.Current.ControlType != ControlType.Edit) continue;
            var rect = input.Current.BoundingRectangle;
            if (rect.IsEmpty || !screen.Contains(new Point((int)rect.X, (int)rect.Y))) throw VisualFailure("focus_changed");
            if (!DesktopFocus().search || !input.Equals(AutomationElement.FocusedElement)) throw VisualFailure("focus_changed");
            if(HoldingInput() || DesktopStamp()!=stamp)throw VisualFailure("intervened");
            Dispatch(KeyInput(0x11,0,0),KeyInput(0x41,0,0),KeyInput(0x41,0,2),KeyInput(0x11,0,2));
            if(!DesktopFocus().search||DesktopStamp()!=stamp||!input.Equals(AutomationElement.FocusedElement))throw VisualFailure("focus_changed");
            Keyboard("type", JsonSerializer.SerializeToElement(new { text = name }));
            return;
        }
        throw VisualFailure("search");
    }
    private static bool AppResult(AutomationElement node)
    {
        for (var k = 0; k < 4 && node != null; k++, node = TreeWalker.ControlViewWalker.GetParent(node))
        {
            var value = $"{node.Current.Name} {node.Current.ItemType} {node.Current.AutomationId}";
            if (Regex.IsMatch(value, @"(?i)\b(web|search the web|folder|file|document|command)\b|网站|网页|文档|文件夹|命令")) return false;
            if (Regex.IsMatch(value, @"(?i)\b(app|application|desktop app)\b|应用|程序|AppResult")) return true;
        }
        return false;
    }
    private static AutomationElement OwningControl(AutomationElement raw, Point point)
    {
        var current = raw;
        for (int depth = 0; depth < 5; depth++)
        {
            var info = current.Current;
            if (info.IsPassword) throw VisualFailure("protected");
            var kind = info.ControlType;
            if (kind == ControlType.TabItem || kind == ControlType.Button || kind == ControlType.MenuItem || kind == ControlType.Hyperlink ||
                kind == ControlType.CheckBox || kind == ControlType.RadioButton || kind == ControlType.Edit ||
                (kind == ControlType.Document && Writable(current))) return current;
            if (kind == ControlType.Slider || kind == ControlType.ScrollBar || kind == ControlType.ListItem ||
                kind == ControlType.TreeItem || kind == ControlType.DataItem) return current;
            if (kind != ControlType.Text && kind != ControlType.Image && kind != ControlType.Group && kind != ControlType.Custom && kind!=ControlType.Thumb) break;
            var parent = TreeWalker.ControlViewWalker.GetParent(current);
            if (parent == null || parent.Current.ProcessId != info.ProcessId ||
                !parent.Current.BoundingRectangle.Contains(new System.Windows.Point(point.X, point.Y))) break;
            current = parent;
        }
        return raw;
    }
    // WPF UI Automation predates the ARIA properties exposed by modern
    // web controls. Read the native property only for the SAME focused edit.
    // These are the IUIAutomation and IUIAutomationElement prefixes in
    // UIAutomationClient.h. No DOM access or browser-specific integration.
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee")]
    private interface IAutomationFocus
    {
        void _VtblGap1_5();
        [return: MarshalAs(UnmanagedType.Interface)] IFocusedControl GetFocusedElement();
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e")]
    private interface IFocusedControl
    {
        void _VtblGap1_1();
        [return: MarshalAs(UnmanagedType.SafeArray, SafeArraySubType=VarEnum.VT_I4)] int[] GetRuntimeId();
        void _VtblGap2_5();
        [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValue(int propertyId);
    }
    private static readonly Lazy<IAutomationFocus> AutomationFocus = new(() =>
        (IAutomationFocus)Activator.CreateInstance(Type.GetTypeFromCLSID(
            new Guid("ff48dba4-60ef-4201-aa87-54103eef594e"),true)!)!);
    private static bool DeclaresMultiline(AutomationElement field)
    {
        if (!field.Current.HasKeyboardFocus) return false;
        try
        {
            var current = AutomationFocus.Value.GetFocusedElement();
            if (current == null || !field.GetRuntimeId().SequenceEqual(current.GetRuntimeId())) return false;
            const int ariaProperties = 30102;
            if (current.GetCurrentPropertyValue(ariaProperties) is not string properties) return false;
            return properties.Split(';').Any(p => p.Trim().Equals("multiline=true",StringComparison.OrdinalIgnoreCase));
        }
        catch (Exception e) when (e is COMException or InvalidCastException or NotSupportedException or ArgumentException)
        {
            return false;
        }
    }
    // Chromium and native rich editors may expose an editable Document rather
    // than an Edit. Never treat a page's read-only text as an input field.
    // A document or an Edit explicitly exposing multiline semantics can
    // receive a Unicode LF. Never inject VK_RETURN or a paste shortcut.
    private static bool Multiline(AutomationElement? field)
    {
        if (field == null || !Writable(field)) return false;
        if (field.Current.ControlType == ControlType.Document) return true;
        if (field.Current.ControlType != ControlType.Edit) return false;
        int native = field.Current.NativeWindowHandle;
        if (native == 0) return DeclaresMultiline(field);
        var cls = new StringBuilder(128);
        GetClassName(new IntPtr(native), cls, cls.Capacity);
        return Regex.IsMatch(cls.ToString(),@"^(?:Edit|RichEdit[\w.]*)$",RegexOptions.IgnoreCase)
            && (WindowStyle(new IntPtr(native), -16) & 4) != 0;
    }
    private static bool WebButton(AutomationElement? button)
    {
        if (button == null || button.Current.ControlType != ControlType.Button) return false;
        var node = button;
        for (int i=0; i<24; i++)
        {
            node = TreeWalker.ControlViewWalker.GetParent(node);
            if (node == null || node.Current.ProcessId != button.Current.ProcessId) return false;
            if (node.Current.ControlType == ControlType.Document) return true;
            if (node.Current.ControlType == ControlType.Window) return false;
        }
        return false;
    }
    private static bool Writable(AutomationElement? field)
    {
        if (field == null || field.Current.IsPassword || !field.Current.IsEnabled) return false;
        var kind = field.Current.ControlType;
        if (kind != ControlType.Edit && kind != ControlType.Document && kind != ControlType.ComboBox) return false;
        if (field.TryGetCurrentPattern(ValuePattern.Pattern, out var value))
            return !((ValuePattern)value).Current.IsReadOnly;
        if (field.TryGetCurrentPattern(TextPattern.Pattern, out var text))
        {
            var readOnly = ((TextPattern)text).DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
            if (readOnly is bool blocked) return !blocked;
        }
        return kind == ControlType.Edit;
    }
    // A web view may leave keyboard focus on a container. Limit the fallback
    // to a point this helper just clicked in the unchanged foreground window.
    private static (IntPtr Window, Point Point, string Stamp, long Time)? lastEditorPoint;
    private static bool PixelEditor(AutomationElement? field, IntPtr window, Point? point, string stamp)
    {
        if (lastEditorPoint is not { } recent || !point.HasValue || recent.Point != point.Value ||
            recent.Window != window || GetForegroundWindow() != window || recent.Stamp != stamp ||
            Environment.TickCount64 - recent.Time > 60000 || !Hits(window,point.Value) ||
            field == null || !BelongsToWindow(field,window) || field.Current.IsPassword || !field.Current.IsEnabled ||
            !GetWindowRect(window,out var win) || point.Value.Y < win.Top + 32) return false;
        var kind = field.Current.ControlType;
        var graphic = kind == ControlType.Image || kind == ControlType.Text;
        if(!graphic && kind != ControlType.Pane && kind != ControlType.Group && kind != ControlType.Custom &&
           kind != ControlType.Document && kind != ControlType.Window) return false;
        if (field.TryGetCurrentPattern(ValuePattern.Pattern,out var value) && ((ValuePattern)value).Current.IsReadOnly) return false;
        var raw = AutomationElement.FromPoint(new System.Windows.Point(point.Value.X,point.Value.Y));
        if (raw == null || raw.Current.IsPassword || !raw.Current.IsEnabled || !BelongsToWindow(raw,window)) return false;
        // A rendered editor may expose one focusable graphic. Never type
        // just because an image was found beneath a previously clicked point.
        return !graphic || (field.Current.HasKeyboardFocus && Automation.Compare(raw,field) &&
            field.Current.BoundingRectangle.Contains(point.Value.X,point.Value.Y));
    }
    private static bool FieldValueIs(AutomationElement? field,string expected)
    {
        if(field==null||!Writable(field)||expected.Length>500)return false;
        if(field.TryGetCurrentPattern(ValuePattern.Pattern,out var value))
            return ((ValuePattern)value).Current.Value==expected;
        return field.TryGetCurrentPattern(TextPattern.Pattern,out var text) &&
          ((TextPattern)text).DocumentRange.GetText(expected.Length+3).TrimEnd('\r','\n')==expected;
    }
    // Some virtual Edit providers drop a Unicode LF. For a plain multiline
    // control supporting ValuePattern, splice only its current selection.
    // Prove both boundaries against the original value; never synthesize
    // Enter, rely on a clipboard, or fall back to a second write.
    private static void InsertVirtualLines(AutomationElement field, string text, Action verify)
    {
        if (!field.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) ||
            pattern is not ValuePattern value || value.Current.IsReadOnly)
            throw VisualFailure("not_actionable");
        const int limit = 16384;
        string ReadValue() => value.Current.Value.ReplaceLineEndings("\n");
        var original = ReadValue();
        if (original.Length > limit) throw VisualFailure("not_actionable");
        (string left, string right) GetEdges()
        {
            if (original.Length == 0) return ("", "");
            if (!field.TryGetCurrentPattern(TextPattern.Pattern, out var raw) ||
                raw is not TextPattern document || document.GetSelection() is not [var range])
                throw VisualFailure("not_actionable");
            var before = document.DocumentRange;
            var after = before.Clone();
            before.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.Start);
            after.MoveEndpointByRange(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End);
            string ReadPart(TextPatternRange part) => part.GetText(2*limit+1).ReplaceLineEndings("\n");
            var left = ReadPart(before);
            var right = ReadPart(after);
            if (left + ReadPart(range) + right != original) throw VisualFailure("changed");
            return (left, right);
        }
        var edges = GetEdges();
        if (ReadValue() != original || edges != GetEdges()) throw VisualFailure("changed");
        verify();
        value.SetValue(edges.left + text + edges.right);
    }
    private static bool AdvertisesReturn(AutomationElement? editor,AutomationElement? button)
    {
        if (editor==null||!Writable(editor))return false;
        var hints=new[]{editor,button}.OfType<AutomationElement>()
          .SelectMany(e=>new[]{e.Current.Name,e.Current.HelpText,e.Current.AcceleratorKey})
          .Where(s=>!string.IsNullOrEmpty(s)&&s.Length<=180)
          .Select(s=>Regex.Replace(s,@"\s+","").ToLowerInvariant()).ToArray();
        if(hints.Any(s=>Regex.IsMatch(s,@"(ctrl|control|cmd|command|shift|option|alt|⌘|⇧|⌥|⌃)\+?(enter|return|回车|↵)|回车换行|enterfornewline|don.tpress|不发送|不是发送|禁用")))return false;
        return hints.Any(s=>Regex.IsMatch(s,@"(?:^|[，。,:;(（、]|按|press)(?:enter|return|回车|↵)(?:键)?(?:即可|以|to)?(?:发送|send)|^(?:发送(?:消息)?|send(?:message)?)[(（\[]?(?:回车|enter|return|↵)[)）\]]?$"));
    }
    private static ushort[]? DesktopChord(string? key, IntPtr h, bool editable)
    {
        bool tabs = false;
        if (key is "NewTab" or "NextTab" or "PreviousTab" or "Back" or "Forward") {
            var root = AutomationElement.FromHandle(h);
            var tab = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Tab));
            tabs = tab != null && !tab.Current.IsOffscreen && tab.Current.IsEnabled;
        }
        return key switch {
            "ShiftTab"=>[0x10,9], "PageUp"=>[0x21], "PageDown"=>[0x22],
            "SelectAll" when editable=>[0x11,0x41],
            "Undo" when editable=>[0x11,0x5A], "Redo" when editable=>[0x11,0x59],
            "NewTab" when tabs=>[0x11,0x54],
            "NextTab" when tabs=>[0x11,9], "PreviousTab" when tabs=>[0x11,0x10,9],
            "Back" when tabs=>[0x12,0x25],"Forward" when tabs=>[0x12,0x27],
            _=>null
        };
    }
    private static (string proof, string[] labels) VisibleButtons(IntPtr h,Bounds screen)
    {
        var root=AutomationElement.FromHandle(h);
        if(root==null||Writable(AutomationElement.FocusedElement))throw VisualFailure("not_actionable");
        var walker=TreeWalker.ControlViewWalker;
        var pending=new Stack<AutomationElement>();
        var labels=new List<string>();
        var proof=new HashCode();
        pending.Push(root);
        int count=0;
        long until=Environment.TickCount64+500;
        while(pending.Count>0 && ++count<=200 && Environment.TickCount64<=until) {
            CheckActive();
            var item=pending.Pop();
            var info=item.Current;
            if(info.IsOffscreen || !info.IsEnabled)continue;
            if(info.IsPassword)throw VisualFailure("protected");
            if(info.ControlType==ControlType.Button){
                var b=info.BoundingRectangle;
                if(b.IsEmpty||!screen.Contains(new Point((int)(b.Left+b.Width/2),(int)(b.Top+b.Height/2))))continue;
                string label=info.Name.Trim();
                if(label.Length is 0 or >48)continue;
                labels.Add(label);
                proof.Add(label);
                proof.Add(b);
                proof.Add(string.Join(".",item.GetRuntimeId()));
                continue;
            }
            if(info.ControlType==ControlType.Document||info.ControlType==ControlType.Edit)continue;
            for(var child=walker.GetFirstChild(item);child!=null&&pending.Count<200&&Environment.TickCount64<=until;child=walker.GetNextSibling(child))
                pending.Push(child);
        }
        if(labels.Count==0)throw VisualFailure("not_actionable");
        return ($"{h}:{proof.ToHashCode()}",labels.ToArray());
    }
    private static void DesktopKeys(ushort[] keys)
    {
        var down=keys.Select(k=>KeyInput(k,0,0));
        var up=keys.Reverse().Select(k=>KeyInput(k,0,2));
        Dispatch([..down,..up]);
    }
    private static bool SameDraft(string draft, IntPtr window)
    {
        if (draft.Length is 0 or > 500 || GetForegroundWindow() != window) return false;
        var field = AutomationElement.FocusedElement;
        if (field == null || !BelongsToWindow(field,window) || !Writable(field)) return false;
        if (field.TryGetCurrentPattern(ValuePattern.Pattern, out var value))
            return ((ValuePattern)value).Current.Value == draft;
        return field.TryGetCurrentPattern(TextPattern.Pattern, out var text)
            && ((TextPattern)text).DocumentRange.GetText(draft.Length + 3).TrimEnd('\r','\n') == draft;
    }

    // Bind this command to a real foreground HWND. A desktop, the taskbar
    // or an intervening modal dialog must never inherit another window's task.
    private static string? SurfaceId(IntPtr h, Bounds b, out Bounds? area, bool requireForeground = true)
    {
        area = null;
        if (h == IntPtr.Zero || (requireForeground && h != GetForegroundWindow()) || !IsWindowVisible(h) || IsIconic(h) ||
            GetAncestor(h, 2) != h || !GetWindowRect(h, out var r) ||
            r.Right - r.Left < 64 || r.Bottom - r.Top < 40 || r.Right <= b.X || r.Bottom <= b.Y ||
            r.Left >= b.X + b.Width || r.Top >= b.Y + b.Height) return null;
        var cls = new StringBuilder(128);
        GetClassName(h, cls, cls.Capacity);
        if (cls.ToString() is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd" or "Progman" or "WorkerW" or "#32770" or "#32768") return null;
        GetWindowThreadProcessId(h, out int pid);
        if (pid <= 0) return null;
        area = new Bounds(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
        return $"{pid}:{h}";
    }
    [StructLayout(LayoutKind.Sequential)] private struct MonitorData { public int Size; public Rect Display, Work; public uint Flags; }
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] private static extern bool MonitorInfo(IntPtr monitor, ref MonitorData info);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr h, int show);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int WindowStyle(IntPtr window, int index);
    private static Bounds DesktopWorkArea(IntPtr h, Bounds b)
    {
        var info = new MonitorData { Size = Marshal.SizeOf<MonitorData>() };
        if (!MonitorInfo(MonitorFromWindow(h, 0), ref info)) return b;
        var r = info.Work;
        return r.Left >= b.X && r.Top >= b.Y && r.Right <= b.X + b.Width && r.Bottom <= b.Y + b.Height
            ? new Bounds(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top) : b;
    }
    // Do not use a document/window title as the application's identity.
    private static int aliasPid;
    private static string aliasProcess = "";
    private static string[] localAliases = [];
    private static string[] ForegroundNames(IntPtr h, string process)
    {
        GetWindowThreadProcessId(h, out var pid);
        if (pid == aliasPid && process == aliasProcess) return localAliases;
        aliasPid = pid;
        aliasProcess = process;
        localAliases = [];
        try
        {
            using var current = Process.GetProcessById(pid);
            var file = current.MainModule?.FileVersionInfo;
            localAliases = new[] { file?.FileDescription, file?.ProductName }.OfType<string>()
             .Where(n => n.Length > 0 && n.Length <= 80 && n != process && !ProtectedApp(n)).Distinct().ToArray();
        }
        catch (Exception err) when (err is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception) { }
        return localAliases;
    }
    private static async Task<object> WindowAction(string operation, JsonElement request, JsonElement action, Bounds b,
        IntPtr h, (string app, string focus, bool search) front, string stamp)
    {
        var token = SurfaceId(h, b, out var area);
        if (front.search || front.app == "Desktop" || ProtectedApp(front.app, VisualTitle(h)) || token == null || area == null ||
           token != Text(action, "windowRef") || !action.TryGetProperty("origin", out var origin) ||
           origin.Deserialize<Bounds>(Json) is not Bounds o || !area.Matches(o)) throw VisualFailure("aim_moved");
        var node = AutomationElement.FromHandle(h);
        if (node == null || !node.Current.IsEnabled || node.Current.IsPassword ||
           node.TryGetCurrentPattern(WindowPattern.Pattern, out var pat) && ((WindowPattern)pat).Current.IsModal)
            throw VisualFailure("not_actionable");
        var style = WindowStyle(h, -16);
        var verb = Text(action, "windowOp");
        if (action.TryGetProperty("menuOnly", out var viaMenu) && viaMenu.ValueKind == JsonValueKind.True)
            throw VisualFailure("not_actionable");
        Bounds target = area;
        switch (verb)
        {
            case "moveWindow":
            case "resizeWindow":
                bool move = verb == "moveWindow";
                if (IsZoomed(h) || !move && (style & 0x40000) == 0 || !action.TryGetProperty("destination", out var rect) ||
                   rect.Deserialize<Bounds>(Json) is not Bounds dst ||
                   dst.X < b.X - 12 || dst.Y < b.Y - 12 || dst.Width < 64 || dst.Height < 40 ||
                   dst.X + dst.Width > b.X + b.Width + 12 || dst.Y + dst.Height > b.Y + b.Height + 12 ||
                   (move ? area.Width != dst.Width || area.Height != dst.Height : area.X != dst.X || area.Y != dst.Y))
                    throw VisualFailure("not_actionable");
                target = dst; break;
            case "closeWindow" when (style & 0x80000) != 0: break;
            case "maximizeWindow" when (style & 0x10000) != 0: break;
            case "minimizeWindow" when (style & 0x20000) != 0: break;
            case "restoreWindow" when IsZoomed(h): break;
            default: throw VisualFailure("not_actionable");
        }
        var proof = $"{token}|{verb}|{area}|{target}";
        if (operation == "visualTarget") return new
        {
            application = front.app,
            label = verb,
            role = "WindowControl",
            editable = false,
            launcher = false,
            search = false,
            @protected = false,
            fence = proof
        };
        if (Text(request, "fence") != proof || DesktopFocus() != front || SurfaceId(h, b, out var fresh) != token ||
            fresh == null || !area.Matches(fresh)) throw VisualFailure("aim_moved");
        if (HoldingInput() || DesktopStamp() != stamp) throw VisualFailure("intervened");
        var sent = verb switch
        {
            "closeWindow" => PostMessage(h, 0x0010, UIntPtr.Zero, IntPtr.Zero),
            "maximizeWindow" => IsZoomed(h) || ShowWindowAsync(h, 3),
            "minimizeWindow" => ShowWindowAsync(h, 6),
            "restoreWindow" => ShowWindowAsync(h, 9),
            _ => SetWindowPos(h, IntPtr.Zero, (int)target.X, (int)target.Y, (int)target.Width, (int)target.Height,
                0x4014u | (verb == "moveWindow" ? 1u : 2u)) // async, no activate, no Z-order changes
        };
        if (!sent) throw VisualFailure("not_actionable");
        for (int i = 0; i < 16; i++)
        {
            await Task.Delay(50);
            if (Cancelled || DesktopStamp() != stamp) throw VisualFailure("intervened");
            var verified = verb switch
            {
                "closeWindow" => !IsWindow(h) || !IsWindowVisible(h),
                "minimizeWindow" => IsWindow(h) && IsIconic(h),
                "maximizeWindow" => IsWindow(h) && IsZoomed(h),
                "restoreWindow" => IsWindow(h) && !IsZoomed(h) && !IsIconic(h),
                _ => SurfaceId(h, b, out var observed) == token && observed != null && target.Matches(observed)
            };
            if (verified) return new { stamp, verified = true };
        }
        return new { stamp, verified = false };
    }

    // Bind a popup to the actual taskbar control that opened it. Accept
    // only the same owner chain or a named UIA menu from the same process.
    private sealed record PopupSource(IntPtr Window, string Label, string Control, long Time, string Stamp);
    private static PopupSource? popup;
    private static (string? owner,string[] path) MenuContext(AutomationElement item,IntPtr h,string stamp)
    {
        var path=new List<string>();
        var anchor=popup;
        string? owner=null;
        var walker=TreeWalker.ControlViewWalker;
        bool sameRoot=anchor!=null && IsWindow(anchor.Window) &&
            GetAncestor(h,3)==GetAncestor(anchor.Window,3);
        for(int depth=0;depth<9;depth++){
            var ancestor=walker.GetParent(item);
            if(ancestor==null)break;
            item=ancestor;
            var info=item.Current;
            if(info.IsPassword||info.IsOffscreen)break;
            if(info.ControlType==ControlType.MenuItem && !string.IsNullOrEmpty(info.Name))path.Insert(0,info.Name);
            if(anchor!=null && stamp==anchor.Stamp && Environment.TickCount64-anchor.Time<30000 &&
                !string.IsNullOrEmpty(anchor.Label) && IsWindow(anchor.Window)){
                GetWindowThreadProcessId(anchor.Window,out var pid);
                if(pid==info.ProcessId && (
                    (info.ControlType==ControlType.Menu && (sameRoot || info.Name==anchor.Label)) ||
                    (info.ControlType==ControlType.Button && string.Join(".",item.GetRuntimeId())==anchor.Control && info.Name==anchor.Label)))
                    owner=anchor.Label;
            }
            if(info.ControlType==ControlType.Window)break;
        }
        return (owner,path.ToArray());
    }
    // Compare desktop pixels, not Electron logical coordinates. No
    // image, element text, process name or window title for placement.
    private static Bounds? OtherDisplay(Bounds current)
    {
        var handle = GetForegroundWindow();
        var info = new MonitorData { Size = Marshal.SizeOf<MonitorData>() };
        if (!IsWindowVisible(handle) || IsIconic(handle)
            || !MonitorInfo(MonitorFromWindow(handle,0), ref info) || handle != GetForegroundWindow()) return null;
        var rect = info.Display;
        var target = new Bounds(rect.Left,rect.Top,rect.Right-rect.Left,rect.Bottom-rect.Top);
        return target.X != current.X || target.Y != current.Y || target.Width != current.Width || target.Height != current.Height ? target : null;
    }
    private sealed record NativeTab(string Id,string Title,bool Selected,Point Center,
        AutomationElement Node,AutomationElement? Close,Point? ClosePoint);
    private static readonly Dictionary<string,(AutomationElement Node,long At)> RecentWindows=new();
    private static Point? CenterIn(AutomationElement item,Bounds screen,IntPtr owner)
    {
        var info=item.Current;
        var r=info.BoundingRectangle;
        if(!info.IsEnabled || info.IsOffscreen || info.IsPassword || r.IsEmpty || r.Width<1 || r.Height<1) return null;
        var p=new Point((int)(r.X+r.Width/2),(int)(r.Y+r.Height/2));
        return screen.Contains(p) && Hits(owner,p) ? p : null;
    }
    // Walk only visible window chrome, never background tabs or document text.
    private static List<NativeTab> VisibleTabs(IntPtr owner,AutomationElement root, Bounds screen)
    {
        var list=new List<NativeTab>();
        var walk=TreeWalker.ControlViewWalker;
        var queue=new Queue<AutomationElement>();
        queue.Enqueue(root);
        var until=Environment.TickCount64+250;
        int budget=144;
        while(queue.TryDequeue(out var parent)) {
            for(var item=walk.GetFirstChild(parent);item!=null;item=walk.GetNextSibling(item)) {
                if(--budget<0 || Environment.TickCount64>until)return [];
                var info=item.Current;
                var type=info.ControlType;
                if(type==ControlType.Document || info.IsPassword) continue;
                if(type==ControlType.Pane || type==ControlType.Group || type==ControlType.Tab ||
                   type==ControlType.Custom || type==ControlType.ToolBar) { queue.Enqueue(item); continue; }
                if(type!=ControlType.TabItem || string.IsNullOrWhiteSpace(info.Name) ||
                   PrivateWindows.IsMatch(info.Name) || CenterIn(item,screen,owner) is not Point pos) continue;
                var title=info.Name.Length<=120?info.Name:info.Name[..120];
                var active=item.TryGetCurrentPattern(SelectionItemPattern.Pattern,out var q) && ((SelectionItemPattern)q).Current.IsSelected;
                AutomationElement? button=null;
                Point? dest=null;
                int n=0;
                for(var child=walk.GetFirstChild(item);child!=null && n++<10;child=walk.GetNextSibling(child)) {
                    if(child.Current.ControlType!=ControlType.Button ||
                        !Regex.IsMatch(child.Current.Name,@"^(close( tab)?|关闭(标签页?)?|關閉(分頁)?)$",RegexOptions.IgnoreCase) ||
                        CenterIn(child,screen,owner) is not Point p || !info.BoundingRectangle.Contains(p.X,p.Y)) continue;
                    if(button!=null){button=null;dest=null;break;}
                    button=child;dest=p;
                }
                list.Add(new NativeTab(string.Join(".",item.GetRuntimeId()),title,active,pos,item,button,dest));
            }
        }
        return list.OrderBy(t=>t.Center.Y).ThenBy(t=>t.Center.X).ToList();
    }
    // Only return an equivalent, visible substring of a requested value.
    private static string?[] VisibleReadings(IntPtr owner,Bounds screen,string[] values)
    {
        if(values.Length is 0 or >6 || values.Any(s=>string.IsNullOrEmpty(s)||s.Length>300))return [];
        static string Fold(string text)=>new string(text.Select(ch=>"‐‑‒–—−﹣－".Contains(ch)?'-':ch).ToArray());
        var matches=values.Select(_=>new HashSet<string>()).ToArray();
        var needed=values.Select(Fold).ToArray();
        var walk=TreeWalker.ControlViewWalker;
        var queue=new Queue<AutomationElement>();
        queue.Enqueue(AutomationElement.FromHandle(owner));
        var until=Environment.TickCount64+280;
        var budget=260;
        while(budget>0 && queue.TryDequeue(out var parent)){
            for(var el=walk.GetFirstChild(parent);el!=null;el=walk.GetNextSibling(el)){
                if(--budget<=0||Environment.TickCount64>until){budget=0;break;}
                var info=el.Current;
                var type=info.ControlType;
                if(info.IsPassword || info.IsOffscreen || type==ControlType.Edit ||
                   type==ControlType.Tab || type==ControlType.ToolBar || type==ControlType.Menu ||
                   type==ControlType.Button)continue;
                if(type!=ControlType.Text){queue.Enqueue(el);continue;}
                var value=info.Name;
                if(string.IsNullOrEmpty(value)||value.Length>4096)continue;
                var text=Fold(value);
                for(int i=0;i<needed.Length;i++){
                    int offset=0;
                    while((offset=text.IndexOf(needed[i],offset,StringComparison.Ordinal))>=0){
                        if(CenterIn(el,screen,owner)==null)break;
                        matches[i].Add(value.Substring(offset,needed[i].Length));
                        offset+=needed[i].Length;
                    }
                }
            }
        }
        return matches.Select(m=>m.Count==1?m.Single():null).ToArray();
    }
    private static object SurfaceAction(string operation,JsonElement action,string kind,Bounds screen,
        (string app,string focus,bool search) front,string stamp)
    {
        var win=GetForegroundWindow();
        if(front.search || (front.app=="Desktop" && kind!="returnWindow") || ModalRef(win)!=null || HoldingInput())throw VisualFailure("not_actionable");
        var surface=SurfaceId(win,screen,out _);
        var now=Environment.TickCount64;
        bool Valid()=>GetForegroundWindow()==win && front==DesktopFocus() && DesktopStamp()==stamp && !HoldingInput() && !Cancelled;
        if(operation=="visualTarget" && kind=="checkReadings"){
            if(surface==null || surface!=Text(action,"owner"))throw VisualFailure("aim_moved");
            var values=VisibleReadings(win,screen,action.GetProperty("values").Deserialize<string[]>()??[]);
            if(!Valid())throw VisualFailure("aim_moved");
            return new {values};
        }
        if(operation=="visualTarget" && kind=="inspectSurface") {
            if(surface==null)return new {};
            var window=AutomationElement.FromHandle(win);
            foreach(var key in RecentWindows.Where(p=>now-p.Value.At>=180000).Select(p=>p.Key).ToList())
                RecentWindows.Remove(key);
            if(RecentWindows.Count>=8)RecentWindows.Remove(RecentWindows.MinBy(p=>p.Value.At).Key);
            RecentWindows[surface]=(window,now);
            var tabs=VisibleTabs(win,window,screen);
            if(!Valid())throw VisualFailure("aim_moved");
            return new {owner=surface,tabs=tabs.Select(t=>new {@ref=t.Id,title=t.Title,selected=t.Selected,
                t.Center.X,t.Center.Y,close=t.ClosePoint}).ToArray()};
        }
        if(operation!="visualInput" || Text(action,"owner") is not string owner)throw VisualFailure("not_actionable");
        if(kind=="returnWindow") {
            if(!RecentWindows.TryGetValue(owner,out var old) || now-old.At>=180000)throw VisualFailure("aim_moved");
            var h=new IntPtr(old.Node.Current.NativeWindowHandle);
            GetWindowThreadProcessId(h,out var pid);
            if(h==IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h) || $"{pid}:{h}"!=owner ||
                !Automation.Compare(old.Node,AutomationElement.FromHandle(h)) || ProtectedApp(VisualProcess(h),VisualTitle(h)) ||
                !Valid())throw VisualFailure("aim_moved");
            if(IsIconic(h)) ShowWindowAsync(h,9);
            SetForegroundWindow(h);
            return new {stamp};
        }
        if(kind!="useTab" || surface!=owner)throw VisualFailure("aim_moved");
        var matches=VisibleTabs(win,AutomationElement.FromHandle(win),screen)
            .Where(t=>t.Id==Text(action,"ref")&&t.Title==Text(action,"title")).ToArray();
        if(matches.Length!=1)throw VisualFailure("aim_moved");
        var tab=matches[0];
        var closing=action.GetProperty("closing").GetBoolean();
        var node=closing?tab.Close:tab.Node;
        var expected=closing?tab.ClosePoint:tab.Center;
        var point=action.GetProperty("point").Deserialize<Point>(Json);
        if(node==null || expected!=point || !BelongsToWindow(node,win))throw VisualFailure("aim_moved");
        if(!closing && node.TryGetCurrentPattern(SelectionItemPattern.Pattern,out var select)) {
            // A provider can report the underlying document for a tab-strip
            // point. Select the re-identified TabItem itself, never click
            // through. Check the HWND and live geometry again before selection.
            if(CenterIn(node,screen,win)!=point || !Valid())throw VisualFailure("aim_moved");
            CheckActive();
            ((SelectionItemPattern)select).Select();
        } else if(node.TryGetCurrentPattern(InvokePattern.Pattern,out var invoke)){
            // Invoking a button (especially Close) still requires its exact hit.
            if(!Automation.Compare(OwningControl(AutomationElement.FromPoint(
                new System.Windows.Point(point.X,point.Y)),point),node) || !Valid())throw VisualFailure("aim_moved");
            CheckActive();
            ((InvokePattern)invoke).Invoke();
        } else throw VisualFailure("not_actionable");
        return new {stamp};
    }
    private static async Task<object> VisualDesktop(string operation, JsonElement request)
    {
        WatchEscape();
        var b = request.GetProperty("display").Deserialize<Bounds>(Json) ?? throw VisualFailure("screen");
        if (b.Width < 80 || b.Height < 80 || b.Width > 24000 || b.Height > 24000) throw VisualFailure("screen");
        if (operation == "visualDisplay") {
            if(OtherDisplay(b) is { } dest) return new { foregroundDisplay=dest };
            return new {};
        }
        if (operation == "visualTarget" && request.TryGetProperty("action", out var probe) && Text(probe, "kind") == "windowClosed")
        {
            var parts = (Text(probe, "ref") ?? "").Split(':');
            if (parts.Length != 2 || !int.TryParse(parts[0], out int pid) || pid <= 0 ||
                !long.TryParse(parts[1], out long id) || id == 0) return new { closed = false };
            var original = new IntPtr(id);
            GetWindowThreadProcessId(original, out int owner);
            return new { closed = !IsWindow(original) || owner != pid || !IsWindowVisible(original) };
        }
        var front = DesktopFocus();
        var stamp = DesktopStamp();
        var caret = Caret();
        var focus = front.focus+":"+caret;
        if (operation == "visualFrame")
        {
            // Return geometry only. Electron must move the sharing indicator
            // to this physical monitor before requesting any pixels there.
            if (front.app != "Desktop" && request.TryGetProperty("follow", out var follow) && follow.ValueKind == JsonValueKind.True) {
                if (OtherDisplay(b) is { } target) {
                    if (DesktopFocus() != front || DesktopStamp() != stamp) throw VisualFailure("changed");
                    return new { foregroundDisplay = target };
                }
            }
            double scale = Math.Min(1, Math.Min(1440 / b.Width, 1080 / b.Height));
            var width = (int)(b.Width * scale) / 2 * 2;
            var height = (int)(b.Height * scale) / 2 * 2;
            var jpeg = Convert.ToBase64String(DesktopImage(b, width, height));
            if (DesktopFocus() != front || DesktopStamp() != stamp) throw VisualFailure("changed");
            var editing = false;
            bool multiline = false;
            string? editorRef = null;
            Bounds? editorBounds=null;
            try {
                var field=AutomationElement.FocusedElement;
                editing = Writable(field);
                if(editing && field != null && !front.search){
                    editorRef = string.Join(".",field.GetRuntimeId());
                    multiline = Multiline(field);
                }
                if(editing && field != null && !field.Current.BoundingRectangle.IsEmpty){
                    var rect=field.Current.BoundingRectangle;
                    editorBounds=new Bounds(rect.X,rect.Y,rect.Width,rect.Height);
                }
            }
            catch (ElementNotAvailableException) { throw VisualFailure("changed"); }
            var windowBounds = !front.search && front.app != "Desktop" && GetWindowRect(GetForegroundWindow(), out var win)
                ? new Bounds(win.Left,win.Top,win.Right-win.Left,win.Bottom-win.Top) : null;
            if (focus != front.focus + ":" + Caret() || DesktopStamp() != stamp) throw VisualFailure("changed");
            var current=GetForegroundWindow();
            Bounds? windowArea=null;
            var windowRef=windowBounds!=null ? SurfaceId(current,b,out windowArea) : null;
            var workArea=windowRef!=null ? DesktopWorkArea(current,b):null;
            var dialogButtons=new List<object>();
            var dialogRef=front.search || front.app=="Desktop" ? null : ModalRef(current,dialogButtons);
            var aliases=windowRef!=null?ForegroundNames(current,front.app):Array.Empty<string>();
            if(DesktopFocus()!=front) throw VisualFailure("changed");
            return new { width, height, bounds = b, jpeg, stamp, application = front.app, aliases,focus, dialogRef, dialogButtons, windowToken = front.focus, front.search, editing, caret, windowBounds, windowArea, windowRef,workArea, editorBounds, editorRef, multiline, held = HoldingInput() };
        }
        if (stamp != Text(request, "stamp")) throw VisualFailure("intervened");
        if (focus != Text(request, "focus")) throw VisualFailure("aim_moved");
        var action = request.GetProperty("action");
        var kind = Text(action, "kind");
        if(kind is "inspectSurface" or "useTab" or "returnWindow" or "checkReadings")
            return SurfaceAction(operation,action,kind,b,front,stamp);
        if(kind=="window")return await WindowAction(operation,request,action,b,GetForegroundWindow(),front,stamp);
        Point? point = action.TryGetProperty("point", out var p) ? p.Deserialize<Point>(Json) : null;
        if (point.HasValue && !b.Contains(point.Value)) throw VisualFailure("target");
        var h = point.HasValue ? GetAncestor(WindowFromPoint(point.Value), 2) : GetForegroundWindow();
        var app = VisualProcess(h);
        // A visible background editor can only request window activation.
        // Never click through it. Actual input must bind to a new foreground frame.
        if (action.TryGetProperty("focusOnly", out var raise) && raise.ValueKind == JsonValueKind.True)
        {
            if (kind != "click" || point is not { } location || front.search || IsSearch(app) ||
                h == GetForegroundWindow() || string.IsNullOrEmpty(app) || ProtectedApp(app, VisualTitle(h)) ||
                SurfaceId(h,b,out var area,false) is not { } id || area == null || !area.Contains(location))
                throw VisualFailure("not_actionable");
            var token = $"raise|{id}|{area}";
            if (operation == "visualTarget") return new { application = app, label = app, role = "WindowSurface",
                focusRef = id, @protected = false, editable = false, search = false, launcher = false, fence = token };
            if (operation != "visualInput" || Text(request,"fence") != token || DesktopFocus()!=front ||
                GetAncestor(WindowFromPoint(location),2)!=h || HoldingInput() || DesktopStamp()!=stamp)
                throw VisualFailure("aim_moved");
            SetForegroundWindow(h);
            return new { stamp };
        }
        Point? anchor = action.TryGetProperty("editorPoint",out var ap) ? ap.Deserialize<Point>(Json) : null;
        var key=Text(action,"key");
        if(kind=="key"&&key=="KeySequence"){
            var sequence=Text(action,"text")??"";
            if(h!=GetForegroundWindow()||front.search||point.HasValue||ProtectedApp(app,VisualTitle(h))||
               sequence.Length is 0 or >48 || sequence.Any(c => !"0123456789.+-*/=".Contains(c)))throw VisualFailure("not_actionable");
            var (proof,buttonLabels)=VisibleButtons(h,b);
            if(operation=="visualTarget")return new {application=app,label="",role="ControlGroup",buttonLabels,
                editable=false,launcher=false,search=false,@protected=false,fence=proof};
            if(Text(request,"fence")!=proof)throw VisualFailure("aim_moved");
            foreach(char symbol in sequence){
                if(DesktopFocus()!=front||HoldingInput()||DesktopStamp()!=stamp||Writable(AutomationElement.FocusedElement))throw VisualFailure("intervened");
                ushort vk=symbol switch {'+'=>0x6B,'-'=>0x6D,'*'=>0x6A,'/'=>0x6F,'.'=>0x6E,'='=>0xBB,_=>(ushort)symbol};
                DesktopKeys([vk]);
                await Task.Delay(20);
            }
            return new {stamp};
        }
        var viaPixels=false;
        AutomationElement? hitElement=null;
        var label = ""; var role = ""; var identity = ""; var editable = false; var launcher = false;
        var search = IsSearch(app);
        if (kind != "search")
        {
            if (h == IntPtr.Zero || app.Length == 0 || ProtectedApp(app, VisualTitle(h))) throw VisualFailure("protected");
            var target = point.HasValue ? AutomationElement.FromPoint(new System.Windows.Point(point.Value.X, point.Value.Y)) : AutomationElement.FocusedElement;
            if (target == null) throw VisualFailure("not_actionable");
            if (target.Current.IsPassword) throw VisualFailure("protected");
            if (!target.Current.IsEnabled) throw VisualFailure("not_actionable");
            if (point.HasValue && !search) target = OwningControl(target,point.Value);
            if (target.Current.IsPassword) throw VisualFailure("protected");
            if (!target.Current.IsEnabled) throw VisualFailure("not_actionable");
            if (!point.HasValue && !BelongsToWindow(target, h)) throw VisualFailure("aim_moved");
            hitElement=target;
            var info = target.Current;
            label = info.Name ?? "";
            if (label.Length > 160) label = label[..160];
            role = info.ControlType.ProgrammaticName;
            identity = string.Join(".", target.GetRuntimeId()) + info.BoundingRectangle;
            editable = Writable(target) || (search && !point.HasValue && info.ControlType == ControlType.Edit);
            if (kind == "type" && !editable) {
                viaPixels = !search && PixelEditor(target,h,anchor,stamp);
                if(!viaPixels) throw VisualFailure("target");
                editable=true;
            }
            var cls = new StringBuilder(128);
            GetClassName(h, cls, cls.Capacity);
            launcher = search ? AppResult(target) : cls.ToString() is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd" && info.ControlType == ControlType.Button;
            if (search && point.HasValue && !launcher && kind != "move") throw VisualFailure("protected");
        }
        var visual = viaPixels || !search && !launcher && !editable &&
            (string.IsNullOrWhiteSpace(label)||Regex.IsMatch(role,@"\.(Pane|Group|Document|Custom|Text|Image|Window)$"))
            && point.HasValue && h == GetForegroundWindow() && Hits(h, point.Value);
        var draft = Text(action, "expectedDraft");
        bool returnOnly=kind=="key"&&key=="SubmitDraft";
        bool useReturn=action.TryGetProperty("useReturn",out var useKey)&&useKey.ValueKind==JsonValueKind.True;
        if(returnOnly&&!useReturn)throw VisualFailure("protected");
        var matchesDraft = draft != null && !search && !launcher &&
            (kind=="click"&&!editable&&point.HasValue&&Hits(h,point.Value)||returnOnly&&editable&&!point.HasValue)
            && (SameDraft(draft,h) || action.TryGetProperty("verifiedPixels",out var checkedPixels) &&
                checkedPixels.ValueKind == JsonValueKind.True && !Writable(AutomationElement.FocusedElement) &&
                PixelEditor(AutomationElement.FocusedElement,h,anchor,stamp));
        if (draft != null && !matchesDraft) throw VisualFailure("draft");
        var fieldCheck=Text(action,"fieldCheck");
        var valueMatches=fieldCheck!=null&&editable&&FieldValueIs(hitElement,fieldCheck);
        var findField=editable&&Regex.IsMatch(label,@"(?i)查找|页内搜索|find in|^find$|search in");
        var canReturn=matchesDraft&&SameDraft(draft!,h)&&AdvertisesReturn(AutomationElement.FocusedElement,returnOnly?null:hitElement);
        var chord=kind=="key"&&!search ? DesktopChord(key,h,editable) : null;
        var clearEditor = kind == "key" && key == "ClearEditor";
        if (clearEditor && (!editable || search || visual || launcher || findField || point.HasValue ||
            hitElement == null || !Writable(hitElement) || !hitElement.Current.HasKeyboardFocus ||
            !hitElement.TryGetCurrentPattern(TextPattern.Pattern, out _))) throw VisualFailure("not_actionable");
        if(kind=="key"&&!clearEditor&&chord==null&&key is not ("SubmitDraft" or "Tab" or "Escape" or "Find" or "ArrowUp" or "ArrowDown" or "ArrowLeft" or "ArrowRight"))
            throw VisualFailure("not_actionable");
        bool? mark = null;
        string? dockOwner=null;
        string[] menuPath=[];

        var submenu = false;
        if (hitElement != null && (role is "ControlType.MenuItem" or "ControlType.CheckBox" or "ControlType.Button")
            && hitElement.TryGetCurrentPattern(TogglePattern.Pattern, out var toggle))
            mark = ((TogglePattern)toggle).Current.ToggleState switch { ToggleState.On => true, ToggleState.Off => false, _ => (bool?)null };
        if (hitElement != null && role == "ControlType.RadioButton"
            && hitElement.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var radio))
            mark = ((SelectionItemPattern)radio).Current.IsSelected;
        if (hitElement != null && role == "ControlType.MenuItem") {
            (dockOwner,menuPath)=MenuContext(hitElement,h,stamp);
            if (hitElement.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out var nested))
                submenu = ((ExpandCollapsePattern)nested).Current.ExpandCollapseState != ExpandCollapseState.LeafNode;
        }
        if(Text(action,"dockOwner") is string expectedOwner && dockOwner!=expectedOwner)throw VisualFailure("aim_moved");
        var toggleRef = mark.HasValue && role != "ControlType.MenuItem" && !string.IsNullOrEmpty(identity)
            ? $"{h}:{identity}:{role}:{label}" : null;
        var fence = $"{h}:{identity}:{role}:{label}:{mark}:{submenu}:{dockOwner}:{string.Join("|",menuPath)}";
        if (operation == "visualTarget") return new { application = kind == "search" ? "Desktop" : app, label, role, dockOwner,menuPath,toggleRef,@checked=mark,submenu, editable, launcher, search, visual, webButton=role.EndsWith("Button") && WebButton(hitElement), multiline=editable && !search && Multiline(hitElement), matchesDraft, canReturn, valueMatches, findField, @protected = false, fence };
        if (DesktopFocus() != front) throw VisualFailure("aim_moved");
        // Before Dispatch only. A later failure may already have sent input.
        if (fence != Text(request, "fence")) throw VisualFailure("aim_moved");
        if (action.TryGetProperty("choiceSurface",out var choice) &&
            (kind!="click" || h!=GetForegroundWindow() || hitElement==null ||
             hitElement.Current.ControlType!=ControlType.Button || !BelongsToWindow(hitElement,h) ||
             (ModalRef(h)??"")!=choice.GetString())) throw VisualFailure("aim_moved");
        if (DesktopStamp() != stamp || HoldingInput())
            throw VisualFailure("intervened");
        if(fieldCheck!=null&&!valueMatches)throw VisualFailure("focus_changed");
        void VerifyEditor() {
            var current = AutomationElement.FocusedElement;
            if (Cancelled || DesktopFocus()!=front || HoldingInput() || DesktopStamp()!=stamp ||
                GetForegroundWindow()!=h || current==null || hitElement==null || !Automation.Compare(current,hitElement) ||
                !current.Current.HasKeyboardFocus || !Writable(current)) throw VisualFailure("intervened");
        }
        if(useReturn){
            if(!canReturn||draft==null||!SameDraft(draft,h)||!AdvertisesReturn(AutomationElement.FocusedElement,returnOnly?null:hitElement))
                throw VisualFailure("not_actionable");
            if(DesktopFocus()!=front||HoldingInput()||DesktopStamp()!=stamp)throw VisualFailure("intervened");
            DesktopKeys([0x0D]);
        }
        else if (clearEditor && hitElement != null)
        {
            VerifyEditor();
            DesktopKeys([0x11,0x41]);
            var pattern=(TextPattern)hitElement.GetCurrentPattern(TextPattern.Pattern);
            for (int i=0; i<8; i++) {
                await Task.Delay(32);
                VerifyEditor();
                var selection=pattern.GetSelection();
                var document=pattern.DocumentRange;
                if (document.GetText(1).Length==0) return new {stamp};
                if (selection.Length!=1) continue;
                // Two providers can expose the final caret differently even
                // when every character is selected. Compare bounded text as
                // well, but never accept a matching prefix of a longer value.
                if (!selection[0].Compare(document)) {
                    const int max = 500;
                    var all = document.GetText(max+1);
                    if (all.Length == 0 || all.Length > max ||
                        all != selection[0].GetText(max+1) || !FieldValueIs(hitElement,all)) continue;
                }
                VerifyEditor();
                DesktopKeys([0x08]);
                return new {stamp};
            }
            throw VisualFailure("changed");
        }
        else if(chord!=null)DesktopKeys(chord);
        else if (kind == "search") await SearchApplication(Text(action, "text") ?? "", b,action.TryGetProperty("replaceSearch",out var replacing) && replacing.ValueKind==JsonValueKind.True);
        else if (kind == "key" && !search && Text(action,"key") == "Find")
            Dispatch(KeyInput(0x11,0,0),KeyInput(0x46,0,0),KeyInput(0x46,0,2),KeyInput(0x11,0,2));
        else if (kind == "key" && Text(action,"key") is "Tab" or "Escape" or "ArrowUp" or "ArrowDown" or "ArrowLeft" or "ArrowRight")
            Keyboard(kind, action);
        else if (kind == "type" && editable && Text(action, "text") is { Length: > 0 and <= 500 } text &&
            !text.Any(c => char.IsControl(c) && c != '\n') &&
            (!text.Contains('\n') || (!search && (Multiline(hitElement) ||
                (viaPixels && action.TryGetProperty("documentText",out var plain) && plain.ValueKind==JsonValueKind.True
                    && PixelEditor(hitElement,h,anchor,stamp))))) &&
            hitElement != null && hitElement.Equals(AutomationElement.FocusedElement))
        {
            if (text.Contains('\n') && !viaPixels && hitElement.Current.ControlType == ControlType.Edit &&
                hitElement.Current.NativeWindowHandle == 0)
                InsertVirtualLines(hitElement,text,VerifyEditor);
            else Keyboard(kind,action);
        }
        else if (point.HasValue && Hits(h, point.Value))
        {
            var m = MouseAt(point.Value);
            switch(kind)
            {
                case "hold":
                case "drag":
                    if (launcher || search || h != GetForegroundWindow() || hitElement == null) throw VisualFailure("not_actionable");
                    var start = point.Value;
                    var end = start;
                    if (kind == "drag")
                    {
                        if (!action.TryGetProperty("end", out var dest)) throw VisualFailure("not_actionable");
                        end = dest.Deserialize<Point>();
                        if (!b.Contains(end) || !Hits(h, end)) throw VisualFailure("not_actionable");
                        var dstPoint = new System.Windows.Point(end.X, end.Y);
                        var raw = AutomationElement.FromPoint(dstPoint);
                        if (raw == null || raw.Current.IsPassword) throw VisualFailure("not_actionable");
                        var dst = OwningControl(raw, end);
                        if (!dst.Current.IsEnabled || dst.Current.IsPassword || dst.Current.ProcessId != hitElement.Current.ProcessId)
                            throw VisualFailure("not_actionable");
                        if (Text(action, "dropFence") is string expected)
                        {
                            var desc = dst.Current;
                            var dstName = desc.Name ?? "";
                            if (dstName.Length > 160) dstName = dstName[..160];
                            var proof = $"{h}:{string.Join(".", dst.GetRuntimeId())}{desc.BoundingRectangle}:{desc.ControlType.ProgrammaticName}:{dstName}";
                            var canvas = visual && !editable && (role is "ControlType.Pane" or "ControlType.Custom" or "ControlType.Group")
                                && Automation.Compare(hitElement, dst) && hitElement.Current.BoundingRectangle.Contains(dstPoint);
                            var listMove = Regex.IsMatch(role, @"\.(ListItem|TreeItem|DataItem|TabItem)$")
                                && Regex.IsMatch(desc.ControlType.ProgrammaticName, @"\.(ListItem|TreeItem|DataItem|TabItem|List|Tree|Table)$");
                            if (proof != expected || (!canvas && !listMove)) throw VisualFailure("not_actionable");
                        }
                        else if (!Regex.IsMatch(role, @"\.(Slider|Document|Edit|ScrollBar)$") ||
                            !hitElement.Current.BoundingRectangle.Contains(dstPoint) || !Automation.Compare(hitElement, dst))
                            throw VisualFailure("not_actionable");
                    }
                    if (DesktopFocus() != front || !Hits(h, start) || !Hits(h, end) || DesktopStamp() != stamp || HoldingInput())
                        throw VisualFailure("aim_moved");
                    Dispatch(m, MouseButton(Down));
                    try
                    {
                        var pressedStamp = DesktopStamp();
                        for (int i = 1; i <= 14; i++)
                        {
                            await Task.Delay(kind == "hold" ? 45 : 12);
                            if (Cancelled || GetForegroundWindow() != h || DesktopStamp() != pressedStamp || !leftHeld || rightHeld ||
                               (GetAsyncKeyState(0x1B) & 0x8000) != 0 || ProtectedApp(app, VisualTitle(h))) throw VisualFailure("intervened");
                            if (kind == "drag") Dispatch(MouseAt(new Point(start.X + (end.X - start.X) * i / 14, start.Y + (end.Y - start.Y) * i / 14)));
                        }
                    }
                    finally { DispatchRaw(MouseButton(Up)); }
                    break;
                case "move": Dispatch(m); break;
                case "click": Dispatch(m, MouseButton(Down), MouseButton(Up)); break;
                case "rightClick": Dispatch(m, MouseButton(0x0008), MouseButton(0x0010)); break;
                case "doubleClick": Dispatch(m, MouseButton(Down), MouseButton(Up),MouseButton(Down),MouseButton(Up)); break;
                case "scroll": Dispatch(m, MouseButton(Wheel,-Integer(action,"deltaY"))); break;
                default: throw VisualFailure("protected");
            }
        }
        else throw VisualFailure("protected");
        // Consume only the click injected by this action. Never carry a
        // transient focus/caret position into the next post-action frame.
        var sentStamp=DesktopStamp();
        if(kind=="rightClick")
            popup=launcher && !search && hitElement!=null ? new PopupSource(h,label, string.Join(".",hitElement.GetRuntimeId()),Environment.TickCount64,sentStamp) : null;
        else if(kind!="move"&&!submenu)popup=null;
        await Task.Delay(65);
        if(DesktopStamp()!=sentStamp)throw VisualFailure("intervened");
        if(kind == "click" && visual && point.HasValue && GetForegroundWindow() == h)
            lastEditorPoint=(h,point.Value,sentStamp,Environment.TickCount64);
        else if(kind != "type") lastEditorPoint=null;
        return new { stamp = sentStamp };
    }
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] private static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] private static extern bool StretchBlt(IntPtr dc, int x, int y, int w, int h, IntPtr source, int sx,int sy,int sw,int sh,uint mode);
    [DllImport("gdi32.dll")] private static extern bool PatBlt(IntPtr dc,int x,int y,int w,int h,uint mode);
    [DllImport("user32.dll")] private static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowDisplayAffinity(IntPtr window,out uint affinity);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
    [DllImport("gdi32.dll")] private static extern int SaveDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern bool RestoreDC(IntPtr dc,int saved);
    [DllImport("gdi32.dll")] private static extern int IntersectClipRect(IntPtr dc,int x1,int y1,int x2,int y2);
    [DllImport("gdi32.dll")] private static extern int ExcludeClipRect(IntPtr dc,int x1,int y1,int x2,int y2);
}
