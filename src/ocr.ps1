# Legge il testo di una foto con il riconoscimento incluso in Windows: funziona senza internet.
# Entrata: OCR_IN (foto). Uscite: OCR_OUT (JPEG raddrizzato) e, a schermo, le parole con la loro posizione in JSON.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }
$asAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }
function Wait-Result($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}

$italian = New-Object Windows.Globalization.Language 'it'
if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($italian)) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($italian) }
else { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if ($null -eq $engine) { [Console]::Error.WriteLine('NO_LANGUAGE'); exit 3 }

try {
  $file = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:OCR_IN)) ([Windows.Storage.StorageFile])
  $stream = Wait-Result ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
} catch { [Console]::Error.WriteLine('BAD_IMAGE ' + $_.Exception.Message); exit 4 }

function Read-Turned($rotation) {
  $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
  $scale = [Math]::Min(1, 4000 / [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight))
  $transform.ScaledWidth = [uint32]($decoder.PixelWidth * $scale)
  $transform.ScaledHeight = [uint32]($decoder.PixelHeight * $scale)
  $transform.InterpolationMode = 'Fant'
  $transform.Rotation = $rotation
  $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync('Bgra8', 'Premultiplied', $transform, 'RespectExifOrientation', 'DoNotColorManage')) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $text = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $prices = [regex]::Matches($text.Text, '\d\s?[.,]\s?\d\d(?!\d)').Count
  @{ bitmap = $bitmap; text = $text; score = $prices * 1000 + $text.Text.Length; prices = $prices }
}

# Una foto scattata dall'alto può essere salvata girata: senza prezzi leggibili si provano gli altri versi.
$best = Read-Turned 'None'
if ($best.prices -lt 2) {
  foreach ($rotation in 'Clockwise90Degrees', 'Clockwise270Degrees', 'Clockwise180Degrees') {
    $turned = Read-Turned $rotation
    if ($turned.score -gt $best.score) { $best = $turned }
  }
}

[void](New-Item -ItemType File -Force -Path $env:OCR_OUT)
$target = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:OCR_OUT)) ([Windows.Storage.StorageFile])
$output = Wait-Result ($target.OpenAsync('ReadWrite')) ([Windows.Storage.Streams.IRandomAccessStream])
$encoder = Wait-Result ([Windows.Graphics.Imaging.BitmapEncoder]::CreateAsync([Windows.Graphics.Imaging.BitmapEncoder]::JpegEncoderId, $output)) ([Windows.Graphics.Imaging.BitmapEncoder])
$encoder.SetSoftwareBitmap($best.bitmap)
[void]$asAction.Invoke($null, @($encoder.FlushAsync())).GetAwaiter().GetResult()
$output.Dispose()

$words = @(foreach ($line in $best.text.Lines) { foreach ($word in $line.Words) {
  $r = $word.BoundingRect
  , @($word.Text, [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
} })
ConvertTo-Json -Compress -Depth 4 -InputObject @{ words = $words }
