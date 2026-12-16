using System.Runtime.InteropServices;

internal static class WifiSnapshot
{
    private const uint AccessDenied = 5;
    private const uint ServiceUnavailable = 1062;
    private const uint RadioOff = 0x80342002;
    private const int ListHeaderSize = 8;
    private static readonly int InterfaceSize = Marshal.SizeOf<WlanInterfaceInfo>();
    private static readonly int BssEntrySize = Marshal.SizeOf<WlanBssEntry>();
    private static readonly int RssiOffset = (int)Marshal.OffsetOf<WlanBssEntry>(nameof(WlanBssEntry.Rssi));
    private static readonly int FrequencyOffset = (int)Marshal.OffsetOf<WlanBssEntry>(nameof(WlanBssEntry.FrequencyKhz));

    public static Snapshot Read()
    {
        try { return ReadWindows(); }
        catch (DllNotFoundException) { return new("unsupported", DateTimeOffset.UtcNow, []); }
        catch (EntryPointNotFoundException) { return new("unsupported", DateTimeOffset.UtcNow, []); }
    }

    private static Snapshot ReadWindows()
    {
        if (!OperatingSystem.IsWindows()) return new("unsupported", DateTimeOffset.UtcNow, []);
        var status = WlanOpenHandle(2, IntPtr.Zero, out _, out var handle);
        if (status != 0) return new(StateFor(status), DateTimeOffset.UtcNow, [], status);

        try
        {
            status = WlanEnumInterfaces(handle, IntPtr.Zero, out var interfaces);
            try
            {
                if (status != 0) return new(StateFor(status), DateTimeOffset.UtcNow, [], status);
                if (interfaces == IntPtr.Zero) return new("no-adapter", DateTimeOffset.UtcNow, []);
                int count = Marshal.ReadInt32(interfaces);
                if (count <= 0) return new("no-adapter", DateTimeOffset.UtcNow, []);
                var adapters = new List<Adapter>(Math.Min(count, 64));
                for (int index = 0; index < Math.Min(count, 64); index++)
                {
                    var address = interfaces + ListHeaderSize + index * InterfaceSize;
                    var entry = Marshal.PtrToStructure<WlanInterfaceInfo>(address);
                    adapters.Add(ReadAdapter(handle, entry));
                }
                return new("ready", DateTimeOffset.UtcNow, adapters.ToArray());
            }
            finally
            {
                if (interfaces != IntPtr.Zero) WlanFreeMemory(interfaces);
            }
        }
        finally
        {
            WlanCloseHandle(handle, IntPtr.Zero);
        }
    }

    private static Adapter ReadAdapter(IntPtr handle, WlanInterfaceInfo entry)
    {
        var id = entry.Id;
        // Query the Windows cache without requesting a scan or reading names and addresses from BSS entries.
        uint status = WlanGetNetworkBssList(handle, in id, IntPtr.Zero, 3, false, IntPtr.Zero, out var list);
        try
        {
            if (status != 0) return new(entry.Description, StateFor(status), [], status);
            if (list == IntPtr.Zero) return new(entry.Description, "empty", []);
            var channels = ReadChannels(list);
            return channels is null ? new(entry.Description, "invalid", []) :
                new(entry.Description, channels.Length > 0 ? "ready" : "empty", channels);
        }
        finally
        {
            if (list != IntPtr.Zero) WlanFreeMemory(list);
        }
    }

    internal static Channel[]? ReadChannels(IntPtr list)
    {
        int total = Marshal.ReadInt32(list);
        int count = Marshal.ReadInt32(list, 4);
        if (total < ListHeaderSize || count < 0 || count > (total - ListHeaderSize) / BssEntrySize)
            return null;

        var readings = new List<(int Frequency, int Rssi)>(Math.Min(count, 4096));
        for (int index = 0; index < Math.Min(count, 4096); index++)
        {
            var item = list + ListHeaderSize + index * BssEntrySize;
            int khz = Marshal.ReadInt32(item, FrequencyOffset);
            int rssi = Marshal.ReadInt32(item, RssiOffset);
            if (khz is >= 2_300_000 and <= 7_200_000 && rssi is >= -150 and <= 0)
                readings.Add((khz, rssi));
        }
        return readings.GroupBy(row => row.Frequency).OrderBy(group => group.Key).Select(group =>
        {
            var levels = group.Select(row => row.Rssi).Order().ToArray();
            return new Channel(group.Key, levels.Length, levels[^1],
                (levels[(levels.Length - 1) / 2] + levels[levels.Length / 2]) / 2.0);
        }).ToArray();
    }

    private static string StateFor(uint code) => code switch
    {
        AccessDenied => "restricted",
        ServiceUnavailable => "service-off",
        RadioOff => "radio-off",
        _ => "error"
    };

    public sealed record Snapshot(string State, DateTimeOffset Time, Adapter[] Adapters, uint? Code = null);
    public sealed record Adapter(string Name, string State, Channel[] Channels, uint? Code = null);
    public sealed record Channel(int FrequencyKhz, int Observations, int StrongestDbm, double MedianDbm);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WlanInterfaceInfo
    {
        public Guid Id;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Description;
        public int State;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WlanBssEntry
    {
        public uint SsidLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] Ssid;
        public uint PhyId;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public byte[] Bssid;
        public int BssType;
        public int PhyType;
        public int Rssi;
        public uint LinkQuality;
        public byte InRegDomain;
        public ushort BeaconPeriod;
        public ulong Timestamp;
        public ulong HostTimestamp;
        public ushort CapabilityInformation;
        public uint FrequencyKhz;
        public uint RateSetLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 126)] public ushort[] Rates;
        public uint IeOffset;
        public uint IeSize;
    }

    [DllImport("wlanapi.dll")]
    private static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr interfaces);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanGetNetworkBssList(IntPtr handle, in Guid id, IntPtr ssid, int type,
        [MarshalAs(UnmanagedType.Bool)] bool security, IntPtr reserved, out IntPtr list);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);

    [DllImport("wlanapi.dll")]
    private static extern void WlanFreeMemory(IntPtr buffer);
}
