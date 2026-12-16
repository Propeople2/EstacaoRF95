using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json;

static class WorkbenchSnapshot
{
    const int MaxImageBytes = 16 * 1024 * 1024;
    const int MaxJsonBytes = 1024 * 1024;

    public static async Task<IResult> Pack(HttpRequest request, CancellationToken cancellation)
    {
        if (!request.HasFormContentType || request.ContentLength is not (> 0 and <= 19_000_000))
            return Results.BadRequest(new {error="Envie a imagem e os metadados do SNAP em um formulário local."});

        try
        {
            var form = await request.ReadFormAsync(cancellation);
            var image = form.Files.GetFile("image");
            var manifest = form.Files.GetFile("manifest");
            var evidence = form.Files.GetFile("evidence");
            if (form.Count != 0 || form.Files.Count != (evidence == null ? 2 : 3) ||
                image?.Length is not (>= 33 and <= MaxImageBytes) ||
                manifest?.Length is not (> 0 and <= MaxJsonBytes) ||
                evidence is {Length: <= 0 or > MaxJsonBytes})
                return Results.BadRequest(new {error="O conjunto SNAP tem partes ausentes ou acima do limite."});

            using var metadata = await ReadJson(manifest,cancellation);
            if (metadata.RootElement.ValueKind != JsonValueKind.Object ||
                !metadata.RootElement.TryGetProperty("format",out var format) || format.ValueKind != JsonValueKind.String ||
                !format.ValueEquals("estacao-rf95-snap") ||
                !metadata.RootElement.TryGetProperty("evidence",out var link) || link.ValueKind != JsonValueKind.Object ||
                !link.TryGetProperty("measurementFile",out var file) ||
                (evidence == null ? file.ValueKind != JsonValueKind.Null :
                    file.ValueKind != JsonValueKind.String || !file.ValueEquals("evidencia.json")))
                return Results.BadRequest(new {error="Os metadados e a evidência do SNAP divergem."});

            await using (var source = image.OpenReadStream())
            {
                var header = new byte[24];
                await source.ReadExactlyAsync(header,cancellation);
                if (BinaryPrimitives.ReadUInt64BigEndian(header) != 0x89504e470d0a1a0a ||
                    !header.AsSpan(12,4).SequenceEqual("IHDR"u8) ||
                    BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(16)) != 3840 ||
                    BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(20)) != 2160)
                    return Results.BadRequest(new {error="A imagem do SNAP precisa ser PNG de 3840 × 2160."});
            }
            if (evidence != null)
            {
                using var proof = await ReadJson(evidence,cancellation);
                if (proof.RootElement.ValueKind != JsonValueKind.Object ||
                    !proof.RootElement.TryGetProperty("format",out var proofFormat) || proofFormat.ValueKind != JsonValueKind.String ||
                    !proofFormat.ValueEquals("estacao-rf95-evidencia"))
                    return Results.BadRequest(new {error="A evidência do SNAP precisa ser uma medição da Estação RF 95."});
            }

            using var output = new MemoryStream();
            using (var zip = new ZipArchive(output,ZipArchiveMode.Create,leaveOpen:true))
            {
                await Write(zip,image,"bancada.png",CompressionLevel.NoCompression,cancellation);
                await Write(zip,manifest,"snap.json",CompressionLevel.Fastest,cancellation);
                if (evidence != null)
                    await Write(zip,evidence,"evidencia.json",CompressionLevel.Fastest,cancellation);
            }
            return Results.File(output.ToArray(),"application/zip");
        }
        catch (Exception error) when (error is InvalidDataException or JsonException)
        {
            return Results.BadRequest(new {error="Formulário ou JSON do SNAP inválido."});
        }
    }

    static async Task<JsonDocument> ReadJson(IFormFile file,CancellationToken cancellation)
    {
        await using var input=file.OpenReadStream();
        return await JsonDocument.ParseAsync(input,cancellationToken:cancellation);
    }

    static async Task Write(ZipArchive zip,IFormFile file,string name,CompressionLevel level,CancellationToken cancellation)
    {
        await using var entry=zip.CreateEntry(name,level).Open();
        await file.CopyToAsync(entry,cancellation);
    }
}
