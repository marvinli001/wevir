using System.IO;
using System.Runtime.InteropServices;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;
using WinRT;

sealed class Capture : IDisposable
{
    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IGraphicsCaptureItemInterop
    {
        nint CreateForWindow(nint window, in Guid iid);
        nint CreateForMonitor(nint monitor, in Guid iid);
    }

    [DllImport("d3d11.dll")]
    static extern int D3D11CreateDevice(nint adapter, int driver, nint software, uint flags,
        nint levels, uint count, uint sdk, out nint device, out uint level, out nint context);
    [DllImport("d3d11.dll")]
    static extern int CreateDirect3D11DeviceFromDXGIDevice(nint dxgi, out nint device);
    [DllImport("combase.dll", CharSet = CharSet.Unicode)]
    static extern int WindowsCreateString(string text, int length, out nint handle);
    [DllImport("combase.dll")] static extern int WindowsDeleteString(nint handle);
    [DllImport("combase.dll")] static extern int RoGetActivationFactory(nint name, in Guid iid, out nint factory);

    static GraphicsCaptureItem Item(nint hwnd)
    {
        const string name = "Windows.Graphics.Capture.GraphicsCaptureItem";
        Marshal.ThrowExceptionForHR(WindowsCreateString(name, name.Length, out var text));
        nint factory = 0, item = 0;
        try
        {
            Marshal.ThrowExceptionForHR(RoGetActivationFactory(text, typeof(IGraphicsCaptureItemInterop).GUID, out factory));
            var interop = (IGraphicsCaptureItemInterop)Marshal.GetObjectForIUnknown(factory);
            item = interop.CreateForWindow(hwnd, new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760"));
            return MarshalInspectable<GraphicsCaptureItem>.FromAbi(item);
        }
        finally
        {
            if (item != 0) Marshal.Release(item);
            if (factory != 0) Marshal.Release(factory);
            WindowsDeleteString(text);
        }
    }

    static IDirect3DDevice Device()
    {
        nint dxgi = 0, device = 0;
        Marshal.ThrowExceptionForHR(D3D11CreateDevice(0, 1, 0, 32, 0, 0, 7, out var d3d, out _, out var context));
        try
        {
            var iid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d3d, in iid, out dxgi));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out device));
            return MarshalInterface<IDirect3DDevice>.FromAbi(device);
        }
        finally
        {
            if (device != 0) Marshal.Release(device);
            if (dxgi != 0) Marshal.Release(dxgi);
            Marshal.Release(context);
            Marshal.Release(d3d);
        }
    }

    readonly GraphicsCaptureItem item;
    readonly Direct3D11CaptureFramePool pool;
    readonly GraphicsCaptureSession session;
    readonly IDirect3DDevice device;
    readonly object sync = new();
    Direct3D11CaptureFrame? latest;
    bool closed;
    public int Revision { get; private set; }
    public bool Lost { get; private set; }

    public Capture(nint window)
    {
        item = Item(window);
        device = Device();
        pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 3, item.Size);
        session = pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled = false;
        item.Closed += (_, _) => { lock (sync) { Lost = true; Monitor.PulseAll(sync); } };
        pool.FrameArrived += (_, _) =>
        {
            lock (sync)
            {
                if (closed) return;
                try
                {
                    var next = pool.TryGetNextFrame();
                    if (next == null) return;
                    latest?.Dispose();
                    latest = next;
                    Revision++;
                }
                catch { Lost = true; }
                Monitor.PulseAll(sync);
            }
        };
        session.StartCapture();
    }

    public async Task<byte[]> Jpeg()
    {
        Direct3D11CaptureFrame frame;
        lock (sync)
        {
            if (latest == null) Monitor.Wait(sync, 1000);
            if (closed || Lost || latest == null) throw new InvalidOperationException();
            frame = latest;
            latest = null;
        }
        using (frame)
        using (var image = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface, BitmapAlphaMode.Ignore))
        using (var stream = new InMemoryRandomAccessStream())
        {
            if (image.PixelWidth != frame.ContentSize.Width || image.PixelHeight != frame.ContentSize.Height)
                throw new InvalidOperationException();
            var reader = OcrEngine.TryCreateFromUserProfileLanguages() ?? throw new InvalidOperationException();
            Program.Safe((await reader.RecognizeAsync(image)).Text);
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, stream);
            encoder.SetSoftwareBitmap(image);
            var scale = Math.Min(1d, 1280d / Math.Max(image.PixelWidth, image.PixelHeight));
            encoder.BitmapTransform.ScaledWidth = (uint)(image.PixelWidth * scale);
            encoder.BitmapTransform.ScaledHeight = (uint)(image.PixelHeight * scale);
            await encoder.FlushAsync();
            if (stream.Size > 2097152) throw new InvalidOperationException();
            using var data = new DataReader(stream.GetInputStreamAt(0));
            var bytes = new byte[(int)stream.Size];
            await data.LoadAsync((uint)bytes.Length);
            data.ReadBytes(bytes);
            return bytes;
        }
    }

    public void Dispose()
    {
        lock (sync)
        {
            closed = true;
            latest?.Dispose();
            latest = null;
        }
        session.Dispose();
        pool.Dispose();
        device.Dispose();
    }
}
