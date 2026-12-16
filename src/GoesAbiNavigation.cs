using System.Buffers.Binary;
using System.Globalization;
using System.Text;

sealed record GoesAbiLocation(string Status, double ScanXRad, double ScanYRad, double ProjectionLongitudeDeg,
    double? LongitudeDeg, double? LatitudeDeg);
sealed record GoesAbiGrid(double LongitudeOrigin, double XOrigin, double YOrigin, double XStep, double YStep)
{
    public bool Fits(int width,int height)=>width>0&&height>0&&
        Math.Max(Math.Abs(XOrigin),Math.Abs(XOrigin+(width-1d)*XStep))<=.2&&
        Math.Max(Math.Abs(YOrigin),Math.Abs(YOrigin+(height-1d)*YStep))<=.2;
}

static class GoesAbiNavigation
{
    // NOAA GOES-R ABI fixed grid. These parameters describe the image projection, not a measured orbit.
    const double SemiMajor = 6378137;
    const double SemiMinor = 6356752.31414;
    const double PerspectiveHeight = 35786023;
    const double ToRadians = Math.PI / 180;

    public static GoesAbiGrid? ReadGrid(ReadOnlySpan<byte> record)
    {
        if (record.Length != 48) return null;
        var name = Encoding.ASCII.GetString(record[..32]).TrimEnd(' ', '\0');
        if (!name.StartsWith("geos(", StringComparison.OrdinalIgnoreCase) || !name.EndsWith(')') ||
            !double.TryParse(name.AsSpan(5, name.Length - 6), NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint,
                CultureInfo.InvariantCulture, out double longitudeOrigin) || !double.IsFinite(longitudeOrigin) ||
                longitudeOrigin is < -180 or > 180)
            return null;
        var cfac = BinaryPrimitives.ReadInt32BigEndian(record[32..]);
        var lfac = BinaryPrimitives.ReadInt32BigEndian(record[36..]);
        var coff = BinaryPrimitives.ReadInt32BigEndian(record[40..]);
        var loff = BinaryPrimitives.ReadInt32BigEndian(record[44..]);
        if (cfac <= 0 || lfac <= 0) return null;

        // The form uses one-based pixel positions. The ABI LRIT offsets are zero-based grid centers.
        const double angleScale = 65536 * ToRadians;
        return new(longitudeOrigin,-(double)coff*(angleScale/cfac),loff*(angleScale/lfac),angleScale/cfac,-angleScale/lfac);
    }

    public static GoesAbiLocation? Locate(ReadOnlySpan<byte> record, int column, int row)
    {
        if(ReadGrid(record) is not {} grid)return null;
        double longitudeOrigin=grid.LongitudeOrigin;
        double x=grid.XOrigin+(column-1d)*grid.XStep;
        double y=grid.YOrigin+(row-1d)*grid.YStep;
        if (Math.Abs(x) > .2 || Math.Abs(y) > .2) return null;
        double sinX = Math.Sin(x), cosX = Math.Cos(x), sinY = Math.Sin(y), cosY = Math.Cos(y);
        double height = PerspectiveHeight + SemiMajor, ratio = SemiMajor * SemiMajor / (SemiMinor * SemiMinor);
        double a = sinX * sinX + cosX * cosX * (cosY * cosY + ratio * sinY * sinY);
        double b = -2 * height * cosX * cosY;
        double c = height * height - SemiMajor * SemiMajor;
        double discriminant = b * b - 4 * a * c;
        if (discriminant < 0) return new("outside-disc", x, y, longitudeOrigin, null, null);

        double distance = (-b - Math.Sqrt(discriminant)) / (2 * a);
        double sx = distance * cosX * cosY, sy = -distance * sinX, sz = distance * cosX * sinY;
        double horizontal = Math.Sqrt((height - sx) * (height - sx) + sy * sy);
        double latitude = Math.Atan2(ratio * sz, horizontal) / ToRadians;
        double longitude = longitudeOrigin - Math.Atan2(sy, height - sx) / ToRadians;
        longitude = (longitude + 540) % 360 - 180;
        return new("located", x, y, longitudeOrigin, longitude, latitude);
    }
}
