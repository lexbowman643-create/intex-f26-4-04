param([string]$OutputPath = 'dist/intex-deployment.zip')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$repoRoot = Split-Path $PSScriptRoot -Parent
$bundlePath = [System.IO.Path]::GetFullPath((Join-Path $repoRoot $OutputPath))
New-Item -ItemType Directory -Path (Split-Path $bundlePath -Parent) -Force | Out-Null
if (Test-Path -LiteralPath $bundlePath) { throw "Bundle already exists: $bundlePath" }

# Same explicit runtime allowlist as the successful manual bundle.
$files = @('package.json', 'package-lock.json', 'srca-admin/package.json',
  'srca-admin/package-lock.json', 'srca-admin/server.js',
  'srca-website/server.mjs', 'srca-website/content.mjs', 'srca-website/image-manifest.json', 'certs/global-bundle.pem')
foreach ($folder in @('srca-admin/lib', 'srca-admin/routes', 'srca-admin/views',
    'srca-admin/public', 'srca-admin/field-app', 'srca-website/public')) {
  foreach ($file in Get-ChildItem -LiteralPath (Join-Path $repoRoot $folder) -Recurse -File) {
    $relative = $file.FullName.Substring($repoRoot.Length + 1).Replace('\', '/')
    if ($relative -match '(^|/)(\.[^/]*|node_modules|uploads|tests)(/|$)' -or
        $file.Extension -notin @('.js', '.mjs', '.ejs', '.css', '.html', '.webmanifest', '.png', '.jpg', '.jpeg', '.svg', '.webp', '.avif', '.ico', '.woff', '.woff2', '.ttf', '.txt', '.geojson')) {
      throw "Unexpected runtime file; review the allowlist: $relative"
    }
    $files += $relative
  }
}
$archive = [System.IO.Compression.ZipFile]::Open($bundlePath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($relative in ($files | Sort-Object -Unique)) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,
      (Join-Path $repoRoot $relative), $relative,
      [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $archive.Dispose() }
$archive = [System.IO.Compression.ZipFile]::OpenRead($bundlePath)
try {
  $names = @($archive.Entries.FullName)
  foreach ($required in $files) {
    if ($names -notcontains $required) { throw "Missing ZIP entry: $required" }
  }
  if ($names.Count -ne ($files | Sort-Object -Unique).Count -or
      ($names | Where-Object { $_ -match '\\|(^|/)(\.[^/]*|node_modules|uploads|tests|scripts|db)(/|$)' })) {
    throw 'ZIP contains unexpected entries'
  }
  Write-Output "Verified $($names.Count) runtime files; package.json at ZIP root."
} finally { $archive.Dispose() }
Get-FileHash -LiteralPath $bundlePath -Algorithm SHA256
