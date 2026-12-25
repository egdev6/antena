using System;
using System.Runtime.InteropServices;

namespace MusicBeePlugin
{
    public partial class Plugin
    {
        private const short MinInterfaceVersion = 41;
        private const short MinApiRevision = 53;

        public enum PluginType { General = 1 }
        [Flags]
        public enum ReceiveNotificationFlags { PlayerEvents = 1, TagEvents = 4 }
        public enum PluginCloseReason { MusicBeeClosing = 1, UserDisabled = 2, StopNoUnload = 3 }
        public enum NotificationType
        {
            PluginStartup = 0, TrackChanged = 1, PlayStateChanged = 2,
            NowPlayingArtworkReady = 8, TagsChanged = 11
        }

        [StructLayout(LayoutKind.Sequential)]
        public class PluginInfo
        {
            public short PluginInfoVersion;
            public PluginType Type;
            public string Name;
            public string Description;
            public string Author;
            public string TargetApplication;
            public short VersionMajor;
            public short VersionMinor;
            public short Revision;
            public short MinInterfaceVersion;
            public short MinApiRevision;
            public ReceiveNotificationFlags ReceiveNotifications;
            public int ConfigurationPanelHeight;
        }

        private enum PlayState { Undefined = 0, Loading = 1, Playing = 3, Paused = 6, Stopped = 7 }
        private enum MetaDataType { TrackTitle = 65, Artist = 32, Album = 30 }
        private delegate void MB_TraceDelegate(string p1);
        private delegate string Setting_GetPersistentStoragePathDelegate();
        private delegate PlayState Player_GetPlayStateDelegate();
        private delegate string NowPlaying_GetFileUrlDelegate();
        private delegate string NowPlaying_GetFileTagDelegate(MetaDataType field);
        private delegate string NowPlaying_GetArtworkDelegate();

        // The MusicBee API table prefix, through NowPlaying_GetArtwork only.
        // Unused pointer slots must remain in their exact order.
        [StructLayout(LayoutKind.Sequential)]
        private struct Api
        {
            public short InterfaceVersion, ApiRevision;
            public IntPtr MB_ReleaseString;
            public MB_TraceDelegate MB_Trace;
            public Setting_GetPersistentStoragePathDelegate Setting_GetPersistentStoragePath;
            public IntPtr Setting_GetSkin, Setting_GetSkinElementColour, Setting_IsWindowBordersSkinned;
            public IntPtr Library_GetFileProperty, Library_GetFileTag, Library_SetFileTag, Library_CommitTagsToFile;
            public IntPtr Library_GetLyrics, Library_GetArtwork, Library_QueryFiles, Library_QueryGetNextFile;
            public IntPtr Player_GetPosition, Player_SetPosition;
            public Player_GetPlayStateDelegate Player_GetPlayState;
            public IntPtr Player_PlayPause, Player_Stop, Player_StopAfterCurrent, Player_PlayPreviousTrack, Player_PlayNextTrack;
            public IntPtr Player_StartAutoDj, Player_EndAutoDj, Player_GetVolume, Player_SetVolume, Player_GetMute, Player_SetMute;
            public IntPtr Player_GetShuffle, Player_SetShuffle, Player_GetRepeat, Player_SetRepeat;
            public IntPtr Player_GetEqualiserEnabled, Player_SetEqualiserEnabled, Player_GetDspEnabled, Player_SetDspEnabled;
            public IntPtr Player_GetScrobbleEnabled, Player_SetScrobbleEnabled;
            public NowPlaying_GetFileUrlDelegate NowPlaying_GetFileUrl;
            public IntPtr NowPlaying_GetDuration, NowPlaying_GetFileProperty;
            public NowPlaying_GetFileTagDelegate NowPlaying_GetFileTag;
            public IntPtr NowPlaying_GetLyrics;
            public NowPlaying_GetArtworkDelegate NowPlaying_GetArtwork;
        }

        [System.Security.SuppressUnmanagedCodeSecurity]
        [DllImport("kernel32.dll")]
        private static extern void CopyMemory(ref Api destination, IntPtr source, int length);

        private static bool TryReadApi(IntPtr pointer, out Api value)
        {
            value = new Api();
            if (pointer == IntPtr.Zero) return false;
            // Earlier revisions have shorter tables. Read only the header before
            // admitting a host. Marshal the prefix as in the MusicBee SDK: a
            // pointer may refer to a managed thunk for the host's delegate type.
            CopyMemory(ref value, pointer, 4);
            if (value.InterfaceVersion < MinInterfaceVersion || value.ApiRevision < MinApiRevision) return false;
            CopyMemory(ref value, pointer, Marshal.SizeOf(typeof(Api)));
            return true;
        }
    }
}
