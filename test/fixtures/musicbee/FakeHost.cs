using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using MusicBeePlugin;

// Model the x86 table as host-owned pointers, not the plugin's managed struct.
// These delegates deliberately belong to the host, as in MusicBee itself.
internal static class FakeHost
{
    private delegate string GetString();
    private delegate int GetState();
    private delegate string GetTag(int field);
    private delegate void Trace(string message);
    private static Delegate[] roots;
    private static int callbackThread, calls, wrongThread, state = 3;
    private static string storage, file = @"C:\Private\secret-a.flac", title = "Canci\u00f3n \"A\" \ud83d\udc1d", artwork;
    private static bool inCallback, throwTags;
    private static readonly byte[] Png = { 0x89, 80, 78, 71, 13, 10, 26, 10 };
    private static readonly List<string> traces = new List<string>();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    private static void Called()
    {
        Interlocked.Increment(ref calls);
        if (!inCallback || callbackThread != Thread.CurrentThread.ManagedThreadId)
            Interlocked.Increment(ref wrongThread);
    }

    private static IntPtr Table(short revision)
    {
        roots = new Delegate[] {
            new Trace(s => { Called(); traces.Add(s); }), new GetString(() => { Called(); return storage; }),
            new GetState(() => { Called(); return state; }), new GetString(() => { Called(); return file; }),
            new GetTag(field => {
                Called();
                if (throwTags) throw new InvalidOperationException("synthetic host failure");
                return field == 65 ? title : field == 32 ? "Artista" : field == 30 ? "\u00c1lbum" : null;
            }), new GetString(() => { Called(); return artwork; })
        };
        int slots = revision == 53 ? 44 : 0;
        var ptr = Marshal.AllocHGlobal(4 + slots * 4);
        Marshal.WriteInt16(ptr, 0, 41);
        Marshal.WriteInt16(ptr, 2, revision);
        if (slots == 0) return ptr;
        for (int i = 0; i < slots; i++) Marshal.WriteIntPtr(ptr, 4 + i * 4, IntPtr.Zero);
        int[] positions = { 1, 2, 16, 38, 41, 43 };
        for (int i = 0; i < positions.Length; i++)
            Marshal.WriteIntPtr(ptr, 4 + positions[i] * 4, Marshal.GetFunctionPointerForDelegate(roots[i]));
        return ptr;
    }

    private static void Check(bool ok, string detail)
    {
        if (!ok) throw new Exception(detail);
    }

    private static Plugin.PluginInfo Initialise(Plugin plugin, short revision)
    {
        var table = Table(revision);
        inCallback = true;
        try { return plugin.Initialise(table); }
        finally { inCallback = false; Marshal.FreeHGlobal(table); }
    }

    private static void Notify(Plugin plugin, Plugin.NotificationType notification)
    {
        inCallback = true;
        try { plugin.ReceiveNotification(file, notification); }
        finally { inCallback = false; }
    }

    private static TcpListener Reserve()
    {
        for (;;)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.ExclusiveAddressUse = true;
            listener.Start();
            int port = ((IPEndPoint)listener.LocalEndpoint).Port;
            if (port >= 1024 && port != 4500 && port != 4600 && port != 8080) return listener;
            listener.Stop();
        }
    }

    private static TcpClient Connect(int port, int receiveBufferSize = 8192)
    {
        var client = new TcpClient(AddressFamily.InterNetwork) { ReceiveBufferSize = receiveBufferSize };
        client.ReceiveTimeout = 7000;
        client.SendTimeout = 1000;
        try { client.Connect(IPAddress.Loopback, port); return client; }
        catch { client.Close(); throw; }
    }

    private static void Send(TcpClient client, string text)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(text);
        client.GetStream().Write(bytes, 0, bytes.Length);
    }

    private static string Host(int port) { return "Host: 127.0.0.1:" + port + "\r\n"; }

    private static byte[] CheckResponse(int port, string code, string type = null, string path = "/nowplaying",
        string method = "GET", string headers = null)
    {
        using (var client = Connect(port))
        using (var received = new MemoryStream())
        {
            Send(client, method + " " + path + " HTTP/1.1\r\n" + (headers ?? Host(port)) + "\r\n");
            client.GetStream().CopyTo(received);
            byte[] data = received.ToArray();
            string head = Encoding.ASCII.GetString(data, 0, Math.Min(data.Length, 1024));
            int end = head.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            Check(end >= 0 && head.StartsWith("HTTP/1.1 " + code + "\r\n"), "Unexpected status: " + head);
            head = head.Substring(0, end + 2).ToLowerInvariant();
            foreach (string header in new[] { "connection: close", "cache-control: no-store", "x-content-type-options: nosniff" })
                Check(head.Contains("\r\n" + header + "\r\n"), "Missing header: " + header);
            Check(!head.Contains("access-control-"), "CORS was enabled");
            byte[] body = data.Skip(end + 4).ToArray();
            Check(head.Contains("\r\ncontent-length: " + body.Length + "\r\n"), "Wrong length");
            if (type != null) Check(head.Contains("\r\ncontent-type: " + type + "\r\n"), "Wrong MIME type");
            else Check(body.Length == 0, "Unexpected error response body");
            if (code.StartsWith("405")) Check(head.Contains("\r\nallow: get\r\n"), "Missing Allow header");
            return body;
        }
    }

    private static Dictionary<string, object> Read(int port)
    {
        return Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(CheckResponse(port, "200 OK", "application/json; charset=utf-8")));
    }

    private static void Closed(int port)
    {
        try { using (Connect(port)) {} }
        catch (SocketException e) { Check(e.SocketErrorCode == SocketError.ConnectionRefused, "Unexpected socket error"); return; }
        throw new Exception("Listener still accepts connections");
    }

    private static void CheckPortFile(string setting)
    {
        // Unit-level fallback check only: never bind or connect to the default port.
        var readPort = typeof(Plugin).GetMethod("ReadPort", BindingFlags.NonPublic | BindingFlags.Static);
        Check((int)readPort.Invoke(null, new object[] { storage }) == 8080, "Missing port file");
        foreach (var value in new[] { "", " \r\n", "0", "1023", "65536", "-5000", "+1234", "1e4", "1234\n1235", new string('9', 90) })
        {
            File.WriteAllText(setting, value);
            Check((int)readPort.Invoke(null, new object[] { storage }) == 8080, "Bad port accepted: " + value);
        }
        foreach (int port in new[] { 1024, 65535 })
        {
            File.WriteAllText(setting, " " + port + "\r\n");
            Check((int)readPort.Invoke(null, new object[] { storage }) == port, "Port boundary rejected");
        }
    }

    private static void CheckHttp(int port)
    {
        CheckResponse(port, "200 OK", "application/json; charset=utf-8", headers: "Host: LOCALHOST:" + port + "\r\n");
        foreach (string badHost in new[] { "", "Host: example.invalid:" + port + "\r\n", "Host: 127.0.0.1\r\n",
            "Host: localhost:1\r\n", "Host: 127.0.0.2:" + port + "\r\n", Host(port) + Host(port) })
            CheckResponse(port, "403 Forbidden", headers: badHost);
        foreach (string target in new[] { "/", "/nowplaying/", "/nowplaying?other=1", "/nowplaying/artwork/", "http://localhost/nowplaying" })
            CheckResponse(port, "404 Not Found", path: target);
        foreach (string method in new[] { "POST", "HEAD", "OPTIONS" })
            CheckResponse(port, "405 Method Not Allowed", method: method);
        CheckResponse(port, "431 Request Header Fields Too Large", headers: Host(port) + "X-Extra: " + new string('x', 5000) + "\r\n");

        // The fixed-size pool admits no fifth request while four clients drip headers.
        var stalls = new List<TcpClient>();
        try
        {
            for (int i = 0; i < 4; i++)
            {
                stalls.Add(Connect(port));
                Send(stalls[i], "GET /nowplaying HTTP/1.1\r\n");
            }
            var elapsed = Stopwatch.StartNew();
            using (var waiting = Connect(port))
            {
                Send(waiting, "GET /nowplaying HTTP/1.1\r\n" + Host(port) + "\r\n");
                Check(!waiting.Client.Poll(200000, SelectMode.SelectRead), "More than four requests admitted");
                while (!waiting.Client.Poll(200000, SelectMode.SelectRead) && elapsed.ElapsedMilliseconds < 5000)
                    Send(stalls[0], "X");
                var stream = waiting.GetStream();
                Check(stream.ReadByte() == 'H' && elapsed.ElapsedMilliseconds < 5000, "Slow clients stranded the pool");
            }
        }
        finally { foreach (var client in stalls) client.Close(); }
    }

    private static void CheckWriteDeadline(int port)
    {
        var blocked = new List<TcpClient>();
        try
        {
            for (int i = 0; i < 4; i++)
            {
                var client = Connect(port, 1024);
                blocked.Add(client);
                Send(client, "GET /nowplaying/artwork HTTP/1.1\r\n" + Host(port) + "\r\n");
                Check(client.Client.Poll(1000000, SelectMode.SelectRead), "Artwork response did not start");
            }
            // None of the four clients consumes a 5 MiB body; a fresh request
            // must still make progress once the bounded write expires.
            var elapsed = Stopwatch.StartNew();
            Read(port);
            Check(elapsed.ElapsedMilliseconds < 5000, "Slow readers stranded the pool");
        }
        finally { foreach (var client in blocked) client.Close(); }
    }

    private static void CheckPlayback(Plugin plugin, int port)
    {
        var row = Read(port);
        string expected;
        using (var hash = SHA256.Create())
            expected = String.Concat(hash.ComputeHash(Encoding.UTF8.GetBytes(file)).Select(b => b.ToString("x2")));
        Check(row.Count == 5 && (string)row["state"] == "playing" && (string)row["title"] == title &&
            (string)row["artist"] == "Artista" && (string)row["album"] == "\u00c1lbum" &&
            (string)row["trackKey"] == expected, "Unexpected initial JSON");
        Check(CheckResponse(port, "200 OK", "image/png", "/nowplaying/artwork").SequenceEqual(Png), "Wrong PNG bytes");
        state = 6;
        title = "New tags";
        Check((string)Read(port)["state"] == "playing", "HTTP read host state without callback");
        Notify(plugin, Plugin.NotificationType.PlayStateChanged);
        Check((string)Read(port)["state"] == "paused", "Pause notification ignored");
        state = 1;
        file = @"C:\Private\secret-b.flac";
        Notify(plugin, Plugin.NotificationType.TrackChanged);
        row = Read(port);
        Check((string)row["state"] == "paused" && (string)row["trackKey"] == expected, "Loading replaced the last stable snapshot");
        state = 3;
        artwork = null;
        Notify(plugin, Plugin.NotificationType.TrackChanged);
        row = Read(port);
        Check((string)row["trackKey"] != expected && (string)row["title"] == title && (string)row["state"] == "playing", "Track change ignored");
        CheckResponse(port, "404 Not Found", path: "/nowplaying/artwork");
        title = "Edited tag";
        Notify(plugin, Plugin.NotificationType.TagsChanged);
        Check((string)Read(port)["title"] == title, "Tag notification ignored");
        throwTags = true;
        Notify(plugin, Plugin.NotificationType.TagsChanged);
        throwTags = false;
        Check((string)Read(port)["title"] == title, "Failed callback corrupted the snapshot");
        title = "Recovered";
        Notify(plugin, Plugin.NotificationType.TagsChanged);
        Check((string)Read(port)["title"] == title, "Failed callback prevented the next refresh");

        foreach (var image in new[] {
            Tuple.Create("image/jpeg", new byte[] { 0xff, 0xd8, 0xff }),
            Tuple.Create("image/gif", Encoding.ASCII.GetBytes("GIF89a")),
            Tuple.Create("image/webp", Encoding.ASCII.GetBytes("RIFFxxxxWEBP")),
            Tuple.Create("image/png", Png.Concat(new byte[5 * 1024 * 1024 - Png.Length]).ToArray())
        })
        {
            artwork = Convert.ToBase64String(image.Item2);
            Notify(plugin, Plugin.NotificationType.NowPlayingArtworkReady);
            Check(CheckResponse(port, "200 OK", image.Item1, "/nowplaying/artwork").SequenceEqual(image.Item2), "Artwork ignored or changed");
        }
        CheckWriteDeadline(port);
        foreach (string invalid in new[] { "https://example.invalid/art", Convert.ToBase64String(new byte[] { 1, 2, 3 }),
            Convert.ToBase64String(Png.Concat(new byte[5 * 1024 * 1024 - Png.Length + 1]).ToArray()) })
        {
            artwork = invalid;
            Notify(plugin, Plugin.NotificationType.NowPlayingArtworkReady);
            CheckResponse(port, "404 Not Found", path: "/nowplaying/artwork");
        }
        state = 7;
        Notify(plugin, Plugin.NotificationType.PlayStateChanged);
        Check((string)Read(port)["state"] == "stopped" && Read(port)["trackKey"] == null, "Stopped snapshot incorrect");
        state = 0;
        file = null;
        Notify(plugin, Plugin.NotificationType.PlayStateChanged);
        Check((string)Read(port)["state"] == "idle" && Read(port)["trackKey"] == null, "Idle snapshot incorrect");
    }

    private static int Main(string[] args)
    {
        var plugin = new Plugin();
        try
        {
            Check(IntPtr.Size == 4, "Fake host must be x86");
            callbackThread = Thread.CurrentThread.ManagedThreadId;
            storage = args[0];
            string setting = Path.Combine(storage, "AntenaNowPlaying.port");
            CheckPortFile(setting);
            var reservation = Reserve();
            int port = ((IPEndPoint)reservation.LocalEndpoint).Port;
            try
            {
                File.WriteAllText(setting, port.ToString(CultureInfo.InvariantCulture));
                Initialise(plugin, 25);
                Notify(plugin, Plugin.NotificationType.PluginStartup);
                Check(calls == 0, "Unsupported interface used");
                var info = Initialise(plugin, 53);
                Check(info.Type == Plugin.PluginType.General && info.MinInterfaceVersion == 41 && info.MinApiRevision == 53 &&
                    (int)info.ReceiveNotifications == 5 && !plugin.Configure(IntPtr.Zero), "Plugin metadata incorrect");
                plugin.SaveSettings();
                Notify(plugin, Plugin.NotificationType.PluginStartup);
                Notify(plugin, Plugin.NotificationType.PluginStartup);
                Check(traces.SequenceEqual(new[] { "Antena Ahora suena: no se pudo abrir 127.0.0.1:" + port + ". Revisa AntenaNowPlaying.port." }), "Wrong number or content of port conflict traces");
            }
            finally { reservation.Stop(); }
            Closed(port);
            plugin.Close(Plugin.PluginCloseReason.UserDisabled);
            artwork = Convert.ToBase64String(Png);
            Notify(plugin, Plugin.NotificationType.PluginStartup);
            int before = calls;
            CheckHttp(port);
            Check(calls == before && wrongThread == 0, "HTTP called the MusicBee API");
            CheckPlayback(plugin, port);
            using (var stall = Connect(port))
            {
                Send(stall, "GET /nowplaying HTTP/1.1\r\n");
                plugin.Close(Plugin.PluginCloseReason.UserDisabled);
                Closed(port);
            }
            state = 3;
            file = @"C:\Private\secret-c.flac";
            title = "Canci\u00f3n \"A\" \ud83d\udc1d";
            artwork = Convert.ToBase64String(Png);
            Notify(plugin, Plugin.NotificationType.PluginStartup);
            Check((string)Read(port)["state"] == "playing" && traces.Count == 1 && wrongThread == 0, "Re-enable failed or called API on wrong thread");
            Console.WriteLine("HTTP, lifecycle and port checks passed");
            Console.WriteLine("READY " + port);
            Console.ReadLine();
            plugin.Uninstall();
            Closed(port);
            Check(wrongThread == 0, "Unexpected API call outside a callback");
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
        finally { plugin.Close(Plugin.PluginCloseReason.MusicBeeClosing); }
    }
}
