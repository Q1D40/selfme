using System.Runtime.InteropServices;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using WinRT;

internal static partial class WindowCapture
{
    private static readonly Guid CaptureInterop = new("3628e81b-3cac-4c60-b7f4-23ce0e0c3356");
    private static readonly Guid CaptureItemInterface = new("79c3f95b-31f7-4ec2-a464-632ef5d30760");
    private static readonly Guid DxgiDevice = new("54ec77fa-1377-44e6-8c32-88fd5f44c84c");

    internal static async Task<(string png, int width, int height)> Read(IntPtr window)
    {
        if (!GraphicsCaptureSession.IsSupported())
            throw new ComputerFailure("capture", "这个 Windows 桌面暂时无法捕获窗口。");
        using var device = CreateDevice();
        var item = CreateItem(window);
        using var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device,
            DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, item.Size);
        using var session = pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled = false;
        var available = new TaskCompletionSource<Direct3D11CaptureFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
        void FrameArrived(Direct3D11CaptureFramePool sender, object args)
        {
            try
            {
                var frame = sender.TryGetNextFrame();
                if (frame != null && !available.TrySetResult(frame)) frame.Dispose();
            }
            catch (Exception error) { available.TrySetException(error); }
        }
        pool.FrameArrived += FrameArrived;
        try
        {
            session.StartCapture();
            using var frame = await available.Task.WaitAsync(TimeSpan.FromSeconds(3));
            using var pixels = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface, BitmapAlphaMode.Ignore);
            var content = frame.ContentSize;
            if (content.Width < 1 || content.Height < 1 || content.Width != pixels.PixelWidth || content.Height != pixels.PixelHeight)
                throw new ComputerFailure("window_changed", "窗口大小已变化，请重新观察。");
            using var stream = new InMemoryRandomAccessStream();
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
            encoder.SetSoftwareBitmap(pixels);
            var scale = Math.Min(1D, 1280D / Math.Max(content.Width, content.Height));
            var width = Math.Max(1, (int)(content.Width * scale));
            var height = Math.Max(1, (int)(content.Height * scale));
            encoder.BitmapTransform.ScaledWidth = (uint)width;
            encoder.BitmapTransform.ScaledHeight = (uint)height;
            await encoder.FlushAsync();
            if (stream.Size is 0 or > 3 * 1024 * 1024)
                throw new ComputerFailure("capture", "目标窗口没有返回可读取的画面。");
            using var reader = new DataReader(stream.GetInputStreamAt(0));
            var image = new byte[checked((int)stream.Size)];
            await reader.LoadAsync((uint)image.Length);
            reader.ReadBytes(image);
            return (Convert.ToBase64String(image), width, height);
        }
        finally
        {
            available.TrySetCanceled();
            pool.FrameArrived -= FrameArrived;
        }
    }

    private static unsafe GraphicsCaptureItem CreateItem(IntPtr window)
    {
        const string name = "Windows.Graphics.Capture.GraphicsCaptureItem";
        Marshal.ThrowExceptionForHR(WindowsCreateString(name, name.Length, out var className));
        try
        {
            var interop = CaptureInterop;
            Marshal.ThrowExceptionForHR(RoGetActivationFactory(className, ref interop, out var factory));
            try
            {
                var vtable = *(IntPtr**)factory;
                var create = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)vtable[3];
                var iid = CaptureItemInterface;
                IntPtr result;
                Marshal.ThrowExceptionForHR(create(factory, window, &iid, &result));
                try { return MarshalInterface<GraphicsCaptureItem>.FromAbi(result); }
                finally { Marshal.Release(result); }
            }
            finally { Marshal.Release(factory); }
        }
        finally { WindowsDeleteString(className); }
    }

    private static IDirect3DDevice CreateDevice()
    {
        var result = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7,
            out var device, IntPtr.Zero, out var context);
        if (result < 0)
            result = D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7,
                out device, IntPtr.Zero, out context);
        Marshal.ThrowExceptionForHR(result);
        try
        {
            var iid = DxgiDevice;
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(device, in iid, out var dxgi));
            try
            {
                Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out var inspectable));
                try { return MarshalInterface<IDirect3DDevice>.FromAbi(inspectable); }
                finally { Marshal.Release(inspectable); }
            }
            finally { Marshal.Release(dxgi); }
        }
        finally
        {
            if (context != IntPtr.Zero) Marshal.Release(context);
            Marshal.Release(device);
        }
    }

    [DllImport("combase.dll", CharSet = CharSet.Unicode)]
    private static extern int WindowsCreateString(string value, int length, out IntPtr result);
    [DllImport("combase.dll")] private static extern int WindowsDeleteString(IntPtr value);
    [DllImport("combase.dll")] private static extern int RoGetActivationFactory(IntPtr name, ref Guid iid, out IntPtr factory);
    [DllImport("d3d11.dll")]
    private static extern int D3D11CreateDevice(IntPtr adapter, uint driver, IntPtr software, uint flags,
        IntPtr levels, uint levelCount, uint version, out IntPtr device, IntPtr selectedLevel, out IntPtr context);
    [DllImport("d3d11.dll")]
    private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr inspectable);
}
