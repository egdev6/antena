using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace MusicBeePlugin
{
    internal sealed class LoopbackHttp : IDisposable
    {
        // Constructed on the host callback thread; neither buffer is mutated after publication.
        internal sealed class Snapshot
        {
            internal readonly byte[] Json, Artwork;
            internal readonly string ArtworkType;
            internal Snapshot(byte[] json, byte[] artwork, string type) { Json = json; Artwork = artwork; ArtworkType = type; }
        }

        private const int ClientLimit = 4, HeaderLimit = 4096, DeadlineMs = 2000;
        private readonly Thread[] workers = new Thread[ClientLimit];
        private readonly Socket[] clients = new Socket[ClientLimit];
        private readonly object gate = new object();
        private readonly TcpListener listener;
        private readonly Func<Snapshot> read;
        private readonly string hostSuffix;
        private bool stopped;

        internal LoopbackHttp(int port, Func<Snapshot> read)
        {
            this.read = read;
            hostSuffix = ":" + port.ToString(CultureInfo.InvariantCulture);
            listener = new TcpListener(IPAddress.Loopback, port);
            try
            {
                listener.ExclusiveAddressUse = true;
                listener.Start(ClientLimit);
                var server = listener.Server;
                for (int i = 0; i < ClientLimit; i++)
                {
                    int slot = i;
                    var worker = new Thread(() => Serve(server, slot)) { IsBackground = true, Name = "Antena Ahora suena" };
                    worker.Start();
                    workers[i] = worker;
                }
            }
            catch (Exception) { Dispose(); throw; }
        }

        public void Dispose()
        {
            lock (gate)
            {
                stopped = true;
                listener.Stop();
                foreach (var client in clients) if (client != null) client.Close();
            }
            foreach (var worker in workers) if (worker != null) worker.Join();
        }

        private void Serve(Socket server, int slot)
        {
            while (true)
            {
                Socket client;
                try { client = server.Accept(); }
                catch (SocketException e)
                {
                    if (e.SocketErrorCode == SocketError.ConnectionReset) continue;
                    return;
                }
                catch (ObjectDisposedException) { return; }
                using (client)
                {
                    lock (gate)
                    {
                        if (stopped) return;
                        clients[slot] = client;
                    }
                    try
                    {
                        using (var stream = new NetworkStream(client)) Reply(stream);
                        client.Shutdown(SocketShutdown.Send);
                    }
                    catch (IOException) { /* Timeout or client disconnect. */ }
                    catch (SocketException) { }
                    catch (ObjectDisposedException) { /* Close interrupted I/O. */ }
                    finally { lock (gate) clients[slot] = null; }
                }
            }
        }

        private void Reply(NetworkStream stream)
        {
            string head = ReadHeaders(stream);
            if (head == null) return;
            if (head.Length == 0) { Respond(stream, "431 Request Header Fields Too Large"); return; }
            var lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
            var request = lines[0].Split(' ');
            if (request.Length != 3 || !Token(request[0]) || request[1].Length == 0 || !HeaderValue(request[1]) ||
                (request[2] != "HTTP/1.1" && request[2] != "HTTP/1.0")) { Respond(stream, "400 Bad Request"); return; }
            string host = null;
            for (int i = 1; i < lines.Length; i++)
            {
                string line = lines[i];
                int colon = line.IndexOf(':');
                if (colon < 1 || !Token(line.Substring(0, colon)) || !HeaderValue(line.Substring(colon + 1)))
                { Respond(stream, "400 Bad Request"); return; }
                if (!line.Substring(0, colon).Equals("Host", StringComparison.OrdinalIgnoreCase)) continue;
                if (host != null) { Respond(stream, "403 Forbidden"); return; }
                host = line.Substring(colon + 1).Trim(' ', '\t');
            }
            if (host != "127.0.0.1" + hostSuffix && !String.Equals(host, "localhost" + hostSuffix, StringComparison.OrdinalIgnoreCase))
            { Respond(stream, "403 Forbidden"); return; }
            if (request[0] != "GET") { Respond(stream, "405 Method Not Allowed", extra: "Allow: GET\r\n"); return; }
            var snapshot = read();
            if (request[1] == "/nowplaying") Respond(stream, "200 OK", snapshot.Json, "application/json; charset=utf-8");
            else if (request[1] == "/nowplaying/artwork" && snapshot.ArtworkType != null)
                Respond(stream, "200 OK", snapshot.Artwork, snapshot.ArtworkType);
            else Respond(stream, "404 Not Found");
        }

        private static bool HeaderValue(string value)
        {
            foreach (char c in value) if (c != '\t' && (c < ' ' || c > '~')) return false;
            return true;
        }

        private static bool Token(string value)
        {
            if (value.Length == 0) return false;
            foreach (char c in value)
                if (!(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || "!#$%&'*+-.^_`|~".IndexOf(c) >= 0))
                    return false;
            return true;
        }

        private static int Remaining(Stopwatch clock)
        {
            int ms = DeadlineMs - (int)clock.ElapsedMilliseconds;
            if (ms <= 0) throw new IOException("HTTP deadline expired");
            return ms;
        }

        private static string ReadHeaders(NetworkStream stream)
        {
            var clock = Stopwatch.StartNew();
            var buffer = new byte[HeaderLimit];
            int length = 0;
            while (length < buffer.Length)
            {
                stream.ReadTimeout = Remaining(clock);
                int count = stream.Read(buffer, length, buffer.Length - length);
                if (count == 0) return null;
                for (int i = Math.Max(0, length - 3); i + 3 < length + count; i++)
                    if (buffer[i] == 13 && buffer[i + 1] == 10 && buffer[i + 2] == 13 && buffer[i + 3] == 10)
                        return Encoding.GetEncoding(28591).GetString(buffer, 0, i);
                length += count;
            }
            return "";
        }

        private static void Respond(NetworkStream stream, string status, byte[] body = null, string type = null, string extra = "")
        {
            var clock = Stopwatch.StartNew();
            byte[] head = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nConnection: close\r\nCache-Control: no-store\r\n" +
                "X-Content-Type-Options: nosniff\r\nContent-Length: " + (body == null ? 0 : body.Length).ToString(CultureInfo.InvariantCulture) +
                "\r\n" + (type == null ? "" : "Content-Type: " + type + "\r\n") + extra + "\r\n");
            stream.WriteTimeout = Remaining(clock);
            stream.Write(head, 0, head.Length);
            for (int i = 0; body != null && i < body.Length; i += 32768)
            {
                stream.WriteTimeout = Remaining(clock);
                stream.Write(body, i, Math.Min(32768, body.Length - i));
            }
        }
    }
}
