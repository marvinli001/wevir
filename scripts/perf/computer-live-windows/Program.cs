using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;

static class Fixture
{
    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length != 1) throw new ArgumentException("Pass the Windows helper executable path.");
        if (args[0] != "--window") { Measure(args[0]).GetAwaiter().GetResult(); return; }
        var canvas = new Canvas();
        var window = new Window { Title="Import", Width=500, Height=300, Content=canvas };
        var status = new TextBlock { Text="Loading" };
        var button = new Button { Content="Preview", Width=95, Height=34, Visibility=Visibility.Hidden };
        canvas.Children.Add(status);
        canvas.Children.Add(button);
        Canvas.SetLeft(button,Random.Shared.Next(20,365));
        Canvas.SetTop(button,Random.Shared.Next(50,195));
        var clock = new Stopwatch();
        int count=0;
        button.Click += (_,_) =>
        {
            var elapsed=clock.Elapsed.TotalMilliseconds;
            window.Title="Preview";
            Console.WriteLine(JsonSerializer.Serialize(new { count=++count, elapsed }));
        };
        window.ContentRendered += async (_,_) =>
        {
            Console.WriteLine(new WindowInteropHelper(window).Handle);
            await Task.Run(Console.ReadLine);
            await Task.Delay(Random.Shared.Next(300,900));
            status.Text="Ready";
            button.Visibility=Visibility.Visible;
            await window.Dispatcher.InvokeAsync(clock.Start,DispatcherPriority.Loaded);
        };
        new Application().Run(window);
    }

    static Process Start(string path,string arg) => Process.Start(new ProcessStartInfo(path,arg){
        UseShellExecute=false, RedirectStandardInput=true, RedirectStandardOutput=true,
        StandardInputEncoding=new UTF8Encoding(false),StandardOutputEncoding=Encoding.UTF8
    })!;
    static async Task Measure(string helperPath)
    {
        using var app=Start(Environment.ProcessPath!,"--window");
        using var helper=Start(helperPath,Environment.ProcessId.ToString());
        int seq=0;
        async Task<JsonElement> Call(string op,object parameters)
        {
            var request=JsonSerializer.Serialize(new {id=++seq,op,@params=parameters});
            await helper.StandardInput.WriteLineAsync(request);
            var raw=await helper.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(6));
            var result=JsonSerializer.Deserialize<JsonElement>(raw!);
            if(!result.TryGetProperty("ok",out var ok)||!ok.GetBoolean())throw new Exception("Stopped at "+op);
            return result.GetProperty("result");
        }
        try
        {
            long hwnd=long.Parse((await app.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(10)))!);
            var listed=await Call("list_apps",new {});
            var owner=listed.GetProperty("apps").EnumerateArray().Single(a=>a.GetProperty("pid").GetInt32()==app.Id);
            var allow=new Dictionary<string,string>{{owner.GetProperty("bundleId").GetString()!,"full"}};
            var token=Guid.NewGuid().ToString();
            await Call("watch_escape",new {scope="fixture",on=true});
            await Call("live_begin",new {scope="fixture",token,browser=false,mode="operate",pid=app.Id,windowId=hwnd,allow});
            await app.StandardInput.WriteLineAsync("begin");
            for(int n=0;n<30;n++)
            {
                var proposal=await Call("live_observe",new {token,action="press",target="Preview",after="Ready",poll=true});
                if(proposal.GetProperty("state").GetString()!="ready")continue;
                var receipt=await Call("live_commit",new {token,id=proposal.GetProperty("id"),dry=false});
                if(receipt.GetProperty("state").GetString()!="verified")throw new Exception("Unverified");
                var score=await app.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(3));
                Console.WriteLine(score);
                await Call("live_cancel",new {});
                return;
            }
            throw new TimeoutException();
        }
        finally
        {
            helper.StandardInput.Close();
            if(!helper.WaitForExit(2000))helper.Kill();
            if(!app.HasExited)app.Kill();
        }
    }
}
