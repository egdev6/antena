using System;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace MusicBeePlugin
{
    public partial class Plugin
    {
        private const int DefaultPort = 8080;
        private const int MaxArtwork = 5 * 1024 * 1024;
        private readonly object lifecycle = new object();
        private Api api;
        private bool supported, started;
        private LoopbackHttp http;
        private volatile LoopbackHttp.Snapshot snapshot = MakeSnapshot("idle");

        public PluginInfo Initialise(IntPtr apiInterfacePtr)
        {
            try
            {
                lock (lifecycle)
                {
                    Stop();
                    supported = TryReadApi(apiInterfacePtr, out api);
                }
            }
            catch (Exception) { supported = false; }
            return new PluginInfo {
                PluginInfoVersion = 1, Type = PluginType.General, Name = "Antena Ahora suena",
                Description = "Comparte con Antena lo que suena en MusicBee sin controlar la reproducción.",
                Author = "Antena", TargetApplication = "", VersionMajor = 1,
                MinInterfaceVersion = Plugin.MinInterfaceVersion, MinApiRevision = Plugin.MinApiRevision,
                ReceiveNotifications = ReceiveNotificationFlags.PlayerEvents | ReceiveNotificationFlags.TagEvents
            };
        }

        public bool Configure(IntPtr panelHandle) { return false; }
        public void SaveSettings() { }
        public void Uninstall() { Close(PluginCloseReason.UserDisabled); }

        public void Close(PluginCloseReason reason)
        {
            try { lock (lifecycle) Stop(); }
            catch (Exception) { /* Never throw into the host. */ }
        }

        private void Stop()
        {
            started = false;
            if (http != null) { http.Dispose(); http = null; }
            snapshot = MakeSnapshot("idle");
        }

        public void ReceiveNotification(string sourceFileUrl, NotificationType type)
        {
            try
            {
                lock (lifecycle)
                {
                    if (!supported) return;
                    if (type == NotificationType.PluginStartup && !started) Start();
                    if (http == null) return;
                    switch (type)
                    {
                        case NotificationType.PluginStartup:
                        case NotificationType.TrackChanged:
                        case NotificationType.PlayStateChanged:
                        case NotificationType.NowPlayingArtworkReady:
                        case NotificationType.TagsChanged:
                            Refresh();
                            break;
                    }
                }
            }
            catch (Exception) { /* A failed host read leaves the previous snapshot intact. */ }
        }

        private void Start()
        {
            started = true;
            int port = ReadPort(api.Setting_GetPersistentStoragePath());
            try { http = new LoopbackHttp(port, () => snapshot); }
            catch (System.Net.Sockets.SocketException)
            {
                api.MB_Trace("Antena Ahora suena: no se pudo abrir 127.0.0.1:" + port + ". Revisa AntenaNowPlaying.port.");
            }
        }

        private static int ReadPort(string storage)
        {
            if (String.IsNullOrEmpty(storage)) return DefaultPort;
            try
            {
                using (var reader = File.OpenText(Path.Combine(storage, "AntenaNowPlaying.port")))
                {
                    var chars = new char[32];
                    int count = reader.ReadBlock(chars, 0, chars.Length);
                    int port;
                    if (count < chars.Length && Int32.TryParse(new string(chars, 0, count).Trim(),
                        NumberStyles.None, CultureInfo.InvariantCulture, out port) && port >= 1024 && port <= 65535) return port;
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            return DefaultPort;
        }

        private void Refresh()
        {
            PlayState state = api.Player_GetPlayState();
            if (state == PlayState.Loading) return;
            if (state == PlayState.Stopped) { snapshot = MakeSnapshot("stopped"); return; }
            string file = api.NowPlaying_GetFileUrl();
            if ((state != PlayState.Playing && state != PlayState.Paused) || String.IsNullOrEmpty(file))
            {
                snapshot = MakeSnapshot("idle");
                return;
            }
            string key;
            using (var sha = SHA256.Create())
                key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(file))).Replace("-", "").ToLowerInvariant();
            snapshot = MakeSnapshot(state == PlayState.Playing ? "playing" : "paused",
                api.NowPlaying_GetFileTag(MetaDataType.TrackTitle), api.NowPlaying_GetFileTag(MetaDataType.Artist),
                api.NowPlaying_GetFileTag(MetaDataType.Album), key, ReadArtwork());
        }

        private byte[] ReadArtwork()
        {
            // MusicBee's NowPlaying_GetArtwork returns base64 data, not a path.
            string encoded = api.NowPlaying_GetArtwork();
            if (String.IsNullOrEmpty(encoded) || encoded.Length > ((MaxArtwork + 2) / 3) * 4) return null;
            try
            {
                byte[] bytes = Convert.FromBase64String(encoded);
                return bytes.Length <= MaxArtwork ? bytes : null;
            }
            catch (FormatException) { return null; }
        }

        private static LoopbackHttp.Snapshot MakeSnapshot(string state, string title = null, string artist = null,
            string album = null, string trackKey = null, byte[] artwork = null)
        {
            var json = new JavaScriptSerializer().Serialize(new { state, title = title ?? "", artist = artist ?? "",
                album = album ?? "", trackKey });
            return new LoopbackHttp.Snapshot(Encoding.UTF8.GetBytes(json), artwork, ArtworkType(artwork));
        }

        private static string ArtworkType(byte[] b)
        {
            if (b == null) return null;
            string head = Encoding.GetEncoding(28591).GetString(b, 0, Math.Min(12, b.Length));
            if (head.StartsWith("\u0089PNG\r\n\x1a\n", StringComparison.Ordinal)) return "image/png";
            if (head.StartsWith("\u00ff\u00d8\u00ff", StringComparison.Ordinal)) return "image/jpeg";
            if (head.StartsWith("GIF87a", StringComparison.Ordinal) || head.StartsWith("GIF89a", StringComparison.Ordinal)) return "image/gif";
            if (head.Length == 12 && head.StartsWith("RIFF", StringComparison.Ordinal) && head.EndsWith("WEBP", StringComparison.Ordinal)) return "image/webp";
            return null;
        }
    }
}
