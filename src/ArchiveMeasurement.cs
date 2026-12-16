using System.Security.Cryptography;

static class ArchiveMeasurement
{
    public static async Task<object> Analyze(Stream input, ArchiveEntry entry, CancellationToken cancellation)
    {
        const int slices = 48;
        var pairs = input.Length / 2;
        var sliceSize = Math.Max(1, (pairs + slices - 1) / slices);
        var buffer = new byte[256 * 1024];
        var total = new SignalStats();
        var part = new SignalStats();
        var series = new List<object>(slices);
        using var checksum = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        while (total.Pairs + part.Pairs < pairs)
        {
            cancellation.ThrowIfCancellationRequested();
            var length = (int)Math.Min(buffer.Length, 2 * (pairs - total.Pairs - part.Pairs));
            await input.ReadExactlyAsync(buffer.AsMemory(0, length), cancellation);
            checksum.AppendData(buffer, 0, length);
            for (var index = 0; index < length; index += 2)
            {
                var i = (sbyte)buffer[index];
                var q = (sbyte)buffer[index + 1];
                part.Add(i, q);
                if (part.Pairs == sliceSize || total.Pairs + part.Pairs == pairs)
                {
                    series.Add(new { firstSample = entry.FirstSample + total.Pairs, seconds = (double)total.Pairs / entry.Rate, stats = part.Result() });
                    total.Merge(part);
                    part = new SignalStats();
                }
            }
        }
        var sha256 = Convert.ToHexString(checksum.GetHashAndReset());
        var hasChecksum = !string.IsNullOrEmpty(entry.Sha256);
        if (hasChecksum && !string.Equals(sha256, entry.Sha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("O SHA-256 do I/Q diverge dos metadados do Arquivo.");
        return new
        {
            format = "rf95-iq-measurement",
            algorithm = 1,
            entry.Id, entry.Frequency, entry.Rate, entry.FirstSample, entry.Bytes, entry.Source,
            sha256, checksumVerified = hasChecksum,
            duration = (double)pairs / entry.Rate,
            totals = total.Result(),
            series
        };
    }

    sealed class SignalStats
    {
        public long Pairs { get; private set; }
        long clipped, zeros, sumI, sumQ, ii, qq, iq;
        int peakPower;

        public void Add(sbyte i, sbyte q)
        {
            Pairs++;
            sumI += i;
            sumQ += q;
            ii += i * i;
            qq += q * q;
            iq += i * q;
            peakPower = Math.Max(peakPower, i * i + q * q);
            if (i == 0 && q == 0) zeros++;
            if (i is -128 or 127 || q is -128 or 127) clipped++;
        }

        public void Merge(SignalStats other)
        {
            Pairs += other.Pairs;
            clipped += other.clipped;
            zeros += other.zeros;
            sumI += other.sumI;
            sumQ += other.sumQ;
            ii += other.ii;
            qq += other.qq;
            iq += other.iq;
            peakPower = Math.Max(peakPower, other.peakPower);
        }

        public object Result()
        {
            const double scaleSquared = 128 * 128;
            var meanI = (double)sumI / Pairs;
            var meanQ = (double)sumQ / Pairs;
            var varianceI = Math.Max(0, (double)ii / Pairs - meanI * meanI);
            var varianceQ = Math.Max(0, (double)qq / Pairs - meanQ * meanQ);
            var covariance = (double)iq / Pairs - meanI * meanQ;
            return new
            {
                pairs = Pairs, clipped, zeros, dcI = meanI / 128, dcQ = meanQ / 128,
                rmsDbfs = Decibels((ii + qq) / (Pairs * scaleSquared)),
                acDbfs = Decibels((varianceI + varianceQ) / scaleSquared),
                peakDbfs = Decibels(peakPower / scaleSquared),
                gainImbalanceDb = varianceI > 0 && varianceQ > 0 ? Decibels(varianceQ / varianceI) : null,
                correlation = varianceI > 0 && varianceQ > 0
                    ? (double?)Math.Clamp(covariance / Math.Sqrt(varianceI * varianceQ), -1, 1) : null
            };
        }

        static double? Decibels(double power) => power > 0 ? 10 * Math.Log10(power) : null;
    }
}
