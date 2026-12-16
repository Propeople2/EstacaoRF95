using System.Globalization;

sealed record RegionalBand(long StartHz,long EndHz,string Label)
{
    public bool IsValid() =>
        StartHz is >= 1_000_000 and <= 6_000_000_000 &&
        EndHz >= StartHz && EndHz <= 6_000_000_000 &&
        RegionalBandPlan.HasText(Label,100);
}

sealed record RegionalBandPlan(string Format,int Version,string Region,string Edition,string Date,string Source,
    RegionalBand[] Bands)
{
    public bool IsValid() =>
        Format=="estacao-rf95-plano-regional" && Version==1 &&
        HasText(Region,80) && HasText(Edition,80) && HasText(Source,300) &&
        DateOnly.TryParseExact(Date,"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out _) &&
        Bands is { Length: >0 and <=1600 } && Bands.All(band => band is not null && band.IsValid());

    internal static bool HasText(string? value,int limit) =>
        !string.IsNullOrWhiteSpace(value) && value.Length<=limit;
}
