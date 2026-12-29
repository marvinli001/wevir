using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Windows.Graphics.Capture;

static class Program
{
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint size, time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Input input);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(nint hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(nint hwnd, int id);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(nint mode);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] static extern nint GetStyle(nint window, int property);
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")] static extern nint SetStyle(nint window, int property, nint style);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hwnd, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(nint hwnd, StringBuilder text, int size);
    delegate bool Visitor(nint hwnd, nint state);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, nint state);
    [DllImport("user32.dll")] static extern nint OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(nint desktop);

    record Target(int pid, string bundleId, string name, long windowId, string title);
    record Node(AutomationElement Element, string Id, string Role, string Name, Rect Rect, bool Enabled, string Value);
    record Snapshot(List<Node> Nodes, string Fingerprint);
    record Pending(string Id, JsonElement Args, Snapshot Scene, Node Node, long Deadline);

    static readonly BlockingCollection<JsonElement> work = new(32);
    static readonly object gate = new(), output = new();
    static readonly Stream binary = Console.OpenStandardError();
    static Dispatcher ui = null!;
    static HwndSource signal = null!;
    static Window? marker;
    static string? current, scope;
    static uint lastInput;
    static bool parked;
    static int parent;
    static Target target = null!;
    static long started;
    static Rect frame;
    static string rootId = "", tier = "";
    static bool operate;
    static Capture? capture;
    static Pending? pending;
    static int count;
    static long deadline;
    static readonly Regex Sensitive = new(@"password|passcode|credential|verification code|authenticate|sign in|log in|login|payment|bank|checkout|purchase|transfer|order now|\bpay\b|wallet|api[ _-]?key|secret|验证码|密码|口令|凭据|登录|授权|认证|支付|交易|下单|转账|付款|银行|钱包|购买|理财",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);

    static void Require(bool value) { if (!value) throw new InvalidOperationException(); }
    public static void Safe(string value) => Require(!Sensitive.IsMatch(value));
    static string Text(this JsonElement e, string key) => e.TryGetProperty(key, out var v) ? v.GetString() ?? "" : "";
    static void Send(object item) { lock (output) Console.WriteLine(JsonSerializer.Serialize(item)); }
    static uint LastInput()
    {
        var data = new Input { size = 8 };
        Require(GetLastInputInfo(ref data));
        return data.time;
    }
    static void Clear()
    {
        marker?.Close();
        marker = null;
    }
    static void Cancel(string? reason = null)
    {
        string? old;
        lock (gate) { old = current; current = null; parked = false; }
        ui.InvokeAsync(Clear);
        if (old != null && reason != null) Send(new { @event = reason, token = old });
    }
    static void Check(string token)
    {
        lock (gate)
            Require(current == token && scope != null && Environment.TickCount64 < deadline &&
                    (parked || LastInput() == lastInput));
    }

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length != 1 || !int.TryParse(args[0], out parent)) return;
        SetProcessDpiAwarenessContext(-4);
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        ui = Dispatcher.CurrentDispatcher;
        signal = new HwndSource(new HwndSourceParameters("Wevir Live") { ParentWindow = -3, WindowStyle = 0 });
        signal.AddHook((nint hwnd, int msg, nint w, nint l, ref bool handled) =>
        {
            if (msg == 0x312 && w == 1) { Cancel(); Send(new { @event = "escape" }); handled = true; }
            return 0;
        });
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(15) };
        timer.Tick += (_, _) =>
        {
            lock (gate)
            {
                if (current == null) return;
                try
                {
                    if (Environment.TickCount64 >= deadline || capture?.Lost == true) Cancel("live_lost");
                    else if (!parked && LastInput() != lastInput) Cancel("live_takeover");
                }
                catch { Cancel("live_lost"); }
            }
        };
        timer.Start();
        Task.Run(Read);
        Task.Run(Worker);
        Dispatcher.Run();
    }

    static void Read()
    {
        try
        {
            while (Console.ReadLine() is string line)
            {
                var msg = JsonSerializer.Deserialize<JsonElement>(line);
                var op = msg.Text("op");
                if (op == "live_cancel" || op == "live_begin") Cancel();
                if (op == "live_begin")
                    lock (gate) {
                        current = msg.GetProperty("params").Text("token");
                        deadline = Environment.TickCount64 + 120000;
                        lastInput = LastInput();
                    }
                if (!work.TryAdd(msg)) break;
            }
        }
        finally { Cancel(); Environment.Exit(0); }
    }
    static async Task Worker()
    {
        foreach (var msg in work.GetConsumingEnumerable())
        {
            var id = msg.GetProperty("id").GetInt32();
            try { Send(new { id, ok = true, result = await Dispatch(msg.Text("op"), msg.GetProperty("params")) }); }
            catch { Send(new { id, ok = false, error = new { code = "computer_stopped", message = "Live control unavailable." } }); }
        }
    }

    static string Tier(string process) => process.ToLowerInvariant() switch {
        "msedge" or "chrome" or "firefox" or "opera" or "brave" or "vivaldi" or "iexplore" or "arc" or "browser" => "read",
        "cmd" or "windowsterminal" or "conhost" or "powershell" or "pwsh" or "code" or "devenv"
            or "cursor" or "windsurf" or "idea64" or "pycharm64" or "rider64" or "wezterm-gui" => "click",
        "wevir" or "electron" or "consent" or "credentialuibroker" or "logonui" or "lsass" or "systemsettings" => "deny",
        _ => "full"
    };

    static IEnumerable<Target> Windows()
    {
        var results = new List<Target>();
        EnumWindows((hwnd, _) =>
        {
            try
            {
                GetWindowThreadProcessId(hwnd, out var pid);
                if (pid == parent || pid == Environment.ProcessId || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
                var title = new StringBuilder(257);
                if (GetWindowText(hwnd, title, title.Capacity) == 0) return true;
                using var process = Process.GetProcessById(pid);
                string name = process.ProcessName;
                if (Tier(name) != "deny")
                    results.Add(new(pid, $"win:{pid}:{process.StartTime.ToFileTimeUtc()}:{name}", name, hwnd, title.ToString()));
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or ArgumentException) { }
            return true;
        }, 0);
        return results;
    }

    static string Identity(AutomationElement e) => string.Join(".", e.GetRuntimeId());
    static AutomationElement Root()
    {
        var desktop = OpenInputDesktop(0, false, 1);
        Require(desktop != 0);
        CloseDesktop(desktop);
        var hwnd = (nint)target.windowId;
        GetWindowThreadProcessId(hwnd, out var pid);
        Require(pid == target.pid && IsWindowVisible(hwnd) && !IsIconic(hwnd));
        using var process = Process.GetProcessById(pid);
        Require(process.StartTime.ToFileTimeUtc() == started);
        var root = AutomationElement.FromHandle(hwnd);
        Require(root.Current.ProcessId == pid && root.Current.NativeWindowHandle == (int)hwnd &&
            Identity(root) == rootId && root.Current.BoundingRectangle == frame);
        return root;
    }

    static Snapshot Scene(string token)
    {
        Check(token);
        var nodes = new List<Node>();
        var walker = TreeWalker.ControlViewWalker;
        var end = Environment.TickCount64 + 1200;
        void Visit(AutomationElement e, int depth)
        {
            Check(token);
            Require(nodes.Count < 500 && depth < 36 && Environment.TickCount64 < end);
            var c = e.Current;
            Require(!c.IsPassword && c.ProcessId == target.pid);
            if (c.IsOffscreen) return;
            string value = "";
            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)) value = ((ValuePattern)pattern).Current.Value;
            if (e.TryGetCurrentPattern(ScrollPattern.Pattern, out var scroll))
                value = ((ScrollPattern)scroll).Current.VerticalScrollPercent.ToString();
            Safe(c.Name + " " + value);
            nodes.Add(new(e,Identity(e),c.ControlType.ProgrammaticName,c.Name,c.BoundingRectangle,c.IsEnabled,value));
            for (var child = walker.GetFirstChild(e); child != null; child = walker.GetNextSibling(child)) Visit(child, depth+1);
        }
        Visit(Root(), 0);
        var proof = JsonSerializer.SerializeToUtf8Bytes(nodes.Select(n=>new { n.Id,n.Role,n.Name,n.Value,n.Enabled,box=n.Rect.ToString(),focus=n.Element.Current.HasKeyboardFocus }));
        return new(nodes,Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(proof)));
    }

    static void Mark(Rect box, string token)
    {
        ui.Invoke(() =>
        {
            Check(token);
            Clear();
            marker = new Window { WindowStyle=WindowStyle.None, AllowsTransparency=true, Background=Brushes.Transparent,
                Topmost=true, ShowActivated=false, ShowInTaskbar=false, IsHitTestVisible=false,
                Content=new System.Windows.Shapes.Ellipse { Stroke=SystemColors.HighlightBrush, StrokeThickness=3 } };
            var handle = new WindowInteropHelper(marker).EnsureHandle();
            SetStyle(handle,-20,GetStyle(handle,-20) | 0x20 | 0x08000000);
            marker.Show();
            SetWindowPos(handle, -1, (int)box.X-6, (int)box.Y-6, (int)box.Width+12,(int)box.Height+12,16);
        });
    }

    static async Task<object> Dispatch(string op, JsonElement args)
    {
        if (op == "status") return new { live=1, accessibility=true, screenRecording=GraphicsCaptureSession.IsSupported() };
        if (op == "list_apps") return new { apps=Windows().GroupBy(t=>t.pid).Select(g=>new {
            pid=g.Key, g.First().bundleId, g.First().name, active=g.Any(t=>t.windowId==GetForegroundWindow()), windows=g.ToArray() }).ToArray() };
        if (op == "resolve_apps") return new { apps=Windows().Where(t=>t.bundleId==args.GetProperty("names")[0].GetString())
            .Select(t=>new {t.bundleId,browser=Tier(t.name)=="read"}).Take(1).ToArray() };
        if (op == "watch_escape")
        {
            bool on=args.GetProperty("on").GetBoolean();
            bool active=ui.Invoke(()=>on ? RegisterHotKey(signal.Handle,1,0x4000,27) : UnregisterHotKey(signal.Handle,1));
            lock (gate) scope=on&&active ? args.Text("scope") : null;
            if (!on) Cancel();
            return new {active=on&&active};
        }
        var token=args.Text("token");
        if (op is "live_begin" or "live_cancel")
        {
            pending=null;
            capture?.Dispose();
            capture=null;
            count=0;
            if (op=="live_cancel") return new {};
            Check(token);
            Require(args.Text("scope")==scope);
            operate=args.Text("mode")=="operate";
            if (!args.GetProperty("browser").GetBoolean())
            {
                var hwnd=args.GetProperty("windowId").GetInt64();
                target=Windows().Single(t=>t.pid==args.GetProperty("pid").GetInt32() && t.windowId==hwnd);
                Safe(target.title+" "+target.name);
                using var process=Process.GetProcessById(target.pid);
                started=process.StartTime.ToFileTimeUtc();
                Require(target.bundleId==$"win:{target.pid}:{started}:{target.name}");
                var granted=args.GetProperty("allow").Text(target.bundleId);
                tier=granted=="full"?Tier(target.name):granted;
                Require(tier is "full" or "click" or "read");
                var root=AutomationElement.FromHandle((nint)hwnd);
                frame=root.Current.BoundingRectangle;
                rootId=Identity(root);
                Check(token);
                capture=new Capture((nint)hwnd);
            }
            return new {ready=true};
        }
        Check(token);
        if (op=="live_park") { lock(gate)parked=true; return new {}; }
        if (op is "live_check" or "live_commit")
        {
            lock(gate) { if(parked)lastInput=LastInput(); parked=false; }
            Check(token);
            if(op=="live_check")return new {};
        }
        Require(capture!=null);
        if (op=="live_frame")
        {
            var basis=Scene(token);
            var labels=args.TryGetProperty("labels",out var share)&&share.GetBoolean()?basis.Nodes.Skip(1).Where(n=>n.Role!="ControlType.Edit")
                .Select(n=>n.Name).Where(s=>s.Length is >0 and <=80).Take(32).ToArray():Array.Empty<string>();
            if (args.TryGetProperty("image",out var id))
            {
                var data=await capture!.Jpeg();
                Require(basis.Fingerprint==Scene(token).Fingerprint);
                Check(token);
                var header=new byte[8];
                BinaryPrimitives.WriteUInt32BigEndian(header,id.GetUInt32());
                BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(4),(uint)data.Length);
                binary.Write(header);binary.Write(data);binary.Flush();
            }
            return new {labels,fingerprint=basis.Fingerprint};
        }
        if(op=="live_observe")
        {
            pending=null;
            string action=args.Text("action"),name=args.Text("target"),after=args.Text("after");
            if(args.GetProperty("poll").GetBoolean())await Task.Delay(100);
            var scene=Scene(token);
            if(after!=""&&!scene.Nodes.Any(n=>n.Name==after||n.Value==after))return new {state="waiting"};
            var matches=scene.Nodes.Where(n=>action=="scroll"?n.Element.TryGetCurrentPattern(ScrollPattern.Pattern,out _):
                n.Name==name && (action!="press"||n.Role=="ControlType.Button") && (action!="setValue"||n.Role=="ControlType.Edit")).ToList();
            if(matches.Count==0)return new {state="waiting"};
            if(matches.Count!=1)return new {state="ambiguous"};
            var node=matches.Single();
            if(!node.Enabled||node.Rect.IsEmpty||!frame.Contains(node.Rect))return new {state="waiting"};
            if(action=="wait")return new {state="verified"};
            if(action=="mark") {Mark(node.Rect,token);return new {state="marked"};}
            Require(operate&&tier!="read"&&(action=="press"||action=="scroll"||(action=="setValue"&&tier=="full")));
            pending=new(Guid.NewGuid().ToString(),args,scene,node,Environment.TickCount64+12000);
            return new {state="ready",id=pending.Id,fingerprint=scene.Fingerprint};
        }
        var proposal=pending;
        pending=null;
        Require(op=="live_commit"&&proposal!=null&&proposal.Id==args.Text("id")&&operate&&++count<=30);
        var before=Scene(token);
        Require(proposal!.Scene.Fingerprint==before.Fingerprint);
        var chosen=before.Nodes.Single(n=>n.Id==proposal.Node.Id);
        string operation=proposal.Args.Text("action"),value=proposal.Args.Text("value"),expect=proposal.Args.Text("expect");
        Safe(value);
        if(expect=="")expect=chosen.Name;
        var pattern=chosen.Element.GetCurrentPattern(operation switch{
            "press"=>InvokePattern.Pattern,"setValue"=>ValuePattern.Pattern,_=>ScrollPattern.Pattern});
        Root();
        Require(Environment.TickCount64<proposal.Deadline);
        if(args.GetProperty("dry").GetBoolean())return new {state="preview"};
        Check(token);
        switch(pattern)
        {
            case InvokePattern press: press.Invoke(); break;
            case ScrollPattern scroll: scroll.Scroll(ScrollAmount.NoAmount,value=="up"?ScrollAmount.LargeDecrement:ScrollAmount.LargeIncrement);break;
            case ValuePattern field: field.SetValue(value);break;
            default: throw new InvalidOperationException();
        }
        for(int i=0;i<10;i++)
        {
            await Task.Delay(70);
            var next=Scene(token);
            if(operation=="press"?next.Nodes.First().Name==expect&&before.Nodes.First().Name!=expect||
                !before.Nodes.Any(n=>n.Name==expect)&&next.Nodes.Any(n=>n.Name==expect):
                next.Nodes.Any(n=>n.Id==chosen.Id&&(operation=="scroll"?n.Value!=chosen.Value:n.Value==value)))
                return new {state="verified"};
        }
        return new {state="unknown"};
    }
}
